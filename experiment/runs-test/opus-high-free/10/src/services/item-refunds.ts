import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../errors';
import { type Currency, formatMoney } from '../money';
import { canInRegion } from '../permissions';
import type { FulfillmentDeps } from './fulfillment';
import { dispatchNotifications, enqueueOrderNotification } from './notifications';
import { LockedOrder, Order, assertNoCancellationInProgress, loadOrder, lockOrder, staffSeesOrder } from './orders';
import { Refund, RefundRow, toRefund } from './payment-records';
import { METHOD_NAMES, distributeRefund, returnToStock } from './refunding';

/**
 * Refunding part of an order's items without cancelling it (a manager or an admin of the
 * order's region, permission refunds:create). The items go back to stock; the money, the
 * returned items' share of the order total after its discount, goes back over the order's
 * payments. An order may have several item refunds; together with any other refunds they
 * never exceed what was paid.
 *
 * Amount: the order total is spread over its units in proportion to their price. The value of
 * everything refunded so far is floor(G × total / subtotal), G being the list-price value of
 * the refunded units; each refund takes the increase of that value. So refunds always add up
 * to at most the total, and refunding every item gives back exactly the total.
 *
 * Status of an item refund:
 *  - completed: all the money went back, the items were returned to stock;
 *  - partial: some money went back but a provider refused the rest; the items count as
 *    returned, and POST .../retry sends the rest. Until then the order takes no new item
 *    refunds and cannot be cancelled;
 *  - failed: no money went back; nothing else changed (the attempt is kept for the record).
 */

export type ItemRefundStatus = 'completed' | 'partial' | 'failed';

export interface ItemRefundLine {
  productId: number;
  name: string;
  quantity: number;
  amountMinor: number;
}

export interface ItemRefund {
  id: number;
  orderId: number;
  currency: Currency;
  amountMinor: number;
  /** Money of this item refund that has not gone back yet (non-zero only while partial). */
  outstandingMinor: number;
  status: ItemRefundStatus;
  reason: string;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
  lines: ItemRefundLine[];
  /** The payment refunds it was made of (attempts included). */
  refunds: Refund[];
}

interface ItemRefundRow {
  id: number;
  order_id: number;
  currency: Currency;
  amount_minor: number;
  status: ItemRefundStatus;
  reason: string;
  created_by: number;
  created_at: Date;
  updated_at: Date;
}

export class ItemRefundFailedError extends HttpError {
  constructor(itemRefund: ItemRefund) {
    const failed = itemRefund.refunds.filter((r) => r.status === 'failed');
    super(
      409,
      'refund_failed',
      itemRefund.status === 'partial'
        ? 'Part of the money could not be refunded; the items are returned, retry the item refund to send the rest'
        : 'The payment provider refused the refund; nothing was refunded',
      { reason: failed[failed.length - 1]?.failureReason ?? null, itemRefund },
    );
  }
}

export async function loadItemRefunds(db: Pool | PoolClient, orderId: number, id?: number): Promise<ItemRefund[]> {
  const { rows } = await db.query<ItemRefundRow>(
    `SELECT * FROM item_refunds WHERE order_id = $1 AND ($2::bigint IS NULL OR id = $2) ORDER BY id`,
    [orderId, id ?? null],
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const lines = await db.query<{ item_refund_id: number; product_id: number; product_name: string; quantity: number; amount_minor: number }>(
    `SELECT l.item_refund_id, l.product_id, oi.product_name, l.quantity, l.amount_minor
     FROM item_refund_lines l
     JOIN item_refunds r ON r.id = l.item_refund_id
     JOIN order_items oi ON oi.order_id = r.order_id AND oi.product_id = l.product_id
     WHERE l.item_refund_id = ANY($1::bigint[])
     ORDER BY l.product_id`,
    [ids],
  );
  const refunds = await db.query<RefundRow>('SELECT * FROM refunds WHERE item_refund_id = ANY($1::bigint[]) ORDER BY id', [ids]);
  return rows.map((r) => {
    const parts = refunds.rows.filter((x) => x.item_refund_id === r.id).map(toRefund);
    const refunded = parts.filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountMinor, 0);
    return {
      id: r.id,
      orderId: r.order_id,
      currency: r.currency,
      amountMinor: r.amount_minor,
      outstandingMinor: r.status === 'failed' ? 0 : r.amount_minor - refunded,
      status: r.status,
      reason: r.reason,
      createdBy: r.created_by,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      lines: lines.rows
        .filter((l) => l.item_refund_id === r.id)
        .map((l) => ({ productId: l.product_id, name: l.product_name, quantity: l.quantity, amountMinor: l.amount_minor })),
      refunds: parts,
    };
  });
}

