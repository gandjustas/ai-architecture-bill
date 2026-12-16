import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { forbidden, notFound } from '../errors';
import { canInRegion } from '../permissions';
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
  /** How much of this payment has been refunded so far (possibly in several parts). */
  refundedMinor: number;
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
  refunded_minor: number;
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
  refundedMinor: r.refunded_minor,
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
  /** Why the order was cancelled or the items refunded, as given by whoever did it. */
  reason: string | null;
  /** The item refund this part belongs to; null for a refund made by cancelling the order. */
  itemRefundId: number | null;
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
  reason: string | null;
  item_refund_id: number | null;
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
  reason: r.reason,
  itemRefundId: r.item_refund_id,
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

/**
 * Payments and refunds of one order: for its customer and for users with payments:read:region
 * (support, admin) when the order is delivered to their region. A manager of that region can
 * see the order but gets 403 here; staff of other regions get 404.
 */
export async function listOrderPayments(
  pool: Pool,
  user: AuthUser,
  orderId: number,
): Promise<{ payments: Payment[]; refunds: Refund[] }> {
  const { rows } = await pool.query<{ user_id: number; delivery_region: string | null }>(
    'SELECT user_id, delivery_region FROM orders WHERE id = $1',
    [orderId],
  );
  const owner = rows[0]?.user_id;
  const region = rows[0]?.delivery_region ?? null;
  const allowed = owner !== undefined && (owner === user.id || canInRegion(user, 'payments:read:region', region));
  if (!allowed) {
    if (owner !== undefined && canInRegion(user, 'orders:read:region', region)) {
      throw forbidden('Permission payments:read:region required');
    }
    throw notFound('Order not found');
  }
  return { payments: await listPayments(pool, orderId), refunds: await listRefunds(pool, orderId) };
}

export interface PaymentOverview extends Payment {
  customerEmail: string;
  orderStatus: string;
  deliveryRegion: string;
  refunds: Refund[];
}

/**
 * Payment attempts of the orders delivered to the user's region, newest first, with their
 * refunds (payments:read:region). A user without a region gets an empty list.
 */
export async function listAllPayments(
  pool: Pool,
  user: AuthUser,
  filter: { orderId?: number; status?: PaymentStatus; method?: PaymentMethod; limit: number; offset: number },
): Promise<PaymentOverview[]> {
  if (!canInRegion(user, 'payments:read:region', user.region)) return [];
  const { rows } = await pool.query<PaymentRow & { email: string; order_status: string; delivery_region: string }>(
    `SELECT p.*, u.email, o.status AS order_status, o.delivery_region
     FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
     WHERE o.delivery_region = $6
       AND ($1::bigint IS NULL OR p.order_id = $1)
       AND ($2::text IS NULL OR p.status = $2)
       AND ($3::text IS NULL OR p.method = $3)
     ORDER BY p.id DESC
     LIMIT $4 OFFSET $5`,
    [filter.orderId ?? null, filter.status ?? null, filter.method ?? null, filter.limit, filter.offset, user.region],
  );
  if (rows.length === 0) return [];
  const refunds = await pool.query<RefundRow>('SELECT * FROM refunds WHERE payment_id = ANY($1::bigint[]) ORDER BY id', [
    rows.map((r) => r.id),
  ]);
  return rows.map((r) => ({
    ...toPayment(r),
    customerEmail: r.email,
    orderStatus: r.order_status,
    deliveryRegion: r.delivery_region,
    refunds: refunds.rows.filter((x) => x.payment_id === r.id).map(toRefund),
  }));
}
