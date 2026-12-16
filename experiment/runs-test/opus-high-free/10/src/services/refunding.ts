import type { PoolClient } from 'pg';
import type { PaymentProviders } from '../payment/providers';
import { PaymentRow, Refund, RefundRow, toRefund } from './payment-records';

/**
 * Money going back to the customer, shared by cancellation and item refunds. Always runs
 * under the order lock. Every successful refund updates the running totals
 * (payments.refunded_minor, orders.refunded_minor) in the same transaction; database checks
 * refuse a refund above what a payment took or what the order was paid.
 */

export const METHOD_NAMES = { card: 'банковскую карту', paypal: 'PayPal' } as const;

/**
 * Refunds `amountMinor` of one successful payment through the provider that took it, in the
 * currency it was paid in (always the order currency), passing the reason on to the provider.
 * The idempotency key is derived from the provider's transaction id, how much of the payment
 * was already refunded and the amount: a retry after a crash or timeout (the transaction rolled
 * back, so the same state is seen again) reuses the key and cannot pay the customer twice,
 * while the next part of a payment refunded in several parts gets a key of its own.
 */
export async function refundFromPayment(
  client: PoolClient,
  providers: PaymentProviders,
  payment: PaymentRow,
  amountMinor: number,
  reason: string,
  itemRefundId: number | null,
): Promise<Refund> {
  if (!payment.transaction_id) {
    throw new Error(`Successful payment ${payment.id} has no transaction id`);
  }
  if (amountMinor <= 0 || amountMinor > payment.amount_minor - payment.refunded_minor) {
    throw new Error(`Refund of ${amountMinor} does not fit payment ${payment.id}`);
  }
  const outcome = await providers[payment.method].refund({
    transactionId: payment.transaction_id,
    amountMinor,
    currency: payment.currency,
    reason,
    idempotencyKey: `refund-${payment.method}-${payment.transaction_id}-${payment.refunded_minor}-${amountMinor}`,
  });
  const { rows: [row] } = await client.query<RefundRow>(
    `INSERT INTO refunds
       (order_id, payment_id, method, amount_minor, currency, status, provider_refund_id, failure_reason, reason, item_refund_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      payment.order_id,
      payment.id,
      payment.method,
      amountMinor,
      payment.currency,
      outcome.status,
      outcome.status === 'succeeded' ? outcome.refundId : null,
      outcome.status === 'failed' ? outcome.reason : null,
      reason,
      itemRefundId,
    ],
  );
  if (outcome.status === 'succeeded') {
    await client.query('UPDATE payments SET refunded_minor = refunded_minor + $2, updated_at = now() WHERE id = $1', [
      payment.id,
      amountMinor,
    ]);
    await client.query('UPDATE orders SET refunded_minor = refunded_minor + $2 WHERE id = $1', [payment.order_id, amountMinor]);
    payment.refunded_minor += amountMinor;
  }
  return toRefund(row);
}

/** Successful payments of the order with money left to refund, oldest first. */
export async function refundablePayments(client: PoolClient, orderId: number): Promise<PaymentRow[]> {
  const { rows } = await client.query<PaymentRow>(
    `SELECT * FROM payments
     WHERE order_id = $1 AND status = 'succeeded' AND refunded_minor < amount_minor
     ORDER BY id
     FOR UPDATE`,
    [orderId],
  );
  return rows;
}

/**
 * Refunds `amountMinor` of an order spread over its payments: oldest payment first, each one
 * up to what is left of it. If a provider refuses, the part is taken from the next payment
 * that still has money left, so as much as possible goes back. Returns every attempt and how
 * much actually went back (which may be less than asked if refunds failed).
 */
export async function distributeRefund(
  client: PoolClient,
  providers: PaymentProviders,
  orderId: number,
  amountMinor: number,
  reason: string,
  itemRefundId: number | null,
): Promise<{ attempts: Refund[]; refundedMinor: number }> {
  const attempts: Refund[] = [];
  let left = amountMinor;
  for (const payment of await refundablePayments(client, orderId)) {
    if (left === 0) break;
    const part = Math.min(left, payment.amount_minor - payment.refunded_minor);
    const refund = await refundFromPayment(client, providers, payment, part, reason, itemRefundId);
    attempts.push(refund);
    if (refund.status === 'succeeded') left -= part;
  }
  return { attempts, refundedMinor: amountMinor - left };
}

/** Puts units back on the shelf, locking product rows in id order (as checkout does). */
export async function returnToStock(client: PoolClient, lines: ReadonlyArray<{ productId: number; quantity: number }>): Promise<void> {
  const sorted = lines.filter((l) => l.quantity > 0).sort((a, b) => a.productId - b.productId);
  if (sorted.length === 0) return;
  await client.query('SELECT id FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [
    sorted.map((l) => l.productId),
  ]);
  await client.query(
    `UPDATE products p SET stock = p.stock + l.quantity, updated_at = now()
     FROM UNNEST($1::bigint[], $2::int[]) AS l(product_id, quantity)
     WHERE p.id = l.product_id`,
    [sorted.map((l) => l.productId), sorted.map((l) => l.quantity)],
  );
}
