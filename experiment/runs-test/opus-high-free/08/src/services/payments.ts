import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, conflict, forbidden, notFound } from '../errors';
import { can } from '../permissions';
import { assertMinimumPayment } from './payment-policy';
import type { CardDetails } from '../payment/gateway';
import type { PaymentProviders } from '../payment/providers';
import { LockedOrder, Order, assertPayable, loadOrder, lockOrder } from './orders';
import { Payment, PaymentRow, toPayment } from './payment-records';

/**
 * Paying for an order, possibly in parts. The buyer chooses the method and the amount of
 * every payment (by default, whatever is still to be paid):
 *  - card: one step, the gateway answers immediately;
 *  - paypal: two steps, a PayPal checkout is created and the buyer approves it on PayPal,
 *    then the shop captures it.
 * The order becomes paid once the successful payments add up to its total. A payment that
 * would take the sum above the total is refused (no overpayment); the database enforces it too.
 * Every step runs with the order row locked, so payments of one order never race each other
 * or a cancellation.
 */

export class PaymentDeclinedError extends HttpError {
  constructor(public readonly payment: Payment) {
    super(402, 'payment_declined', 'Payment was declined', { reason: payment.declineReason, paymentId: payment.id });
  }
}

export class OverpaymentError extends HttpError {
  constructor(amountMinor: number, order: Pick<LockedOrder, 'total_minor' | 'paid_minor' | 'currency'>) {
    super(409, 'overpayment', 'The payment would exceed the amount still to be paid for the order', {
      amountMinor,
      totalMinor: order.total_minor,
      paidMinor: order.paid_minor,
      remainingMinor: order.total_minor - order.paid_minor,
      currency: order.currency,
    });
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
  assertPayable(order);
  // The minimum applies to the order total, checked on every payment step.
  assertMinimumPayment(order.total_minor, order.currency);
  return order;
}

/** The amount of the next payment: as asked, or everything still to be paid. */
function paymentAmount(order: LockedOrder, requested: number | undefined): number {
  const remaining = order.total_minor - order.paid_minor;
  const amount = requested ?? remaining;
  if (amount > remaining) throw new OverpaymentError(amount, order);
  return amount;
}

/**
 * Books a successful payment on the order. When the payments cover the total the order
 * becomes paid. A PayPal checkout that no longer fits into the remaining amount is voided
 * (all of them once the order is paid); the caller tells PayPal after commit.
 */
async function applySuccessfulPayment(client: PoolClient, orderId: number, amountMinor: number): Promise<string[]> {
  await client.query(
    `UPDATE orders SET paid_minor = paid_minor + $2,
       status = CASE WHEN paid_minor + $2 >= total_minor THEN 'paid' ELSE status END,
       paid_at = CASE WHEN paid_minor + $2 >= total_minor THEN now() ELSE paid_at END
     WHERE id = $1`,
    [orderId, amountMinor],
  );
  const { rows } = await client.query<{ provider_order_id: string | null }>(
    `UPDATE payments p SET status = 'voided', updated_at = now()
     FROM orders o
     WHERE o.id = p.order_id AND p.order_id = $1 AND p.status = 'pending'
       AND p.amount_minor > o.total_minor - o.paid_minor
     RETURNING p.provider_order_id`,
    [orderId],
  );
  return rows.map((r) => r.provider_order_id).filter((id): id is string => id !== null);
}

export async function payWithCard(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
  card: CardDetails,
  amountMinor?: number,
): Promise<PaymentResult> {
  const { payment, abandoned } = await withTransaction(pool, async (client) => {
    const order = await lockPayableOrder(client, user, orderId);
    const amount = paymentAmount(order, amountMinor);
    const outcome = await providers.card.charge(orderId, amount, order.currency, card);
    const { rows: [row] } = await client.query<PaymentRow>(
      `INSERT INTO payments (order_id, method, amount_minor, currency, status, card_last4, transaction_id, decline_reason)
       VALUES ($1, 'card', $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        orderId,
        amount,
        order.currency,
        outcome.status,
        card.number.slice(-4),
        outcome.status === 'succeeded' ? outcome.transactionId : null,
        outcome.status === 'declined' ? outcome.reason : null,
      ],
    );
    const abandoned = outcome.status === 'succeeded' ? await applySuccessfulPayment(client, orderId, amount) : [];
    return { payment: toPayment(row), abandoned };
  });
  await Promise.all(abandoned.map((id) => providers.paypal.abandon(id)));

  if (payment.status === 'declined') {
    throw new PaymentDeclinedError(payment);
  }
  return { order: await loadOrder(pool, orderId), payment };
}

/**
 * Starts (or resumes) a PayPal checkout for a part of the order or the rest of it. An order
 * has at most one checkout waiting for approval: asking again for the same amount (or
 * without an amount) returns it; asking for a different amount replaces it.
 */
export async function startPayPalCheckout(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
  urls: { returnUrl?: string; cancelUrl?: string },
  amountMinor?: number,
): Promise<PaymentResult & { created: boolean }> {
  const { payment, created, abandoned } = await withTransaction(pool, async (client) => {
    const order = await lockPayableOrder(client, user, orderId);
    const { rows: [existing] } = await client.query<PaymentRow>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
    if (existing && (amountMinor === undefined || amountMinor === existing.amount_minor)) {
      return { payment: toPayment(existing), created: false, abandoned: [] as string[] };
    }
    const amount = paymentAmount(order, amountMinor);
    const abandoned: string[] = [];
    if (existing) {
      await client.query(`UPDATE payments SET status = 'voided', updated_at = now() WHERE id = $1`, [existing.id]);
      if (existing.provider_order_id) abandoned.push(existing.provider_order_id);
    }
    const checkout = await providers.paypal.createCheckout(orderId, amount, order.currency, urls);
    const { rows: [row] } = await client.query<PaymentRow>(
      `INSERT INTO payments (order_id, method, amount_minor, currency, status, provider_order_id, approve_url)
       VALUES ($1, 'paypal', $2, $3, 'pending', $4, $5) RETURNING *`,
      [orderId, amount, order.currency, checkout.providerOrderId, checkout.approveUrl],
    );
    return { payment: toPayment(row), created: true, abandoned };
  });
  await Promise.all(abandoned.map((id) => providers.paypal.abandon(id)));
  return { order: await loadOrder(pool, orderId), payment, created };
}

/** Captures the order's PayPal checkout after the buyer has approved it on PayPal. */
export async function capturePayPal(
  pool: Pool,
  providers: PaymentProviders,
  user: AuthUser,
  orderId: number,
): Promise<PaymentResult> {
  const result = await withTransaction(pool, async (client) => {
    const order = await lockPayableOrder(client, user, orderId);
    const { rows: [pending] } = await client.query<PaymentRow>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'pending' AND method = 'paypal'`,
      [orderId],
    );
    if (!pending) {
      throw conflict('no_pending_paypal_payment', 'There is no PayPal checkout to capture for this order');
    }
    if (order.paid_minor + pending.amount_minor > order.total_minor) {
      // Normally voided as soon as another payment shrinks the remainder; never capture it.
      await client.query(`UPDATE payments SET status = 'voided', updated_at = now() WHERE id = $1`, [pending.id]);
      return { kind: 'overpayment' as const, amount: pending.amount_minor, order, providerOrderId: pending.provider_order_id! };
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
      await applySuccessfulPayment(client, orderId, pending.amount_minor);
    }
    return { kind: 'done' as const, payment: toPayment(row) };
  });

  if (result.kind === 'overpayment') {
    await providers.paypal.abandon(result.providerOrderId);
    throw new OverpaymentError(result.amount, result.order);
  }
  if (result.payment.status === 'declined') {
    throw new PaymentDeclinedError(result.payment);
  }
  return { order: await loadOrder(pool, orderId), payment: result.payment };
}
