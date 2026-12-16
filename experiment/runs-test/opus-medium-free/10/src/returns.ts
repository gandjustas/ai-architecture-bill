import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from './auth';
import { Currency, formatMoney } from './currency';
import { withTransaction } from './db';
import { badRequest, conflict, forbidden, HttpError, notFound } from './errors';
import { Notifier } from './notifier';
import { canInRegion } from './permissions';
import { discountedLineTotals, lineRefundAmount } from './pricing';
import {
  getOrder,
  lockOrder,
  lockRefundablePayments,
  methodText,
  Order,
  PaymentMethod,
  PaymentProviders,
  refundWithProvider,
} from './service';

/*
 * Partial refunds ("returns"): a manager or admin of the order's region returns some
 * items of a paid or delivered order without cancelling it.
 *
 *  - The amount is computed from the returned items with the order discount applied:
 *    the discount is spread over the lines in proportion to their subtotals, so
 *    returning every item refunds exactly what was paid (see pricing.ts).
 *  - An order may have several returns; together they never exceed what was paid.
 *  - Returned items go back to stock.
 *  - The amount is split over the order's successful payments, oldest first, each
 *    up to what is still refundable on it; every part goes through the provider
 *    that took that payment.
 *  - If a provider refuses, the return is kept as `failed` (items stay returned,
 *    the parts already refunded stay recorded) and
 *    POST /orders/:id/returns/:returnId/retry refunds the rest.
 */

export interface ReturnItemRequest {
  productId: number;
  quantity: number;
}

export interface ReturnItem {
  productId: number;
  name: string;
  quantity: number;
  /** Refund for these units, after the order discount. */
  amountKopecks: number;
}

export interface ReturnRefund {
  id: number;
  paymentId: number;
  method: PaymentMethod;
  status: 'succeeded' | 'failed';
  amountKopecks: number;
  currency: Currency;
  providerRef: string | null;
  error: string | null;
}

export interface OrderReturn {
  id: number;
  orderId: number;
  status: 'completed' | 'failed';
  amountKopecks: number;
  /** Part of the amount already back with the buyer. */
  refundedKopecks: number;
  currency: Currency;
  reason: string;
  items: ReturnItem[];
  createdBy: number | null;
  createdAt: string;
  completedAt: string | null;
  refunds: ReturnRefund[];
}

export class ReturnRefundFailedError extends HttpError {
  constructor(
    public readonly returnId: number,
    reason: string,
    refunded: number,
    amount: number,
    currency: Currency,
  ) {
    super(
      502,
      `Refund failed: ${formatMoney(refunded, currency)} of ${formatMoney(amount, currency)} returned, ` +
        `items are returned; retry return ${returnId} to refund the rest: ${reason}`,
      'refund_failed',
    );
  }
}

/** Staff of the order's region with orders:refund; owners (customers) may not refund themselves. */
async function lockRefundableOrder(c: PoolClient, user: AuthUser, orderId: number) {
  const order = await lockOrder(c, user, orderId, 'orders:refund');
  if (!canInRegion(user, 'orders:refund', order.shipping_region)) {
    throw forbidden('Not allowed to refund this order');
  }
  if (order.status !== 'paid' && order.status !== 'delivered') {
    throw conflict(`Only paid or delivered orders can be partially refunded (status: ${order.status})`, 'invalid_status');
  }
  return order;
}

/** Amount of failed returns not yet refunded: reserved, so new returns cannot take it. */
async function outstandingOfFailedReturns(c: PoolClient, orderId: number, exceptReturnId?: number): Promise<number> {
  const { rows } = await c.query(
    `SELECT COALESCE(SUM(r.amount_kopecks - (SELECT COALESCE(SUM(rf.amount_kopecks), 0) FROM refunds rf
                                              WHERE rf.return_id = r.id AND rf.status = 'succeeded')), 0)::bigint AS outstanding
       FROM order_returns r
      WHERE r.order_id = $1 AND r.status = 'failed' AND r.id <> $2`,
    [orderId, exceptReturnId ?? 0],
  );
  return Number(rows[0].outstanding);
}

type RefundOutcome = { ok: true } | { ok: false; reason: string; refunded: number };

/**
 * Refunds `amount` for a return, split over the order's payments (oldest first, each up
 * to what is still refundable on it). Stops at the first provider failure.
 */
