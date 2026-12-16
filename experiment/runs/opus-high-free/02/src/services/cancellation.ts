import { PoolClient } from 'pg';
import { AuthUser } from '../auth';
import { pool, withTransaction } from '../db';
import { AppError, notFound } from '../errors';
import { enqueueNotification, formatRub, kickNotificationDispatch } from '../notifications';
import { paymentGateway as cardGateway } from '../payments/gateway';
import { kopecksToPaypalValue, PaypalApiError, paypalClient } from '../payments/paypal';
import { canAccess, fetchOrder, Order, OrderStatus, PaymentMethod, statusConflict } from './orders';

/*
 * Cancellation rules:
 *   awaiting_payment  -> cancelled immediately, stock returned;
 *   paid              -> refund through the provider that took the money, then
 *                        cancelled + stock returned (refund_processing in between);
 *   delivered         -> cannot be cancelled;
 *   *_processing      -> 409, an operation with the provider is in flight.
 * The customer is notified (via the outbox) whenever an order is cancelled.
 * Owner or admin may cancel.
 */

export async function cancelOrder(orderId: number, actor: AuthUser): Promise<Order> {
  const { rows } = await pool.query<{ userId: number; status: OrderStatus }>(
    'SELECT user_id AS "userId", status FROM orders WHERE id = $1',
    [orderId],
  );
  const order = rows[0];
  if (!order || !canAccess(order, actor)) throw notFound('Order not found');

  switch (order.status) {
    case 'awaiting_payment':
      return cancelUnpaid(orderId, actor);
    case 'paid':
      return cancelPaidWithRefund(orderId, actor);
    default:
      // delivered, cancelled, payment_processing, refund_processing
      throw statusConflict(order.status);
  }
}

/** Returns all items of the order to stock. Products are locked in id order, as in checkout. */
async function returnStock(client: PoolClient, orderId: number): Promise<void> {
  await client.query(
    `SELECT p.id
       FROM products p
       JOIN order_items oi ON oi.product_id = p.id
      WHERE oi.order_id = $1
      ORDER BY p.id
        FOR UPDATE OF p`,
    [orderId],
  );
  await client.query(
    `UPDATE products p
        SET stock = p.stock + oi.quantity,
            updated_at = now()
       FROM order_items oi
      WHERE oi.order_id = $1
        AND oi.product_id = p.id`,
    [orderId],
  );
}

async function lockOrder(client: PoolClient, orderId: number, actor: AuthUser) {
  const { rows } = await client.query<{ userId: number; status: OrderStatus }>(
    'SELECT user_id AS "userId", status FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const order = rows[0];
  if (!order || !canAccess(order, actor)) throw notFound('Order not found');
  return order;
}

function cancelledBy(actor: AuthUser, ownerId: number): string {
  return actor.id === ownerId ? 'по вашему запросу' : 'администратором магазина';
}

// ---------------------------------------------------------------- unpaid

async function cancelUnpaid(orderId: number, actor: AuthUser): Promise<Order> {
  const order = await withTransaction(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    if (locked.status !== 'awaiting_payment') throw statusConflict(locked.status);

    await returnStock(client, orderId);
    await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1`,
      [orderId],
    );
    // An unfinished PayPal payment is abandoned; it was never captured, so no money moved.
    await client.query(
      `UPDATE payments SET status = 'cancelled', updated_at = now()
        WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
    await enqueueNotification(client, locked.userId, {
      subject: `Заказ №${orderId} отменён`,
      body: `Заказ №${orderId} отменён ${cancelledBy(actor, locked.userId)}. Оплата по нему не списывалась.`,
    });
    return (await fetchOrder(client, orderId))!;
  });
  kickNotificationDispatch();
  return order;
}

// ---------------------------------------------------------------- paid

interface PaidPayment {
  id: number;
  method: PaymentMethod;
  amountKopecks: number;
  providerPaymentId: string | null;
  providerCaptureId: string | null;
  cardLast4: string | null;
}

type RefundOutcome = { ok: true; providerRefundId: string } | { ok: false; reason: string };

/**
 * Refunds through the same provider and the same payment the money came from.
 * The idempotency key is derived from the payment id, so a retry after a lost
 * response can never refund the same payment twice.
 */
