import type { Pool, PoolClient } from 'pg';
import type { Currency } from '../money';
import type { PaymentMethod } from '../payment/providers';

export type PaymentStatus = 'pending' | 'succeeded' | 'declined' | 'voided';

/** One payment attempt for an order, whatever method was used. */
export interface Payment {
  id: number;
  orderId: number;
  method: PaymentMethod;
  amountMinor: number;
  currency: Currency;
  status: PaymentStatus;
  /** Card payments only. */
  cardLast4: string | null;
  /** PayPal only: PayPal order id and the link where the buyer approves the payment. */
  providerOrderId: string | null;
  approveUrl: string | null;
  payerEmail: string | null;
  transactionId: string | null;
  declineReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentRow {
  id: number;
  order_id: number;
  method: PaymentMethod;
  amount_minor: number;
  currency: Currency;
  status: PaymentStatus;
  card_last4: string | null;
  provider_order_id: string | null;
  approve_url: string | null;
  payer_email: string | null;
  transaction_id: string | null;
  decline_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export const toPayment = (r: PaymentRow): Payment => ({
  id: r.id,
  orderId: r.order_id,
  method: r.method,
  amountMinor: r.amount_minor,
  currency: r.currency,
  status: r.status,
  cardLast4: r.card_last4,
  providerOrderId: r.provider_order_id,
  approveUrl: r.status === 'pending' ? r.approve_url : null,
  payerEmail: r.payer_email,
  transactionId: r.transaction_id,
  declineReason: r.decline_reason,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export async function listPayments(db: Pool | PoolClient, orderId: number): Promise<Payment[]> {
  const { rows } = await db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [orderId]);
  return rows.map(toPayment);
}

export interface Refund {
  id: number;
  orderId: number;
  paymentId: number;
  method: PaymentMethod;
  amountMinor: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  providerRefundId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface RefundRow {
  id: number;
  order_id: number;
  payment_id: number;
  method: PaymentMethod;
  amount_minor: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  provider_refund_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

export const toRefund = (r: RefundRow): Refund => ({
  id: r.id,
  orderId: r.order_id,
  paymentId: r.payment_id,
  method: r.method,
  amountMinor: r.amount_minor,
  currency: r.currency,
  status: r.status,
  providerRefundId: r.provider_refund_id,
  failureReason: r.failure_reason,
  createdAt: r.created_at.toISOString(),
});

export async function listRefunds(db: Pool | PoolClient, orderId: number): Promise<Refund[]> {
  const { rows } = await db.query<RefundRow>('SELECT * FROM refunds WHERE order_id = $1 ORDER BY id', [orderId]);
  return rows.map(toRefund);
}

/**
 * Marks the order's pending (PayPal) payments as voided so they can no longer be captured.
 * Returns the PayPal order ids so the caller can notify PayPal after committing.
 */
export async function voidPendingPayments(client: PoolClient, orderId: number): Promise<string[]> {
  const { rows } = await client.query<{ provider_order_id: string | null }>(
    `UPDATE payments SET status = 'voided', updated_at = now()
     WHERE order_id = $1 AND status = 'pending'
     RETURNING provider_order_id`,
    [orderId],
  );
  return rows.map((r) => r.provider_order_id).filter((id): id is string => id !== null);
}
