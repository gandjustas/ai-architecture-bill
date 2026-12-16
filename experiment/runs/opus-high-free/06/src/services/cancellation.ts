import { PoolClient } from 'pg';
import { AuthUser } from '../auth';
import { pool, withTransaction } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { Currency, formatMoney, minorToDecimalString } from '../money';
import { enqueueNotification, kickNotificationDispatch } from '../notifications';
import { hasPermission } from '../permissions';
import { paymentGateway as cardGateway } from '../payments/gateway';
import { PaypalApiError, paypalClient } from '../payments/paypal';
import {
  assemblyStartedConflict,
  canReadOrder,
  fetchOrder,
  Order,
  OrderStatus,
  OrderView,
  PaymentMethod,
  presentOrder,
  statusConflict,
} from './orders';

/*
 * Cancellation rules:
 *   - once assembly has started, the order cannot be cancelled, paid or not;
 *   awaiting_payment  -> cancelled immediately, stock returned;
 *   paid              -> refund through the provider that took the money, then
 *                        cancelled + stock returned (refund_processing in between);
 *   delivered         -> cannot be cancelled (it is always assembled anyway);
 *   *_processing      -> 409, an operation with the provider is in flight.
 * Whoever cancels gives a reason. It is stored on the order and on the refund,
 * sent to the payment provider with the refund, and included in the notification
 * the customer receives (via the outbox) for every cancellation.
 *
 * Who may cancel:
 *   orders:cancel:own  -> own orders (customers);
 *   orders:cancel:any  -> any order (admins);
 *   cancelling a paid order also requires refunds:create, because it issues a refund.
 * Managers can see orders and support can see payments, but neither may cancel or refund.
 *
 * Race with "start assembly": both lock/update the same order row, so they serialize.
 * A paid cancellation holds the order in refund_processing during the provider call,
 * and assembly cannot start in that state.
 */

interface OrderRef {
  userId: number;
  status: OrderStatus;
  assemblyStartedAt: Date | null;
}

const ORDER_REF_SELECT = `SELECT user_id AS "userId", status, assembly_started_at AS "assemblyStartedAt"
                            FROM orders WHERE id = $1`;

/** 404 if the caller may not even see the order, 403 if they see it but may not cancel it. */
function authorizeCancel(order: OrderRef | undefined, actor: AuthUser): asserts order is OrderRef {
  const isOwner = !!order && order.userId === actor.id;
  const mayCancel =
    hasPermission(actor, 'orders:cancel:any') || (isOwner && hasPermission(actor, 'orders:cancel:own'));
  if (!order || (!mayCancel && !canReadOrder(order, actor))) throw notFound('Order not found');
  if (!mayCancel) throw forbidden('Your role cannot cancel this order');
}

function authorizeRefund(actor: AuthUser): void {
  if (!hasPermission(actor, 'refunds:create')) {
    throw forbidden('Cancelling a paid order issues a refund, which your role is not allowed to do');
  }
}

/** The order must still be in its cancellation window, in the expected status. */
function assertCancellable(order: OrderRef, expected: 'awaiting_payment' | 'paid'): void {
  if (order.status !== expected) throw statusConflict(order.status);
  if (order.assemblyStartedAt) throw assemblyStartedConflict();
}