async function refundReturnAmount(
  c: PoolClient,
  providers: PaymentProviders,
  orderId: number,
  returnId: number,
  amount: number,
  reason: string,
): Promise<RefundOutcome> {
  const payments = await lockRefundablePayments(c, orderId);
  let left = amount;
  let refunded = 0;
  for (const payment of payments) {
    if (left === 0) break;
    const part = Math.min(left, payment.remaining);
    if (part === 0) continue;
    // A fresh key per provider call: one payment may be partially refunded many times.
    const result = await refundWithProvider(providers, payment, part, reason, randomUUID(), `Refund: ${reason}`);
    if (!result.ok) {
      await c.query(
        `INSERT INTO refunds (payment_id, order_id, return_id, method, amount_kopecks, currency, status, error, reason)
         VALUES ($1, $2, $3, $4, $5, $6, 'failed', $7, $8)`,
        [payment.id, orderId, returnId, payment.method, part, payment.currency, result.reason, reason],
      );
      return { ok: false, reason: result.reason, refunded };
    }
    await c.query(
      `INSERT INTO refunds (payment_id, order_id, return_id, method, amount_kopecks, currency, status, provider_ref, reason)
       VALUES ($1, $2, $3, $4, $5, $6, 'succeeded', $7, $8)`,
      [payment.id, orderId, returnId, payment.method, part, payment.currency, result.providerRef, reason],
    );
    left -= part;
    refunded += part;
  }
  // Guarded by the availability check under the same locks; reaching this means data is inconsistent.
  if (left > 0) throw conflict('Refund exceeds the amount paid', 'refund_exceeds_paid');
  return { ok: true };
}

function normalizeItems(items: ReturnItemRequest[]): ReturnItemRequest[] {
  if (items.length === 0) throw badRequest('items must not be empty');
  const seen = new Set<number>();
  for (const it of items) {
    if (seen.has(it.productId)) throw badRequest(`Product ${it.productId} is listed twice`);
    seen.add(it.productId);
  }
  return [...items].sort((a, b) => a.productId - b.productId);
}

/** Creates a partial refund for some items of a paid or delivered order. */
export async function createReturn(
  pool: Pool,
  providers: PaymentProviders,
  notifier: Notifier,
  user: AuthUser,
  orderId: number,
  requested: ReturnItemRequest[],
  reason: string,
): Promise<{ return: OrderReturn; order: Order }> {
  const wanted = normalizeItems(requested);
  const outcome = await withTransaction(pool, async (c) => {
    const order = await lockRefundableOrder(c, user, orderId);
    const { rows: lines } = await c.query(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id FOR UPDATE',
      [orderId],
    );
    const lineTotals = discountedLineTotals(
      lines.map((l) => Number(l.price_kopecks) * Number(l.quantity)),
      Number(order.subtotal_kopecks),
      Number(order.total_kopecks),
    );

    const items: ReturnItem[] = [];
    for (const w of wanted) {
      const idx = lines.findIndex((l) => Number(l.product_id) === w.productId);
      if (idx < 0) throw badRequest(`Product ${w.productId} is not in the order`, 'item_not_in_order');
      const line = lines[idx];
      const quantity = Number(line.quantity);
      const returned = Number(line.returned_quantity);
      if (w.quantity > quantity - returned) {
        throw conflict(
          `Only ${quantity - returned} of product ${w.productId} can still be returned`,
          'return_exceeds_quantity',
        );
      }
      items.push({
        productId: w.productId,
        name: line.product_name,
        quantity: w.quantity,
        amountKopecks: lineRefundAmount(lineTotals[idx], quantity, returned, w.quantity),
      });
    }
    const amount = items.reduce((s, it) => s + it.amountKopecks, 0);

    const payments = await lockRefundablePayments(c, orderId);
    const available = payments.reduce((s, p) => s + p.remaining, 0) - (await outstandingOfFailedReturns(c, orderId));
    if (amount > available) {
      throw conflict(
        `Refund ${formatMoney(amount, order.currency)} exceeds what can still be refunded (${formatMoney(Math.max(available, 0), order.currency)})`,
        'refund_exceeds_paid',
      );
    }

    const ins = await c.query(
      `INSERT INTO order_returns (order_id, items, amount_kopecks, currency, reason, status, created_by)
       VALUES ($1, $2, $3, $4, $5, 'failed', $6) RETURNING id`,
      [orderId, JSON.stringify(items), amount, order.currency, reason, user.id],
    );
    const returnId = Number(ins.rows[0].id);
    // Items are back regardless of how the money transfer goes.
    for (const it of items) {
      await c.query(
        'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [orderId, it.productId, it.quantity],
      );
      await c.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [it.productId, it.quantity]);
    }

    const result = await refundReturnAmount(c, providers, orderId, returnId, amount, reason);
    if (result.ok) {
      await c.query("UPDATE order_returns SET status = 'completed', completed_at = now() WHERE id = $1", [returnId]);
    }
    if (amount > 0) await c.query('UPDATE orders SET refunded_at = now() WHERE id = $1', [orderId]);
    return { returnId, result, amount, currency: order.currency, ownerId: Number(order.user_id) };
  });

  const { returnId, result } = outcome;
  if (!result.ok) {
    throw new ReturnRefundFailedError(returnId, result.reason, result.refunded, outcome.amount, outcome.currency);
  }
  const ret = await loadReturn(pool, returnId);
  await notifyRefunded(pool, notifier, outcome.ownerId, ret);
  return { return: ret, order: await getOrder(pool, user, orderId) };
}

