import { PoolClient } from 'pg';
import { Queryable } from '../db';
import { Currency, minorToDecimalString } from '../money';
import { paymentGateway as cardGateway } from '../payments/gateway';
import { PaypalApiError, paypalClient } from '../payments/paypal';
import { PaymentMethod } from './orders';

/*
 * Refund mechanics shared by cancellation (refunds whatever is left of every payment)
 * and item returns (refund part of the order, spread over its payments).
 *
 * A payment may be refunded in several parts. Invariant: succeeded + pending refunds of
 * a payment never exceed its amount; callers hold the order row lock while they plan
 * refunds, and one pending refund per payment at most (unique index) keeps them serial.
 *
 * Idempotency key: "refund-payment-<payment id>" for the first successful refund of a
 * payment, "refund-payment-<payment id>-<n>" for the n-th. A failed attempt does not
 * advance n, so retrying it sends the same key: if the provider did refund and only
 * the response was lost, the retry returns that refund instead of paying out twice.
 */

/** A successful payment, with what has already been refunded from it. */
export interface RefundablePayment {
  id: number;
  method: PaymentMethod;
  currency: Currency;
  amountMinor: number;
  providerPaymentId: string | null;
  providerCaptureId: string | null;
  cardLast4: string | null;
  /** Sum of succeeded refunds. */
  refundedMinor: number;
  /** amountMinor minus succeeded and pending refunds. */
  refundableMinor: number;
  succeededRefunds: number;
  refundPending: boolean;
}

/** Successful payments of the order, oldest first. Call under the order row lock. */
export async function loadRefundablePayments(db: Queryable, orderId: number): Promise<RefundablePayment[]> {
  const { rows } = await db.query<RefundablePayment>(
    `SELECT p.id, p.method, p.currency,
            p.amount_minor        AS "amountMinor",
            p.provider_payment_id AS "providerPaymentId",
            p.provider_capture_id AS "providerCaptureId",
            p.card_last4          AS "cardLast4",
            COALESCE(r.succeeded_minor, 0)::bigint AS "refundedMinor",
            (p.amount_minor - COALESCE(r.succeeded_minor, 0) - COALESCE(r.pending_minor, 0))::bigint
                                  AS "refundableMinor",
            COALESCE(r.succeeded_count, 0)::int AS "succeededRefunds",
            COALESCE(r.pending_count, 0) > 0    AS "refundPending"
       FROM payments p
       LEFT JOIN (
         SELECT payment_id,
                sum(amount_minor) FILTER (WHERE status = 'succeeded') AS succeeded_minor,
                sum(amount_minor) FILTER (WHERE status = 'pending')   AS pending_minor,
                count(*) FILTER (WHERE status = 'succeeded')          AS succeeded_count,
                count(*) FILTER (WHERE status = 'pending')            AS pending_count
           FROM refunds
          GROUP BY payment_id
       ) r ON r.payment_id = p.id
      WHERE p.order_id = $1 AND p.status = 'succeeded'
      ORDER BY p.id`,
    [orderId],
  );
  return rows;
}

export function refundIdempotencyKey(paymentId: number, succeededRefunds: number): string {
  const n = succeededRefunds + 1;
  return n === 1 ? `refund-payment-${paymentId}` : `refund-payment-${paymentId}-${n}`;
}

export interface PlannedRefund {
  refundId: number;
  payment: RefundablePayment;
  amountMinor: number;
  idempotencyKey: string;
}

/** Writes a pending refund row before the provider call. */
export async function insertPendingRefund(
  client: PoolClient,
  params: { orderId: number; payment: RefundablePayment; amountMinor: number; reason: string; returnId: number | null },
): Promise<PlannedRefund> {
  const { orderId, payment, amountMinor, reason, returnId } = params;
  const idempotencyKey = refundIdempotencyKey(payment.id, payment.succeededRefunds);
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO refunds (order_id, payment_id, return_id, currency, amount_minor, status, reason, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)
     RETURNING id`,
    [orderId, payment.id, returnId, payment.currency, amountMinor, reason, idempotencyKey],
  );
  return { refundId: rows[0].id, payment, amountMinor, idempotencyKey };
}

export type RefundOutcome = { ok: true; providerRefundId: string } | { ok: false; reason: string };

/**
 * Refunds `amountMinor` of one payment through the same provider the money came from,
 * passing the reason along.
 */
export async function refundThroughProvider(planned: PlannedRefund, orderId: number, reason: string): Promise<RefundOutcome> {
  const { payment, amountMinor, idempotencyKey } = planned;
  try {
    switch (payment.method) {
      case 'card': {
        if (!payment.providerPaymentId) return { ok: false, reason: 'provider_payment_id_missing' };
        const result = await cardGateway.refund({
          providerPaymentId: payment.providerPaymentId,
          amountMinor,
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
            amount: { currency_code: payment.currency, value: minorToDecimalString(amountMinor, payment.currency) },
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
    console.error(`Refund ${planned.refundId} of payment ${payment.id} failed for order ${orderId}:`, (err as Error).message);
    return { ok: false, reason: err instanceof PaypalApiError ? err.issue : 'provider_unavailable' };
  }
}

export interface RefundResult extends PlannedRefund {
  outcome: RefundOutcome;
}

/** Calls the providers one refund at a time (no DB transaction is open meanwhile). */
export async function executeRefunds(planned: PlannedRefund[], orderId: number, reason: string): Promise<RefundResult[]> {
  const results: RefundResult[] = [];
  for (const refund of planned) {
    results.push({ ...refund, outcome: await refundThroughProvider(refund, orderId, reason) });
  }
  return results;
}

export async function recordRefundOutcomes(client: PoolClient, results: RefundResult[]): Promise<void> {
  for (const { refundId, outcome } of results) {
    if (outcome.ok) {
      await client.query(
        `UPDATE refunds SET status = 'succeeded', provider_refund_id = $2, updated_at = now() WHERE id = $1`,
        [refundId, outcome.providerRefundId],
      );
    } else {
      await client.query(
        `UPDATE refunds SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1`,
        [refundId, outcome.reason],
      );
    }
  }
}

export function refundFailures(results: RefundResult[]): { paymentId: number; amountMinor: number; reason: string }[] {
  return results.flatMap((r) =>
    r.outcome.ok ? [] : [{ paymentId: r.payment.id, amountMinor: r.amountMinor, reason: r.outcome.reason }],
  );
}

export function refundDestination(payment: { method: PaymentMethod; cardLast4: string | null }): string {
  return payment.method === 'card' ? `на карту •••• ${payment.cardLast4}` : 'на ваш счёт PayPal';
}