async function refundThroughProvider(payment: PaidPayment, orderId: number): Promise<RefundOutcome> {
  const idempotencyKey = `refund-payment-${payment.id}`;
  try {
    switch (payment.method) {
      case 'card': {
        if (!payment.providerPaymentId) return { ok: false, reason: 'provider_payment_id_missing' };
        const result = await cardGateway.refund({
          providerPaymentId: payment.providerPaymentId,
          amountKopecks: payment.amountKopecks,
          idempotencyKey,
        });
        return result.status === 'succeeded'
          ? { ok: true, providerRefundId: result.providerRefundId }
          : { ok: false, reason: result.reason };
      }
      case 'paypal': {
        if (!payment.providerCaptureId) return { ok: false, reason: 'paypal_capture_id_missing' };
        const result = await paypalClient.refundCapture(
          payment.providerCaptureId,
          {
            amount: { currency_code: 'RUB', value: kopecksToPaypalValue(payment.amountKopecks) },
            note_to_payer: `Refund for order #${orderId}`,
          },
          idempotencyKey,
        );
        // PENDING means PayPal accepted the refund and will complete it asynchronously.
        return result.status === 'COMPLETED' || result.status === 'PENDING'
          ? { ok: true, providerRefundId: result.id }
          : { ok: false, reason: `paypal_refund_${result.status.toLowerCase()}` };
      }
    }
  } catch (err) {
    console.error(`Refund failed for order ${orderId} (${payment.method}):`, (err as Error).message);
    return { ok: false, reason: err instanceof PaypalApiError ? err.issue : 'provider_unavailable' };
  }
}

function refundDestination(payment: PaidPayment): string {
  return payment.method === 'card' ? `на карту •••• ${payment.cardLast4}` : 'на ваш счёт PayPal';
}

/**
 * Three steps so no DB transaction stays open during the provider call:
 *   1. paid -> refund_processing, write a pending refund row (blocks delivery,
 *      a second cancellation and anything else that expects `paid`);
 *   2. call the provider;
 *   3. success: refund succeeded, stock returned, order cancelled, customer notified;
 *      failure: refund failed, order back to paid (cancellation can be retried).
 */
async function cancelPaidWithRefund(orderId: number, actor: AuthUser): Promise<Order> {
  const prepared = await withTransaction(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    if (locked.status !== 'paid') throw statusConflict(locked.status);

    const { rows } = await client.query<PaidPayment>(
      `SELECT id, method,
              amount_kopecks      AS "amountKopecks",
              provider_payment_id AS "providerPaymentId",
              provider_capture_id AS "providerCaptureId",
              card_last4          AS "cardLast4"
         FROM payments
        WHERE order_id = $1 AND status = 'succeeded'`,
      [orderId],
    );
    const payment = rows[0];
    if (!payment) {
      throw new AppError(500, 'payment_record_missing', `Paid order ${orderId} has no successful payment`);
    }

    await client.query(
      `UPDATE orders SET status = 'refund_processing', updated_at = now() WHERE id = $1`,
      [orderId],
    );
    const { rows: refundRows } = await client.query<{ id: number }>(
      `INSERT INTO refunds (order_id, payment_id, amount_kopecks, status)
       VALUES ($1, $2, $3, 'pending')
       RETURNING id`,
      [orderId, payment.id, payment.amountKopecks],
    );
    return { ownerId: locked.userId, payment, refundId: refundRows[0].id };
  });

  const outcome = await refundThroughProvider(prepared.payment, orderId);

  const order = await withTransaction(async (client) => {
    if (outcome.ok) {
      await client.query(
        `UPDATE refunds SET status = 'succeeded', provider_refund_id = $2, updated_at = now() WHERE id = $1`,
        [prepared.refundId, outcome.providerRefundId],
      );
      await returnStock(client, orderId);
      await client.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now()
          WHERE id = $1 AND status = 'refund_processing'`,
        [orderId],
      );
      await enqueueNotification(client, prepared.ownerId, {
        subject: `Заказ №${orderId} отменён, деньги возвращены`,
        body:
          `Заказ №${orderId} отменён ${cancelledBy(actor, prepared.ownerId)}. ` +
          `Возврат ${formatRub(prepared.payment.amountKopecks)} оформлен ${refundDestination(prepared.payment)}. ` +
          `Срок зачисления зависит от банка или платёжной системы.`,
      });
    } else {
      await client.query(
        `UPDATE refunds SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1`,
        [prepared.refundId, outcome.reason],
      );
      await client.query(
        `UPDATE orders SET status = 'paid', updated_at = now()
          WHERE id = $1 AND status = 'refund_processing'`,
        [orderId],
      );
    }
    return (await fetchOrder(client, orderId))!;
  });

  if (!outcome.ok) {
    throw new AppError(502, 'refund_failed', 'Refund failed, the order was not cancelled; try again later', {
      reason: outcome.reason,
      order,
    });
  }
  kickNotificationDispatch();
  return order;
}