/** An item refund still waiting for part of its money freezes refunds and cancellation. */
export async function assertNoIncompleteItemRefund(client: PoolClient, orderId: number): Promise<void> {
  const { rows } = await client.query<{ id: number }>(
    `SELECT id FROM item_refunds WHERE order_id = $1 AND status = 'partial'`,
    [orderId],
  );
  if (rows[0]) {
    throw conflict('item_refund_incomplete', 'An item refund of this order is waiting for part of its money; retry it first', {
      itemRefundId: rows[0].id,
    });
  }
}

/** Only staff with refunds:create in the order's region; others get 403 if they can see the order, else 404. */
async function lockOrderForItemRefund(client: PoolClient, user: AuthUser, orderId: number): Promise<LockedOrder> {
  const order = await lockOrder(client, orderId);
  if (!order) throw notFound('Order not found');
  if (!canInRegion(user, 'refunds:create', order.delivery_region)) {
    if (order.user_id === user.id || staffSeesOrder(user, order.delivery_region)) {
      throw forbidden('Permission refunds:create required in the order region');
    }
    throw notFound('Order not found');
  }
  if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');
  if (order.status === 'pending') throw conflict('order_not_paid', 'Only a paid order can have items refunded');
  assertNoCancellationInProgress(order);
  return order;
}

/** Floor of value × total / subtotal, exact for any sizes (bigint). */
function shareOfTotal(valueMinor: number, totalMinor: number, subtotalMinor: number): number {
  if (subtotalMinor === 0) return 0;
  return Number((BigInt(valueMinor) * BigInt(totalMinor)) / BigInt(subtotalMinor));
}

/** Sends the customer the item refund summary once all its money has gone back. */
async function notifyCompleted(client: PoolClient, orderId: number, itemRefundId: number): Promise<number> {
  const [refund] = await loadItemRefunds(client, orderId, itemRefundId);
  const lines = [
    `По заказу №${orderId} оформлен возврат.`,
    ...refund.lines.map((l) => `${l.name} × ${l.quantity}: ${formatMoney(l.amountMinor, refund.currency)}`),
    `Причина: ${refund.reason}`,
  ];
  for (const part of refund.refunds.filter((p) => p.status === 'succeeded')) {
    lines.push(`Деньги (${formatMoney(part.amountMinor, part.currency)}) возвращены на ${METHOD_NAMES[part.method]}.`);
  }
  return enqueueOrderNotification(client, orderId, 'order_items_refunded', `Возврат по заказу №${orderId}`, lines.join('\n'));
}

export interface ItemRefundResult {
  order: Order;
  itemRefund: ItemRefund;
}

async function finish(
  deps: FulfillmentDeps,
  orderId: number,
  outcome: { itemRefundId: number; notificationId: number | null },
): Promise<ItemRefundResult> {
  if (outcome.notificationId !== null) {
    await dispatchNotifications(deps.pool, deps.notifier, [outcome.notificationId]);
  }
  const [itemRefund] = await loadItemRefunds(deps.pool, orderId, outcome.itemRefundId);
  if (itemRefund.status !== 'completed') throw new ItemRefundFailedError(itemRefund);
  return { order: await loadOrder(deps.pool, orderId), itemRefund };
}

/**
 * Refunds the given items of a paid (or delivered) order without cancelling it.
 * `items`: which products and how many units of each; at most what is still in the order.
 */
