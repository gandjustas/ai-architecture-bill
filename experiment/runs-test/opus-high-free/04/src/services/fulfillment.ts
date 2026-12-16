import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, conflict, forbidden, notFound } from '../errors';
import { can } from '../permissions';
import type { Notifier } from '../notifications/notifier';
import type { PaymentProviders } from '../payment/providers';
import { formatMoney } from '../money';
import { dispatchNotifications, enqueueOrderNotification } from './notifications';
import { Order, loadOrder, lockOrder } from './orders';
import { PaymentRow, Refund, RefundRow, toRefund, voidPendingPayments } from './payment-records';

export interface FulfillmentDeps {
  pool: Pool;
  payments: PaymentProviders;
  notifier: Notifier;
}

const METHOD_NAMES = { card: 'банковскую карту', paypal: 'PayPal' } as const;

/** The provider refused the refund; the order stays paid and can be cancelled again later. */
export class RefundFailedError extends HttpError {
  constructor(public readonly refund: Refund) {
    super(409, 'refund_failed', 'The payment provider refused the refund; the order was not cancelled', {
      reason: refund.failureReason,
      refundId: refund.id,
    });
  }
}

/**
 * Admin marks a paid order as delivered. A delivered order can no longer be cancelled.
 */
export async function markDelivered(deps: FulfillmentDeps, orderId: number): Promise<Order> {
  const notificationId = await withTransaction(deps.pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (!order) throw notFound('Order not found');
    if (order.status === 'pending') throw conflict('order_not_paid', 'Only a paid order can be delivered');
    if (order.status === 'delivered') throw conflict('order_already_delivered', 'Order is already delivered');
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');

    await client.query(`UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`, [orderId]);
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

async function restoreStock(client: PoolClient, orderId: number): Promise<void> {
  // Lock product rows in id order, same as placeOrder, then return the items to stock.
  await client.query(
    `SELECT p.id FROM products p JOIN order_items oi ON oi.product_id = p.id
     WHERE oi.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
    [orderId],
  );
  await client.query(
    `UPDATE products p SET stock = p.stock + oi.quantity, updated_at = now()
     FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
    [orderId],
  );
}

/**
 * Refunds the order's successful payment through the provider that took it, in the currency
 * it was paid in (always the order currency). Runs under the
 * order lock. The idempotency key is derived from the provider's transaction id, so a retry
 * after a crash or timeout cannot pay the customer twice.
 */
async function refundPayment(client: PoolClient, deps: FulfillmentDeps, orderId: number): Promise<Refund> {
  const { rows: [payment] } = await client.query<PaymentRow>(
    `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  if (!payment || !payment.transaction_id) {
    throw new Error(`Paid order ${orderId} has no successful payment`);
  }
  const provider = deps.payments[payment.method];
  const outcome = await provider.refund({
    transactionId: payment.transaction_id,
    amountMinor: payment.amount_minor,
    currency: payment.currency,
    idempotencyKey: `refund-${payment.method}-${payment.transaction_id}`,
  });
  const { rows: [row] } = await client.query<RefundRow>(
    `INSERT INTO refunds (order_id, payment_id, method, amount_minor, currency, status, provider_refund_id, failure_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      orderId,
      payment.id,
      payment.method,
      payment.amount_minor,
      payment.currency,
      outcome.status,
      outcome.status === 'succeeded' ? outcome.refundId : null,
      outcome.status === 'failed' ? outcome.reason : null,
    ],
  );
  return toRefund(row);
}

/**
 * Cancels an order. Allowed for the customer who placed it and for users with
 * orders:cancel:any (admin). Refunding someone else's paid order additionally needs
 * refunds:create, so a role that may see payments (support) can never give money back.
 *
 *  - pending: an unfinished PayPal checkout is voided;
 *  - paid: the money is refunded through the same provider; if the provider refuses,
 *    the order stays paid and nothing else changes (the failed attempt is recorded);
 *  - delivered or already cancelled: refused.
 * Stock is returned and the customer is notified (via the outbox, after commit).
 */
export async function cancelOrder(
  deps: FulfillmentDeps,
  user: AuthUser,
  orderId: number,
): Promise<{ order: Order; refund: Refund | null }> {
  const result = await withTransaction(deps.pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (!order) throw notFound('Order not found');
    const isOwner = order.user_id === user.id;
    if (!isOwner && !can(user, 'orders:cancel:any')) {
      if (can(user, 'orders:read:any') || can(user, 'payments:read:any')) {
        throw forbidden('You may not cancel other customers\' orders');
      }
      throw notFound('Order not found');
    }
    if (order.status === 'delivered') throw conflict('order_delivered', 'A delivered order cannot be cancelled');
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'Order is cancelled');

    let refund: Refund | null = null;
    if (order.status === 'paid') {
      if (!isOwner && !can(user, 'refunds:create')) {
        throw forbidden('Permission refunds:create required to refund this order');
      }
      refund = await refundPayment(client, deps, orderId);
      if (refund.status === 'failed') {
        // Commit only the record of the failed attempt; the order stays paid.
        return { kind: 'refund_failed' as const, refund };
      }
    }

    await restoreStock(client, orderId);
    await client.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [orderId]);
    const abandoned = await voidPendingPayments(client, orderId);

    const body = refund
      ? `Ваш заказ №${orderId} отменён. Деньги (${formatMoney(refund.amountMinor, refund.currency)}) возвращены на ${METHOD_NAMES[refund.method]}.`
      : `Ваш заказ №${orderId} отменён.`;
    const notificationId = await enqueueOrderNotification(
      client,
      orderId,
      refund ? 'order_cancelled_refunded' : 'order_cancelled',
      `Заказ №${orderId} отменён`,
      body,
    );
    return { kind: 'cancelled' as const, refund, abandoned, notificationId };
  });

  if (result.kind === 'refund_failed') {
    throw new RefundFailedError(result.refund);
  }
  await Promise.all(result.abandoned.map((id) => deps.payments.paypal.abandon(id)));
  await dispatchNotifications(deps.pool, deps.notifier, [result.notificationId]);
  return { order: await loadOrder(deps.pool, orderId), refund: result.refund };
}
