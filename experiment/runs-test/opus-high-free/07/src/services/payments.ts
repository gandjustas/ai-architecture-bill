import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, conflict, forbidden, notFound } from '../errors';
import { can } from '../permissions';
import { assertMinimumPayment } from './payment-policy';
import type { CardDetails } from '../payment/gateway';
import type { PaymentProviders } from '../payment/providers';
import { LockedOrder, Order, assertPayable, loadOrder, lockOrder } from './orders';
import { Payment, PaymentRow, toPayment, voidPendingPayments } from './payment-records';

/**
 * Paying for an order. The buyer chooses the method:
 *  - card: one step, the gateway answers immediately;
 *  - paypal: two steps, a PayPal checkout is created and the buyer approves it on PayPal,
 *    then the shop captures it.
 * Every step runs with the order row locked, so an order can be paid only once and
 * never paid and cancelled at the same time.
 */

export class PaymentDeclinedError extends HttpError {
  constructor(public readonly payment: Payment) {
    super(402, 'payment_declined', 'Payment was declined', { reason: payment.declineReason, paymentId: payment.id });
  }
}

export interface PaymentResult {
  order: Order;
  payment: Payment;
}

async function lockPayableOrder(client: PoolClient, user: AuthUser, orderId: number): Promise<LockedOrder> {
  const order = await lockOrder(client, orderId);
  if (!order) throw notFound('Order not found');
  if (order.user_id !== user.id) {
    // Staff who can see the order learn why they cannot pay; others must not learn it exists.
    if (can(user, 'orders:read:any') || can(user, 'payments:read:any')) {
      throw forbidden('Only the customer who placed the order can pay for it');
    }
    throw notFound('Order not found');
  }
  assertPayable(order.status);
  // Checked on every payment step (card charge, PayPal checkout, PayPal capture).
  assertMinimumPayment(order.total_minor, order.currency);
  return order;
}

async function markOrderPaid(client: PoolClient, orderId: number): Promise<void> {
  await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
}

export async function payWithCard(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
  card: CardDetails,
): Promise<PaymentResult> {
  const { payment, abandoned } = await withTransaction(pool, async (client) => {
    const order = await lockPayableOrder(client, user, orderId);
    const outcome = await providers.card.charge(orderId, order.total_minor, order.currency, card);
    const { rows: [row] } = await client.query<PaymentRow>(
      `INSERT INTO payments (order_id, method, amount_minor, currency, status, card_last4, transaction_id, decline_reason)
       VALUES ($1, 'card', $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        orderId,
        order.total_minor,
        order.currency,
        outcome.status,
        card.number.slice(-4),
        outcome.status === 'succeeded' ? outcome.transactionId : null,
        outcome.status === 'declined' ? outcome.reason : null,
      ],
    );
    let abandoned: string[] = [];
    if (outcome.status === 'succeeded') {
      await markOrderPaid(client, orderId);
      // Paid by card: an unfinished PayPal checkout must not be captured any more.
      abandoned = await voidPendingPayments(client, orderId);
    }
    return { payment: toPayment(row), abandoned };
  });
  await Promise.all(abandoned.map((id) => providers.paypal.abandon(id)));

  if (payment.status === 'declined') {
    throw new PaymentDeclinedError(payment);
  }
  return { order: await loadOrder(pool, orderId), payment };
}

/**
 * Starts (or resumes) a PayPal checkout. If the order already has a PayPal checkout
 * waiting for approval, that one is returned instead of creating another.
 */
export async function startPayPalCheckout(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
  urls: { returnUrl?: string; cancelUrl?: string },
): Promise<PaymentResult & { created: boolean }> {
  const { payment, created } = await withTransaction(pool, async (client) => {
    const order = await lockPayableOrder(client, user, orderId);
    const existing = await client.query<PaymentRow>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
    if (existing.rows[0]) {
      return { payment: toPayment(existing.rows[0]), created: false };
    }
    const checkout = await providers.paypal.createCheckout(orderId, order.total_minor, order.currency, urls);
    const { rows: [row] } = await client.query<PaymentRow>(
      `INSERT INTO payments (order_id, method, amount_minor, currency, status, provider_order_id, approve_url)
       VALUES ($1, 'paypal', $2, $3, 'pending', $4, $5) RETURNING *`,
      [orderId, order.total_minor, order.currency, checkout.providerOrderId, checkout.approveUrl],
    );
    return { payment: toPayment(row), created: true };
  });
  return { order: await loadOrder(pool, orderId), payment, created };
}

/** Captures the order's PayPal checkout after the buyer has approved it on PayPal. */
export async function capturePayPal(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
): Promise<PaymentResult> {
  const payment = await withTransaction(pool, async (client) => {
    await lockPayableOrder(client, user, orderId);
    const { rows: [pending] } = await client.query<PaymentRow>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'pending' AND method = 'paypal'`,
      [orderId],
    );
    if (!pending) {
      throw conflict('no_pending_paypal_payment', 'There is no PayPal checkout to capture for this order');
    }

    // The request key makes a retried capture idempotent on PayPal's side. A provider
    // failure rolls back and leaves the payment pending, so the capture can be retried.
    const outcome = await providers.paypal.capture(
      pending.provider_order_id!,
      pending.amount_minor,
      pending.currency,
      `capture-${pending.provider_order_id}`,
    );

    if (outcome.status === 'not_approved') {
      throw conflict('payment_not_approved', 'The buyer has not approved the payment on PayPal yet', {
        approveUrl: pending.approve_url,
      });
    }
    const { rows: [row] } = await client.query<PaymentRow>(
      `UPDATE payments SET status = $2, transaction_id = $3, payer_email = $4, decline_reason = $5, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        pending.id,
        outcome.status,
        outcome.status === 'succeeded' ? outcome.transactionId : null,
        outcome.status === 'succeeded' ? (outcome.payerEmail ?? null) : null,
        outcome.status === 'declined' ? outcome.reason : null,
      ],
    );
    if (outcome.status === 'succeeded') {
      await markOrderPaid(client, orderId);
    }
    return toPayment(row);
  });

  if (payment.status === 'declined') {
    throw new PaymentDeclinedError(payment);
  }
  return { order: await loadOrder(pool, orderId), payment };
}