export async function refundItems(
  deps: FulfillmentDeps,
  user: AuthUser,
  orderId: number,
  items: ReadonlyArray<{ productId: number; quantity: number }>,
  reason: string,
): Promise<ItemRefundResult> {
  const ids = items.map((i) => i.productId);
  if (new Set(ids).size !== ids.length) throw badRequest('Each product may be listed only once');

  const outcome = await withTransaction(deps.pool, async (client) => {
    const order = await lockOrderForItemRefund(client, user, orderId);
    await assertNoIncompleteItemRefund(client, orderId);

    const { rows: [totals] } = await client.query<{ subtotal_minor: number; total_minor: number }>(
      'SELECT subtotal_minor, total_minor FROM orders WHERE id = $1',
      [orderId],
    );
    const { rows: orderItems } = await client.query<{
      product_id: number;
      quantity: number;
      refunded_quantity: number;
      price_minor: number;
    }>(
      'SELECT product_id, quantity, refunded_quantity, price_minor FROM order_items WHERE order_id = $1 ORDER BY product_id FOR UPDATE',
      [orderId],
    );
    const byProduct = new Map(orderItems.map((i) => [i.product_id, i]));
    const missing = items.filter((i) => !byProduct.has(i.productId)).map((i) => i.productId);
    if (missing.length > 0) {
      throw new HttpError(422, 'item_not_in_order', 'Some products are not in this order', { productIds: missing });
    }
    const tooMany = items
      .map((i) => ({ i, item: byProduct.get(i.productId)! }))
      .filter(({ i, item }) => i.quantity > item.quantity - item.refunded_quantity)
      .map(({ i, item }) => ({
        productId: i.productId,
        requested: i.quantity,
        available: item.quantity - item.refunded_quantity,
      }));
    if (tooMany.length > 0) {
      throw conflict('refund_quantity_exceeded', 'More units than are left in the order', tooMany);
    }

    // Amount of each line: the increase of the refunded value's share of the order total.
    let refundedValue = orderItems.reduce((s, i) => s + i.refunded_quantity * i.price_minor, 0);
    const lines = [...items]
      .sort((a, b) => a.productId - b.productId)
      .map((i) => {
        const before = shareOfTotal(refundedValue, totals.total_minor, totals.subtotal_minor);
        refundedValue += i.quantity * byProduct.get(i.productId)!.price_minor;
        const after = shareOfTotal(refundedValue, totals.total_minor, totals.subtotal_minor);
        return { productId: i.productId, quantity: i.quantity, amountMinor: after - before };
      });
    const amount = lines.reduce((s, l) => s + l.amountMinor, 0);
    if (order.refunded_minor + amount > order.paid_minor) {
      throw conflict('refund_exceeds_paid', 'The refund would exceed what was paid for the order', {
        amountMinor: amount,
        paidMinor: order.paid_minor,
        refundedMinor: order.refunded_minor,
      });
    }

    const { rows: [created] } = await client.query<{ id: number }>(
      `INSERT INTO item_refunds (order_id, currency, amount_minor, status, reason, created_by)
       VALUES ($1, $2, $3, 'partial', $4, $5) RETURNING id`,
      [orderId, order.currency, amount, reason, user.id],
    );
    await client.query(
      `INSERT INTO item_refund_lines (item_refund_id, product_id, quantity, amount_minor)
       SELECT $1, * FROM UNNEST($2::bigint[], $3::int[], $4::bigint[])`,
      [created.id, lines.map((l) => l.productId), lines.map((l) => l.quantity), lines.map((l) => l.amountMinor)],
    );

    const { refundedMinor } = await distributeRefund(client, deps.payments, orderId, amount, reason, created.id);
    if (amount > 0 && refundedMinor === 0) {
      // Nothing went back: keep only the record of the attempt.
      await client.query(`UPDATE item_refunds SET status = 'failed', updated_at = now() WHERE id = $1`, [created.id]);
      return { itemRefundId: created.id, notificationId: null };
    }

    for (const l of lines) {
      await client.query(
        'UPDATE order_items SET refunded_quantity = refunded_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [orderId, l.productId, l.quantity],
      );
    }
    await returnToStock(client, lines);
    if (refundedMinor < amount) return { itemRefundId: created.id, notificationId: null };

    await client.query(`UPDATE item_refunds SET status = 'completed', updated_at = now() WHERE id = $1`, [created.id]);
    return { itemRefundId: created.id, notificationId: await notifyCompleted(client, orderId, created.id) };
  });
  return finish(deps, orderId, outcome);
}

/** Sends the money an item refund is still waiting for (status partial). */
export async function retryItemRefund(
  deps: FulfillmentDeps,
  user: AuthUser,
  orderId: number,
  itemRefundId: number,
): Promise<ItemRefundResult> {
  const outcome = await withTransaction(deps.pool, async (client) => {
    await lockOrderForItemRefund(client, user, orderId);
    const [refund] = await loadItemRefunds(client, orderId, itemRefundId);
    if (!refund) throw notFound('Item refund not found');
    if (refund.status !== 'partial') {
      throw conflict('item_refund_not_partial', `The item refund is ${refund.status}; there is nothing to retry`);
    }
    const { refundedMinor } = await distributeRefund(
      client,
      deps.payments,
      orderId,
      refund.outstandingMinor,
      refund.reason,
      refund.id,
    );
    if (refundedMinor < refund.outstandingMinor) return { itemRefundId, notificationId: null };
    await client.query(`UPDATE item_refunds SET status = 'completed', updated_at = now() WHERE id = $1`, [itemRefundId]);
    return { itemRefundId, notificationId: await notifyCompleted(client, orderId, itemRefundId) };
  });
  return finish(deps, orderId, outcome);
}