/** Retries the refund of a failed return: refunds what is still outstanding. */
export async function retryReturn(
  pool: Pool,
  providers: PaymentProviders,
  notifier: Notifier,
  user: AuthUser,
  orderId: number,
  returnId: number,
): Promise<{ return: OrderReturn; order: Order }> {
  const outcome = await withTransaction(pool, async (c) => {
    const order = await lockRefundableOrder(c, user, orderId);
    const { rows } = await c.query('SELECT * FROM order_returns WHERE id = $1 AND order_id = $2 FOR UPDATE', [
      returnId,
      orderId,
    ]);
    const ret = rows[0];
    if (!ret) throw notFound('Return not found');
    if (ret.status !== 'failed') throw conflict('Return is already completed', 'return_completed');
    const done = await c.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS s FROM refunds WHERE return_id = $1 AND status = 'succeeded'",
      [returnId],
    );
    const outstanding = Number(ret.amount_kopecks) - Number(done.rows[0].s);
    const result = await refundReturnAmount(c, providers, orderId, returnId, outstanding, ret.reason);
    if (result.ok) {
      await c.query("UPDATE order_returns SET status = 'completed', completed_at = now() WHERE id = $1", [returnId]);
    }
    if (outstanding > 0) await c.query('UPDATE orders SET refunded_at = now() WHERE id = $1', [orderId]);
    return {
      result,
      outstanding,
      amount: Number(ret.amount_kopecks),
      refundedBefore: Number(done.rows[0].s),
      currency: order.currency,
      ownerId: Number(order.user_id),
    };
  });
  if (!outcome.result.ok) {
    throw new ReturnRefundFailedError(
      returnId,
      outcome.result.reason,
      outcome.refundedBefore + outcome.result.refunded,
      outcome.amount,
      outcome.currency,
    );
  }
  const ret = await loadReturn(pool, returnId);
  await notifyRefunded(pool, notifier, outcome.ownerId, ret);
  return { return: ret, order: await getOrder(pool, user, orderId) };
}

/** Returns of an order: visible to its owner and to staff of its region who see orders or payments. */
export async function listReturns(pool: Pool, user: AuthUser, orderId: number): Promise<OrderReturn[]> {
  const { rows } = await pool.query('SELECT user_id, shipping_region FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  const region = order ? (order.shipping_region as string | null) : null;
  if (
    !order ||
    (Number(order.user_id) !== user.id &&
      !canInRegion(user, 'orders:read:any', region) &&
      !canInRegion(user, 'payments:read', region))
  ) {
    throw notFound('Order not found');
  }
  const ids = await pool.query('SELECT id FROM order_returns WHERE order_id = $1 ORDER BY id', [orderId]);
  return Promise.all(ids.rows.map((r) => loadReturn(pool, Number(r.id))));
}

async function loadReturn(pool: Pool, returnId: number): Promise<OrderReturn> {
  const { rows } = await pool.query('SELECT * FROM order_returns WHERE id = $1', [returnId]);
  const r = rows[0];
  const refunds = await pool.query('SELECT * FROM refunds WHERE return_id = $1 ORDER BY id', [returnId]);
  const views: ReturnRefund[] = refunds.rows.map((x) => ({
    id: Number(x.id),
    paymentId: Number(x.payment_id),
    method: x.method,
    status: x.status,
    amountKopecks: Number(x.amount_kopecks),
    currency: x.currency,
    providerRef: x.provider_ref,
    error: x.error,
  }));
  return {
    id: Number(r.id),
    orderId: Number(r.order_id),
    status: r.status,
    amountKopecks: Number(r.amount_kopecks),
    refundedKopecks: views.filter((v) => v.status === 'succeeded').reduce((s, v) => s + v.amountKopecks, 0),
    currency: r.currency,
    reason: r.reason,
    items: r.items,
    createdBy: r.created_by === null ? null : Number(r.created_by),
    createdAt: new Date(r.created_at).toISOString(),
    completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    refunds: views,
  };
}

/** Best effort, like the cancellation notice: a notifier failure must not undo a completed refund. */
async function notifyRefunded(pool: Pool, notifier: Notifier, userId: number, ret: OrderReturn) {
  try {
    const { rows } = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
    if (!rows[0]) return;
    const done = ret.refunds.filter((r) => r.status === 'succeeded');
    const itemsText = ret.items.map((it) => `${it.name} × ${it.quantity}`).join(', ');
    const moneyText =
      done.length === 0
        ? ''
        : ' Деньги возвращены: ' +
          done.map((r) => `${formatMoney(r.amountKopecks, r.currency)} ${methodText(r.method)}`).join(', ') +
          '.';
    await notifier.send({
      userId,
      email: rows[0].email,
      type: 'order_refunded',
      subject: `Возврат по заказу #${ret.orderId}`,
      body:
        `По заказу #${ret.orderId} оформлен возврат на ${formatMoney(ret.amountKopecks, ret.currency)}: ${itemsText}. ` +
        `Причина: ${ret.reason}.${moneyText}`,
      data: {
        orderId: ret.orderId,
        returnId: ret.id,
        reason: ret.reason,
        amountKopecks: ret.amountKopecks,
        currency: ret.currency,
        items: ret.items,
        refunds: done.map((r) => ({ method: r.method, amountKopecks: r.amountKopecks, currency: r.currency })),
      },
    });
  } catch (err) {
    console.error(`Failed to send refund notification for order ${ret.orderId}`, err);
  }
}