export async function cancelOrder(orderId: number, actor: AuthUser, reason: string): Promise<OrderView> {
  const { rows } = await pool.query<OrderRef>(ORDER_REF_SELECT, [orderId]);
  const order = rows[0];
  authorizeCancel(order, actor);

  switch (order.status) {
    case 'awaiting_payment':
      assertCancellable(order, 'awaiting_payment');
      return presentOrder(await cancelUnpaid(orderId, actor, reason), actor);
    case 'paid':
      assertCancellable(order, 'paid');
      authorizeRefund(actor);
      return presentOrder(await cancelPaidWithRefund(orderId, actor, reason), actor);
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

/** Locks the order and re-checks authorization against the locked row. */
async function lockOrder(client: PoolClient, orderId: number, actor: AuthUser): Promise<OrderRef> {
  const { rows } = await client.query<OrderRef>(`${ORDER_REF_SELECT} FOR UPDATE`, [orderId]);
  const order = rows[0];
  authorizeCancel(order, actor);
  return order;
}

async function markCancelled(client: PoolClient, orderId: number, actor: AuthUser, reason: string): Promise<void> {
  await client.query(
    `UPDATE orders
        SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2,
            cancellation_reason = $3, updated_at = now()
      WHERE id = $1`,
    [orderId, actor.id, reason],
  );
}

function cancelledBy(actor: AuthUser, ownerId: number): string {
  return actor.id === ownerId ? 'по вашему запросу' : 'сотрудником магазина';
}

// ---------------------------------------------------------------- unpaid

async function cancelUnpaid(orderId: number, actor: AuthUser, reason: string): Promise<Order> {
  const order = await withTransaction(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    assertCancellable(locked, 'awaiting_payment');

    await returnStock(client, orderId);
    await markCancelled(client, orderId, actor, reason);
    // An unfinished PayPal payment is abandoned; it was never captured, so no money moved.
    await client.query(
      `UPDATE payments SET status = 'cancelled', updated_at = now()
        WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
    await enqueueNotification(client, locked.userId, {
      subject: `Заказ №${orderId} отменён`,
      body:
        `Заказ №${orderId} отменён ${cancelledBy(actor, locked.userId)}.\n` +
        `Причина: ${reason}\n` +
        `Оплата по заказу не списывалась.`,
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
  /** Equals the order's currency; the refund is made in it. */
  currency: Currency;
  amountMinor: number;
  providerPaymentId: string | null;
  providerCaptureId: string | null;
  cardLast4: string | null;
}

type RefundOutcome = { ok: true; providerRefundId: string } | { ok: false; reason: string };

/**
 * Refunds through the same provider and the same payment the money came from,
 * passing the cancellation reason along. The idempotency key is derived from the
 * payment id, so a retry after a lost response can never refund the same payment twice.
 */
async function refundThroughProvider(payment: PaidPayment, orderId: number, reason: string): Promise<RefundOutcome> {
  const idempotencyKey = `refund-payment-${payment.id}`;
  try {
    switch (payment.method) {
      case 'card': {
        if (!payment.providerPaymentId) return { ok: false, reason: 'provider_payment_id_missing' };
        const result = await cardGateway.refund({
          providerPaymentId: payment.providerPaymentId,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          reason,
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
            amount: {
              currency_code: payment.currency,
              value: minorToDecimalString(payment.amountMinor, payment.currency),
            },
            // Shown to the buyer by PayPal; the API limits it to 255 characters.
            note_to_payer: `Order #${orderId}: ${reason}`.slice(0, 255),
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
 *   1. check the cancellation window under lock; paid -> refund_processing,
 *      write a pending refund row with the reason (blocks assembly, delivery,
 *      a second cancellation and anything else that expects `paid`);
 *   2. call the provider;
 *   3. success: refund succeeded, stock returned, order cancelled with the reason,
 *      customer notified; failure: refund failed, order back to paid (cancellation
 *      can be retried while assembly has not started).
 */
async function cancelPaidWithRefund(orderId: number, actor: AuthUser, reason: string): Promise<Order> {
  const prepared = await withTransaction(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    assertCancellable(locked, 'paid');
    authorizeRefund(actor);

    const { rows } = await client.query<PaidPayment & { orderCurrency: Currency }>(
      `SELECT p.id, p.method, p.currency,
              p.amount_minor        AS "amountMinor",
              p.provider_payment_id AS "providerPaymentId",
              p.provider_capture_id AS "providerCaptureId",
              p.card_last4          AS "cardLast4",
              o.currency            AS "orderCurrency"
         FROM payments p
         JOIN orders o ON o.id = p.order_id
        WHERE p.order_id = $1 AND p.status = 'succeeded'`,
      [orderId],
    );
    const row = rows[0];
    if (!row) {
      throw new AppError(500, 'payment_record_missing', `Paid order ${orderId} has no successful payment`);
    }
    if (row.currency !== row.orderCurrency) {
      throw new AppError(500, 'currency_inconsistent', `Payment currency differs from order ${orderId} currency`);
    }
    const { orderCurrency: _ignored, ...payment } = row;

    await client.query(
      `UPDATE orders SET status = 'refund_processing', updated_at = now() WHERE id = $1`,
      [orderId],
    );
    const { rows: refundRows } = await client.query<{ id: number }>(
      `INSERT INTO refunds (order_id, payment_id, currency, amount_minor, status, reason)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING id`,
      [orderId, payment.id, payment.currency, payment.amountMinor, reason],
    );
    return { ownerId: locked.userId, payment, refundId: refundRows[0].id };
  });

  const outcome = await refundThroughProvider(prepared.payment, orderId, reason);

  const order = await withTransaction(async (client) => {
    if (outcome.ok) {
      await client.query(
        `UPDATE refunds SET status = 'succeeded', provider_refund_id = $2, updated_at = now() WHERE id = $1`,
        [prepared.refundId, outcome.providerRefundId],
      );
      await returnStock(client, orderId);
      await markCancelled(client, orderId, actor, reason);
      await enqueueNotification(client, prepared.ownerId, {
        subject: `Заказ №${orderId} отменён, деньги возвращены`,
        body:
          `Заказ №${orderId} отменён ${cancelledBy(actor, prepared.ownerId)}.\n` +
          `Причина: ${reason}\n` +
          `Возврат ${formatMoney(prepared.payment.amountMinor, prepared.payment.currency)} оформлен ` +
          `${refundDestination(prepared.payment)}. Срок зачисления зависит от банка или платёжной системы.`,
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
      order: presentOrder(order, actor),
    });
  }
  kickNotificationDispatch();
  return order;
}
