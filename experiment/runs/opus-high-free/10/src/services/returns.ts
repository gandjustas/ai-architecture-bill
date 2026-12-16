import { PoolClient } from 'pg';
import { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { AppError, conflict, forbidden, notFound } from '../errors';
import { Currency, formatMoney } from '../money';
import { enqueueNotification, kickNotificationDispatch } from '../notifications';
import { hasPermission } from '../permissions';
import { canReadOrder, fetchOrder, OrderStatus, OrderView, presentOrder, regionalAccess, statusConflict } from './orders';
import {
  executeRefunds,
  insertPendingRefund,
  loadRefundablePayments,
  PlannedRefund,
  recordRefundOutcomes,
  refundDestination,
  RefundablePayment,
  refundFailures,
} from './refunds';
import { restock } from './stock';

/*
 * Item returns: a manager or admin of the order's region refunds part of the items of a
 * paid (or delivered) order without cancelling it.
 *
 * Amount: the returned items' value with the order's discount applied. The discount is
 * spread over the items proportionally, cumulatively over all returns of the order:
 *     refundable(V) = floor(V * total / subtotal)   for returned value V (before discount)
 *     amount        = refundable(V_before + V_this) - refundable(V_before)
 * so rounding never accumulates: returning every item refunds exactly the order total,
 * and the sum of all returns can never exceed what was paid.
 *
 * Several payments: the amount is spread over the successful payments, newest first,
 * each up to what is still refundable from it (its amount minus earlier refunds).
 *
 * Flow (no DB transaction is open during provider calls):
 *   1. under the order row lock: validate, reserve the items (returned_quantity), write
 *      the return and one pending refund per payment involved;
 *   2. refund through the providers;
 *   3. all refunds succeeded -> return `succeeded`, items back in stock, customer notified;
 *      none succeeded       -> return `failed`, reservation released, nothing changed;
 *      some succeeded       -> return `partially_refunded`: the items stay reserved and
 *                              POST .../returns/:returnId/retry refunds the rest.
 * An unfinished return (pending or partially_refunded) blocks further returns and the
 * order's cancellation, which would otherwise refund the same money twice.
 */

export interface ReturnLineInput {
  productId: number;
  quantity: number;
}

interface LockedOrder {
  userId: number;
  deliveryRegion: string | null;
  status: OrderStatus;
  currency: Currency;
  subtotalMinor: number;
  totalMinor: number;
}

interface OrderLine {
  productId: number;
  name: string;
  unitPriceMinor: number;
  quantity: number;
  returnedQuantity: number;
}

const RETURNABLE_STATUSES: OrderStatus[] = ['paid', 'delivered'];

/** 404 if the caller may not even see the order, 403 if they see it but may not refund items. */
function authorizeReturn(order: LockedOrder | undefined, actor: AuthUser): asserts order is LockedOrder {
  const mayReturn = !!order && regionalAccess(order, actor, 'orders:return:region');
  if (!order || (!mayReturn && !canReadOrder(order, actor))) throw notFound('Order not found');
  if (!mayReturn || !hasPermission(actor, 'refunds:create')) {
    throw forbidden('Your role cannot refund items of this order');
  }
}

async function lockOrder(client: PoolClient, orderId: number, actor: AuthUser): Promise<LockedOrder> {
  const { rows } = await client.query<LockedOrder>(
    `SELECT user_id AS "userId", delivery_region AS "deliveryRegion", status, currency,
            subtotal_minor AS "subtotalMinor", total_minor AS "totalMinor"
       FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  const order = rows[0];
  authorizeReturn(order, actor);
  return order;
}

function assertReturnable(order: LockedOrder): void {
  if (RETURNABLE_STATUSES.includes(order.status)) return;
  if (order.status === 'awaiting_payment') {
    throw conflict('order_not_paid', 'Items can be refunded only for a fully paid order; cancel it instead');
  }
  throw statusConflict(order.status);
}

/**
 * Blocks a second unfinished return of the same order; cancellation uses it too, since
 * it refunds whatever is left and must not overlap an unfinished return.
 */
export async function assertNoOpenReturn(client: PoolClient, orderId: number): Promise<void> {
  const { rows } = await client.query<{ id: number; status: string }>(
    `SELECT id, status FROM order_returns
      WHERE order_id = $1 AND status IN ('pending', 'partially_refunded')`,
    [orderId],
  );
  if (!rows[0]) return;
  if (rows[0].status === 'pending') {
    throw conflict('return_in_progress', 'Another item return of this order is in progress', { returnId: rows[0].id });
  }
  throw conflict('return_incomplete', 'A previous item return was only partly refunded; retry it first', {
    returnId: rows[0].id,
  });
}

/** Order value of `valueMinor` worth of items, after the order's discount (rounded down). */
function discounted(valueMinor: bigint, order: LockedOrder): bigint {
  if (order.subtotalMinor === 0) return 0n;
  return (valueMinor * BigInt(order.totalMinor)) / BigInt(order.subtotalMinor);
}

/** Spreads `amountMinor` over the payments, newest first, each up to its refundable rest. */
function allocate(amountMinor: number, payments: RefundablePayment[]): { payment: RefundablePayment; amountMinor: number }[] {
  const parts: { payment: RefundablePayment; amountMinor: number }[] = [];
  let left = amountMinor;
  for (const payment of [...payments].reverse()) {
    if (left === 0) break;
    const part = Math.min(left, payment.refundableMinor);
    if (part > 0) {
      parts.push({ payment, amountMinor: part });
      left -= part;
    }
  }
  if (left > 0) {
    // Cannot happen while total refunds are bounded by the order total; guards bad data.
    throw conflict('refund_exceeds_paid', 'The refund exceeds what is left to refund on this order', {
      requestedMinor: amountMinor,
      refundableMinor: amountMinor - left,
    });
  }
  return parts;
}

export interface ReturnResult {
  order: OrderView;
  returnId: number;
}

export async function createReturn(
  orderId: number,
  actor: AuthUser,
  lines: ReturnLineInput[],
  reason: string,
): Promise<ReturnResult> {
  const prepared = await withTransaction(async (client) => {
    const order = await lockOrder(client, orderId, actor);
    assertReturnable(order);
    await assertNoOpenReturn(client, orderId);

    const { rows: orderLines } = await client.query<OrderLine>(
      `SELECT product_id AS "productId", product_name AS name, unit_price_minor AS "unitPriceMinor",
              quantity, returned_quantity AS "returnedQuantity"
         FROM order_items WHERE order_id = $1`,
      [orderId],
    );
    const byProduct = new Map<number, OrderLine>(orderLines.map((l: OrderLine) => [l.productId, l]));

    const seen = new Set<number>();
    let valueBefore = 0n;
    for (const l of orderLines) valueBefore += BigInt(l.unitPriceMinor) * BigInt(l.returnedQuantity);
    let valueThis = 0n;
    for (const line of lines) {
      if (seen.has(line.productId)) {
        throw new AppError(422, 'duplicate_item', 'Each product may appear only once in a return', line);
      }
      seen.add(line.productId);
      const orderLine = byProduct.get(line.productId);
      if (!orderLine) throw new AppError(422, 'item_not_in_order', 'The order has no such item', line);
      const available = orderLine.quantity - orderLine.returnedQuantity;
      if (line.quantity > available) {
        throw new AppError(422, 'return_quantity_exceeded', 'More units than were bought and not yet returned', {
          productId: line.productId,
          requested: line.quantity,
          available,
        });
      }
      valueThis += BigInt(orderLine.unitPriceMinor) * BigInt(line.quantity);
    }
    const amountMinor = Number(discounted(valueBefore + valueThis, order) - discounted(valueBefore, order));

    const payments = await loadRefundablePayments(client, orderId);
    if (payments.some((p) => p.refundPending)) throw statusConflict('refund_processing');
    const parts = allocate(amountMinor, payments);

    const { rows: returnRows } = await client.query<{ id: number }>(
      `INSERT INTO order_returns (order_id, status, currency, amount_minor, reason, created_by)
       VALUES ($1, 'pending', $2, $3, $4, $5)
       RETURNING id`,
      [orderId, order.currency, amountMinor, reason, actor.id],
    );
    const returnId = returnRows[0].id;
    await client.query(
      `INSERT INTO order_return_items (return_id, product_id, quantity, value_minor)
       SELECT $1, t.product_id, t.quantity, t.quantity * oi.unit_price_minor
         FROM unnest($2::bigint[], $3::int[]) AS t(product_id, quantity)
         JOIN order_items oi ON oi.order_id = $4 AND oi.product_id = t.product_id`,
      [returnId, lines.map((l) => l.productId), lines.map((l) => l.quantity), orderId],
    );
    // Reserve the units, so they cannot be returned twice while the refund is in flight.
    await client.query(
      `UPDATE order_items oi
          SET returned_quantity = oi.returned_quantity + t.quantity
         FROM unnest($2::bigint[], $3::int[]) AS t(product_id, quantity)
        WHERE oi.order_id = $1 AND oi.product_id = t.product_id`,
      [orderId, lines.map((l) => l.productId), lines.map((l) => l.quantity)],
    );

    const planned: PlannedRefund[] = [];
    for (const part of parts) {
      planned.push(await insertPendingRefund(client, { orderId, payment: part.payment, amountMinor: part.amountMinor, reason, returnId }));
    }
    if (planned.length === 0) {
      // Nothing to pay back (items worth less than a kopeck/cent after discount): done at once.
      await settleReturn(client, orderId, returnId);
    }
    return { returnId, planned, ownerId: order.userId };
  });

  return finishRefunds(orderId, actor, prepared.returnId, prepared.planned, reason);
}

/** Retries the failed refunds of a partly refunded return, with the same amounts and keys. */
export async function retryReturn(orderId: number, returnId: number, actor: AuthUser): Promise<ReturnResult> {
  const prepared = await withTransaction(async (client) => {
    await lockOrder(client, orderId, actor);
    const { rows } = await client.query<{ status: string; reason: string }>(
      'SELECT status, reason FROM order_returns WHERE id = $1 AND order_id = $2 FOR UPDATE',
      [returnId, orderId],
    );
    const ret = rows[0];
    if (!ret) throw notFound('Return not found');
    if (ret.status === 'pending') throw conflict('return_in_progress', 'This return is in progress');
    if (ret.status !== 'partially_refunded') {
      throw conflict('return_not_retryable', `Return is ${ret.status}; only a partly refunded return can be retried`);
    }

    // Per payment of this return: the planned amount, and whether it was refunded yet.
    const { rows: shares } = await client.query<{ paymentId: number; amountMinor: number; done: boolean }>(
      `SELECT payment_id AS "paymentId", min(amount_minor)::bigint AS "amountMinor",
              bool_or(status = 'succeeded') AS done
         FROM refunds WHERE return_id = $1
        GROUP BY payment_id`,
      [returnId],
    );
    const payments = new Map<number, RefundablePayment>(
      (await loadRefundablePayments(client, orderId)).map((p) => [p.id, p]),
    );
    const planned: PlannedRefund[] = [];
    for (const share of shares.filter((s) => !s.done)) {
      const payment = payments.get(share.paymentId);
      if (!payment || payment.refundPending) throw statusConflict('refund_processing');
      if (payment.refundableMinor < share.amountMinor) {
        throw new AppError(500, 'refund_state_inconsistent', `Payment ${payment.id} has less left to refund than planned`);
      }
      planned.push(await insertPendingRefund(client, { orderId, payment, amountMinor: share.amountMinor, reason: ret.reason, returnId }));
    }
    await client.query(`UPDATE order_returns SET status = 'pending', updated_at = now() WHERE id = $1`, [returnId]);
    if (planned.length === 0) await settleReturn(client, orderId, returnId);
    return { planned, reason: ret.reason };
  });

  return finishRefunds(orderId, actor, returnId, prepared.planned, prepared.reason);
}

/** Steps 2 and 3: provider calls, then the outcome. */
async function finishRefunds(
  orderId: number,
  actor: AuthUser,
  returnId: number,
  planned: PlannedRefund[],
  reason: string,
): Promise<ReturnResult> {
  const results = await executeRefunds(planned, orderId, reason);
  const { order, status } = await withTransaction(async (client) => {
    await recordRefundOutcomes(client, results);
    const status = planned.length > 0 ? await settleReturn(client, orderId, returnId) : 'succeeded';
    return { order: (await fetchOrder(client, orderId))!, status };
  });

  const view = presentOrder(order, actor);
  if (status === 'failed') {
    throw new AppError(502, 'refund_failed', 'Refund failed; the items were not returned. Try again later', {
      returnId,
      failures: refundFailures(results),
      order: view,
    });
  }
  if (status === 'partially_refunded') {
    throw new AppError(
      502,
      'refund_partially_failed',
      'Some payments were refunded, others failed; retry the return to refund the rest',
      { returnId, failures: refundFailures(results), order: view },
    );
  }
  kickNotificationDispatch();
  return { order: view, returnId };
}

type ReturnStatus = 'succeeded' | 'failed' | 'partially_refunded';

/**
 * Decides the return's state from its refunds (called in the transaction that recorded
 * the outcomes). Success puts the items back in stock and notifies the customer.
 */
async function settleReturn(client: PoolClient, orderId: number, returnId: number): Promise<ReturnStatus> {
  const { rows } = await client.query<{ amountMinor: number; refundedMinor: number; reason: string; currency: Currency; userId: number }>(
    `SELECT r.amount_minor AS "amountMinor", r.reason, r.currency, o.user_id AS "userId",
            COALESCE((SELECT sum(f.amount_minor) FROM refunds f
                       WHERE f.return_id = r.id AND f.status = 'succeeded'), 0)::bigint AS "refundedMinor"
       FROM order_returns r
       JOIN orders o ON o.id = r.order_id
      WHERE r.id = $1`,
    [returnId],
  );
  const ret = rows[0];
  const { rows: items } = await client.query<{ productId: number; quantity: number; name: string }>(
    `SELECT ri.product_id AS "productId", ri.quantity, oi.product_name AS name
       FROM order_return_items ri
       JOIN order_items oi ON oi.order_id = $2 AND oi.product_id = ri.product_id
      WHERE ri.return_id = $1
      ORDER BY ri.product_id`,
    [returnId, orderId],
  );

  let status: ReturnStatus;
  if (ret.refundedMinor === ret.amountMinor) {
    status = 'succeeded';
    await restock(client, items);
    const { rows: refunds } = await client.query<{ amountMinor: number; method: 'card' | 'paypal'; cardLast4: string | null }>(
      `SELECT f.amount_minor AS "amountMinor", p.method, p.card_last4 AS "cardLast4"
         FROM refunds f JOIN payments p ON p.id = f.payment_id
        WHERE f.return_id = $1 AND f.status = 'succeeded'
        ORDER BY f.id`,
      [returnId],
    );
    await enqueueNotification(client, ret.userId, {
      subject: `Возврат по заказу №${orderId}`,
      body:
        `По заказу №${orderId} оформлен возврат товаров:\n` +
        items.map((i) => `— ${i.name} × ${i.quantity}`).join('\n') +
        `\nПричина: ${ret.reason}\n` +
        (refunds.length > 0
          ? `Сумма возврата ${formatMoney(ret.amountMinor, ret.currency)}:\n` +
            refunds.map((f) => `— ${formatMoney(f.amountMinor, ret.currency)} ${refundDestination(f)}`).join('\n') +
            `\nСрок зачисления зависит от банка или платёжной системы.`
          : 'Сумма к возврату с учётом скидки заказа — 0.'),
    });
  } else if (ret.refundedMinor === 0) {
    status = 'failed';
    // Release the reservation: the items count as not returned.
    await client.query(
      `UPDATE order_items oi
          SET returned_quantity = oi.returned_quantity - ri.quantity
         FROM order_return_items ri
        WHERE ri.return_id = $1 AND oi.order_id = $2 AND oi.product_id = ri.product_id`,
      [returnId, orderId],
    );
  } else {
    status = 'partially_refunded';
  }
  await client.query(
    `UPDATE order_returns
        SET status = $2, updated_at = now(),
            completed_at = CASE WHEN $2 = 'partially_refunded' THEN NULL ELSE now() END
      WHERE id = $1`,
    [returnId, status],
  );
  return status;
}
