import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, conflict, forbidden, notFound } from '../errors';
import { can, canInRegion } from '../permissions';
import type { Notifier } from '../notifications/notifier';
import type { PaymentProviders } from '../payment/providers';
import { formatMoney } from '../money';
import { dispatchNotifications, enqueueOrderNotification } from './notifications';
import { LockedOrder, Order, assertNoCancellationInProgress, loadOrder, lockOrder, staffSeesOrder } from './orders';
import { Refund, RefundRow, toRefund, voidPendingPayments } from './payment-records';
import { assertNoIncompleteItemRefund } from './item-refunds';
import { METHOD_NAMES, refundFromPayment, refundablePayments, returnToStock } from './refunding';

export interface FulfillmentDeps {
  pool: Pool;
  payments: PaymentProviders;
  notifier: Notifier;
}

/**
 * A provider refused a refund, so the order was not cancelled. If no money went back, nothing
 * changed. If some payments were refunded, the cancellation stays in progress (the order is
 * frozen) and cancelling again refunds only what is left.
 */
export class RefundFailedError extends HttpError {
  constructor(failed: Refund, refunds: Refund[], cancellationInProgress: boolean) {
    super(
      409,
      'refund_failed',
      cancellationInProgress
        ? 'Some refunds failed; the cancellation is in progress, cancel again to refund the rest'
        : 'The payment provider refused the refund; the order was not cancelled',
      { reason: failed.failureReason, refundId: failed.id, refunds, cancellationInProgress },
    );
  }
}

/**
 * Locks an order a staff member works on with a regional permission (assembly, delivery):
 * only orders delivered to the staff member's region. Others are reported as not found,
 * or 403 if the user can see the order but lacks the permission.
 */
async function lockRegionalOrder(
  client: PoolClient,
  user: AuthUser,
  orderId: number,
  permission: 'orders:assemble' | 'orders:deliver',
): Promise<LockedOrder> {
  const order = await lockOrder(client, orderId);
  if (!order) throw notFound('Order not found');
  if (!canInRegion(user, permission, order.delivery_region)) {
    if (staffSeesOrder(user, order.delivery_region)) throw forbidden(`Permission ${permission} required`);
    throw notFound('Order not found');
  }
  return order;
}

/**
 * Marks that warehouse assembly of the order has started (pending or paid orders).
 * From then on the order can no longer be cancelled, paid or not.
 */
export async function startAssembly(deps: FulfillmentDeps, user: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(deps.pool, async (client) => {
    const order = await lockRegionalOrder(client, user, orderId, 'orders:assemble');
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');
    if (order.status === 'delivered') throw conflict('order_delivered', 'Order is already delivered');
    if (order.assembly_started_at) throw conflict('assembly_already_started', 'Assembly has already started');
    assertNoCancellationInProgress(order);
    await client.query('UPDATE orders SET assembly_started_at = now() WHERE id = $1', [orderId]);
  });
  return loadOrder(deps.pool, orderId);
}

/**
 * Marks a paid order as delivered. A delivered order can no longer be cancelled.
 * A delivered order has obviously been assembled, so the assembly mark is set if missing.
 */
