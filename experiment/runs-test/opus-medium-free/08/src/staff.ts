import { Pool } from 'pg';
import { AuthUser } from './auth';
import { Currency } from './currency';
import { badRequest, conflict, forbidden, notFound } from './errors';
import { can, Role } from './permissions';

/* -------------------------------- payments -------------------------------- */

export interface RefundView {
  id: number;
  status: 'succeeded' | 'failed';
  amountKopecks: number;
  currency: Currency;
  providerRef: string | null;
  error: string | null;
  /** Cancellation reason given by whoever cancelled the order. */
  reason: string | null;
  createdAt: string;
}

export interface PaymentView {
  id: number;
  orderId: number;
  method: 'card' | 'paypal';
  status: string;
  amountKopecks: number;
  currency: Currency;
  cardLast4: string | null;
  transactionId: string | null;
  providerRef: string | null;
  error: string | null;
  createdAt: string;
  refunds: RefundView[];
}

async function loadPayments(pool: Pool, where: string, params: unknown[]): Promise<PaymentView[]> {
  const { rows } = await pool.query(`SELECT * FROM payments ${where} ORDER BY id DESC`, params);
  if (rows.length === 0) return [];
  const refunds = await pool.query('SELECT * FROM refunds WHERE payment_id = ANY($1::bigint[]) ORDER BY id', [
    rows.map((r) => Number(r.id)),
  ]);
  const byPayment = new Map<number, RefundView[]>();
  for (const r of refunds.rows) {
    const list = byPayment.get(Number(r.payment_id)) ?? [];
    list.push({
      id: Number(r.id),
      status: r.status,
      amountKopecks: Number(r.amount_kopecks),
      currency: r.currency,
      providerRef: r.provider_ref,
      error: r.error,
      reason: r.reason,
      createdAt: new Date(r.created_at).toISOString(),
    });
    byPayment.set(Number(r.payment_id), list);
  }
  // Card numbers are never stored; only the last 4 digits. Idempotency keys and
  // redirect URLs are internal and not exposed.
  return rows.map((r) => ({
    id: Number(r.id),
    orderId: Number(r.order_id),
    method: r.method,
    status: r.status,
    amountKopecks: Number(r.amount_kopecks),
    currency: r.currency,
    cardLast4: r.card_last4,
    transactionId: r.transaction_id,
    providerRef: r.provider_ref,
    error: r.error,
    createdAt: new Date(r.created_at).toISOString(),
    refunds: byPayment.get(Number(r.id)) ?? [],
  }));
}

/** All payments (staff with payments:read), optionally filtered by order or status. */
export async function listPayments(
  pool: Pool,
  user: AuthUser,
  filter: { orderId?: number; status?: string } = {},
): Promise<PaymentView[]> {
  if (!can(user, 'payments:read')) throw forbidden('Not allowed to view payments');
  const cond: string[] = [];
  const params: unknown[] = [];
  if (filter.orderId !== undefined) {
    params.push(filter.orderId);
    cond.push(`order_id = $${params.length}`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    cond.push(`status = $${params.length}`);
  }
  return loadPayments(pool, cond.length ? `WHERE ${cond.join(' AND ')}` : '', params);
}

/** Payments of one order: visible to its owner and to staff with payments:read. */
export async function getOrderPayments(pool: Pool, user: AuthUser, orderId: number): Promise<PaymentView[]> {
  const { rows } = await pool.query('SELECT user_id FROM orders WHERE id = $1', [orderId]);
  if (!rows[0]) throw notFound('Order not found');
  if (Number(rows[0].user_id) !== user.id && !can(user, 'payments:read')) {
    if (can(user, 'orders:read:any')) throw forbidden('Not allowed to view payments');
    throw notFound('Order not found');
  }
  return loadPayments(pool, 'WHERE order_id = $1', [orderId]);
}

/* ---------------------------------- users --------------------------------- */

export interface UserView {
  id: number;
  email: string;
  role: Role;
  createdAt: string;
}

export async function listUsers(pool: Pool): Promise<UserView[]> {
  const { rows } = await pool.query('SELECT id, email, role, created_at FROM users ORDER BY id');
  return rows.map((r) => ({ id: Number(r.id), email: r.email, role: r.role, createdAt: new Date(r.created_at).toISOString() }));
}

/** Changes a user's role. Admins cannot change their own role (so the shop never locks itself out). */
export async function setUserRole(pool: Pool, actor: AuthUser, userId: number, role: Role): Promise<UserView> {
  if (actor.id === userId) throw conflict('You cannot change your own role', 'self_role_change');
  const { rows } = await pool.query(
    'UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, created_at',
    [userId, role],
  );
  if (!rows[0]) throw notFound('User not found');
  const r = rows[0];
  return { id: Number(r.id), email: r.email, role: r.role, createdAt: new Date(r.created_at).toISOString() };
}

export async function getUserRole(pool: Pool, userId: number): Promise<Role | null> {
  const { rows } = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
  return rows[0]?.role ?? null;
}

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'declined', 'cancelled', 'refunded'];

export function parsePaymentStatus(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !PAYMENT_STATUSES.includes(v)) {
    throw badRequest(`status must be one of: ${PAYMENT_STATUSES.join(', ')}`);
  }
  return v;
}
