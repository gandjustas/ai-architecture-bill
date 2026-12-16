import type { Tx } from './db.js';
import { refundPayment } from './payment-methods.js';
import type { Currency } from './currency.js';
import type { PaymentProviders } from './payment-methods.js';

/** Net amount (after the order discount) of `gross` kopecks worth of goods at the order's discount percent. */
export function netOfDiscount(gross: number, discountPercent: number): number {
  return gross - Math.floor((gross * discountPercent) / 100);
}

/**
 * Money to return for goods worth `newGross` (list prices) when goods worth `previousGross` were
 * already returned. The discount is applied to the cumulative value and rounded the same way as at
 * checkout, so the refunds of all items add up to exactly what the customer paid, never more.
 */
export function returnAmount(previousGross: number, newGross: number, discountPercent: number): number {
  return netOfDiscount(previousGross + newGross, discountPercent) - netOfDiscount(previousGross, discountPercent);
}

export interface RefundFailure {
  reason: string;
  /** The provider could not be reached (as opposed to declining the refund). */
  unavailable: boolean;
}

/**
 * Returns `amount` (null = everything that is still refundable) to the customer, spread over the
 * successful payments of the order in the order they were made, each through its own provider.
 * Every attempt that reached a provider is recorded in `refunds`. Stops at the first failure;
 * refunds that already went through stay (they cannot be undone) and are reported in `refunded`.
 */
export async function refundFromPayments(
  tx: Tx,
  providers: PaymentProviders,
  orderId: number,
  amount: number | null,
  reason: string,
  returnId: number | null,
): Promise<{ refunded: number; failure: RefundFailure | null; paymentsUsed: number }> {
  const { rows: payments } = await tx.query<{
    id: number;
    method: 'card' | 'paypal';
    gateway_ref: string;
    currency: Currency;
    capacity: number;
  }>(
    `SELECT * FROM (
       SELECT p.id, p.method, p.gateway_ref, p.currency,
              p.amount_kopecks - COALESCE((SELECT SUM(f.amount_kopecks) FROM refunds f
                                            WHERE f.payment_id = p.id AND f.status = 'succeeded'), 0)::bigint AS capacity
         FROM payments p
        WHERE p.order_id = $1 AND p.status = 'succeeded') c
      WHERE capacity > 0 ORDER BY id`,
    [orderId],
  );

  let left = amount ?? Number.POSITIVE_INFINITY;
  let refunded = 0;
  let paymentsUsed = 0;
  for (const payment of payments) {
    if (left <= 0) break;
    const part = Math.min(payment.capacity, left);
    let result;
    try {
      result = await refundPayment(
        providers,
        { method: payment.method, gatewayRef: payment.gateway_ref, amountKopecks: part, currency: payment.currency },
        orderId,
        reason,
      );
    } catch (err) {
      console.error('refund provider failure', err);
      return { refunded, paymentsUsed, failure: { reason: 'provider_unavailable', unavailable: true } };
    }
    await tx.query(
      `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, reason, gateway_ref, failure_reason, return_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        orderId,
        payment.id,
        payment.method,
        part,
        payment.currency,
        result.approved ? 'succeeded' : 'failed',
        reason,
        result.approved ? result.reference : null,
        result.approved ? null : result.reason,
        returnId,
      ],
    );
    if (!result.approved) return { refunded, paymentsUsed, failure: { reason: result.reason, unavailable: false } };
    refunded += part;
    left -= part;
    paymentsUsed++;
  }
  return { refunded, paymentsUsed, failure: null };
}