export async function markDelivered(deps: FulfillmentDeps, user: AuthUser, orderId: number): Promise<Order> {
  const notificationId = await withTransaction(deps.pool, async (client) => {
    const order = await lockRegionalOrder(client, user, orderId, 'orders:deliver');
    if (order.status === 'pending') throw conflict('order_not_paid', 'Only a paid order can be delivered');
    if (order.status === 'delivered') throw conflict('order_already_delivered', 'Order is already delivered');
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');
    assertNoCancellationInProgress(order);

    await client.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now(),
         assembly_started_at = COALESCE(assembly_started_at, now())
       WHERE id = $1`,
      [orderId],
    );
    return enqueueOrderNotification(
      client,
      orderId,
      'order_delivered',
      `Заказ №${orderId} доставлен`,
      `Ваш заказ №${orderId} доставлен. Спасибо за покупку!`,
    );
  });
  await dispatchNotifications(deps.pool, deps.notifier, [notificationId]);
  return loadOrder(deps.pool, orderId);
}

/**
 * Cancels an order, giving a reason. Allowed for the customer who placed it and for users
 * with orders:cancel:region (manager, admin) when the order is delivered to their region.
 * Refunding someone else's order additionally needs refunds:create, so a role that may see
 * payments (support) can never give money back.
 *
 *  - once assembly has started, no order can be cancelled, paid or not;
 *  - what is left of every successful payment (an order may be paid in parts, by different
 *    methods; items may already have been refunded) is refunded through the provider that
 *    took it; this applies to a fully paid order and to a pending one that is partly paid;
 *  - refused while an item refund is still waiting for part of its money;
 *  - if a provider refuses: when no money has gone back, nothing changes apart from the
 *    record of the failed attempt; when some has, the cancellation stays in progress (the
 *    order is frozen) and cancelling again refunds only the payments still unrefunded;
 *  - an unfinished PayPal checkout is voided;
 *  - delivered or already cancelled: refused.
 * The items not refunded before go back to stock and the customer is notified (via the
 * outbox, after commit). The response lists the refunds made by cancelling.
 * The reason is stored on the order and the refunds, sent to the payment providers and
 * included in the notification. A retried cancellation keeps the reason given first.
 */
export async function cancelOrder(
  deps: FulfillmentDeps,
  user: AuthUser,
  orderId: number,
  requestedReason: string,
): Promise<{ order: Order; refunds: Refund[] }> {
  const result = await withTransaction(deps.pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (!order) throw notFound('Order not found');
    const isOwner = order.user_id === user.id;
    if (!isOwner && !canInRegion(user, 'orders:cancel:region', order.delivery_region)) {
      if (staffSeesOrder(user, order.delivery_region)) {
        throw forbidden('You may not cancel other customers\' orders');
      }
      throw notFound('Order not found');
    }
    if (order.status === 'delivered') throw conflict('order_delivered', 'A delivered order cannot be cancelled');
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');
    if (order.assembly_started_at) {
      throw conflict('assembly_started', 'Assembly of the order has started; it can no longer be cancelled', {
        assemblyStartedAt: order.assembly_started_at.toISOString(),
      });
    }
    const reason =
      order.cancellation_requested_at && order.cancellation_reason ? order.cancellation_reason : requestedReason;

    await assertNoIncompleteItemRefund(client, orderId);

    const pendingRefunds = await refundablePayments(client, orderId);
    if (pendingRefunds.length > 0 && !isOwner && !can(user, 'refunds:create')) {
      throw forbidden('Permission refunds:create required to refund this order');
    }
    const attempted: Refund[] = [];
    for (const payment of pendingRefunds) {
      const left = payment.amount_minor - payment.refunded_minor;
      attempted.push(await refundFromPayment(client, deps.payments, payment, left, reason, null));
    }
    const failed = attempted.find((r) => r.status === 'failed');
    // Refunds made by cancelling (this attempt and earlier ones), not earlier item refunds.
    const { rows: refundedRows } = await client.query<RefundRow>(
      `SELECT * FROM refunds WHERE order_id = $1 AND status = 'succeeded' AND item_refund_id IS NULL ORDER BY id`,
      [orderId],
    );
    const refunded = refundedRows.map(toRefund);

    if (failed) {
      // Commit the refunds that went through and the records of the failed attempts.
      const inProgress = refunded.length > 0;
      if (inProgress) {
        await client.query(
          `UPDATE orders SET cancellation_requested_at = COALESCE(cancellation_requested_at, now()),
             cancellation_reason = $2
           WHERE id = $1`,
          [orderId, reason],
        );
      }
      return { kind: 'refund_failed' as const, failed, attempted, inProgress };
    }

    const { rows: items } = await client.query<{ product_id: number; left: number }>(
      'SELECT product_id, quantity - refunded_quantity AS left FROM order_items WHERE order_id = $1',
      [orderId],
    );
    await returnToStock(client, items.map((i) => ({ productId: i.product_id, quantity: i.left })));
    await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $2, cancelled_by = $3
       WHERE id = $1`,
      [orderId, reason, user.id],
    );
    const abandoned = await voidPendingPayments(client, orderId);

    const lines = [`Ваш заказ №${orderId} отменён.`, `Причина: ${reason}`];
    for (const refund of refunded) {
      lines.push(`Деньги (${formatMoney(refund.amountMinor, refund.currency)}) возвращены на ${METHOD_NAMES[refund.method]}.`);
    }
    const notificationId = await enqueueOrderNotification(
      client,
      orderId,
      refunded.length > 0 ? 'order_cancelled_refunded' : 'order_cancelled',
      `Заказ №${orderId} отменён`,
      lines.join('\n'),
    );
    return { kind: 'cancelled' as const, refunds: refunded, abandoned, notificationId };
  });

  if (result.kind === 'refund_failed') {
    throw new RefundFailedError(result.failed, result.attempted, result.inProgress);
  }
  await Promise.all(result.abandoned.map((id) => deps.payments.paypal.abandon(id)));
  await dispatchNotifications(deps.pool, deps.notifier, [result.notificationId]);
  return { order: await loadOrder(deps.pool, orderId), refunds: result.refunds };
}
