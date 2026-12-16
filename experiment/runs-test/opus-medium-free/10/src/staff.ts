import { Pool } from 'pg';
import { AuthUser } from './auth';
import { Currency } from './currency';
import { badRequest, conflict, forbidden, notFound } from './errors';
import { can, canInRegion, Role } from './permissions';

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

/**
 * Payments for staff with payments:read — only of orders shipped to the staff
 * member's region (none without a region). Optionally filtered by order or status.
 */
export async function listPayments(
  pool: Pool,
  user: AuthUser,
  filter: { orderId?: number; status?: string } = {},
): Promise<PaymentView[]> {
  if (!can(user, 'payments:read')) throw forbidden('Not allowed to view payments');
  if (!user.region) return [];
  const params: unknown[] = [user.region];
  const cond: string[] = ['order_id IN (SELECT id FROM orders WHERE shipping_region = $1)'];
  if (filter.orderId !== undefined) {
    params.push(filter.orderId);
    cond.push(`order_id = $${params.length}`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    cond.push(`status = $${params.length}`);
  }
  return loadPayments(pool, `WHERE ${cond.join(' AND ')}`, params);
}

/** Payments of one order: visible to its owner and to staff with payments:read in the order's region. */
export async function getOrderPayments(pool: Pool, user: AuthUser, orderId: number): Promise<PaymentView[]> {
  const { rows } = await pool.query('SELECT user_id, shipping_region FROM orders WHERE id = $1', [orderId]);
  if (!rows[0]) throw notFound('Order not found');
  const region = rows[0].shipping_region as string | null;
  if (Number(rows[0].user_id) !== user.id && !canInRegion(user, 'payments:read', region)) {
    if (canInRegion(user, 'orders:read:any', region)) throw forbidden('Not allowed to view payments');
    throw notFound('Order not found');
  }
  return loadPayments(pool, 'WHERE order_id = $1', [orderId]);
}

/* ---------------------------------- users --------------------------------- */

export interface UserView {
  id: number;
  email: string;
  role: Role;
  region: string | null;
  createdAt: string;
}

const toUserView = (r: Record<string, unknown>): UserView => ({
  id: Number(r.id),
  email: String(r.email),
  role: r.role as Role,
  region: (r.region as string | null) ?? null,
  createdAt: new Date(r.created_at as string).toISOString(),
});

export async function listUsers(pool: Pool): Promise<UserView[]> {
  const { rows } = await pool.query('SELECT id, email, role, region, created_at FROM users ORDER BY id');
  return rows.map(toUserView);
}

/** Changes a user's role. Admins cannot change their own role (so the shop never locks itself out). */
export async function setUserRole(pool: Pool, actor: AuthUser, userId: number, role: Role): Promise<UserView> {
  if (actor.id === userId) throw conflict('You cannot change your own role', 'self_role_change');
  const { rows } = await pool.query(
    'UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, region, created_at',
    [userId, role],
  );
  if (!rows[0]) throw notFound('User not found');
  return toUserView(rows[0]);
}

/**
 * Sets a user's region (null clears it). Admins cannot change their own region:
 * otherwise an admin could move into another region to see its orders.
 */
export async function setUserRegion(pool: Pool, actor: AuthUser, userId: number, region: string | null): Promise<UserView> {
  if (actor.id === userId) throw conflict('You cannot change your own region', 'self_region_change');
  const { rows } = await pool.query(
    'UPDATE users SET region = $2 WHERE id = $1 RETURNING id, email, role, region, created_at',
    [userId, region],
  );
  if (!rows[0]) throw notFound('User not found');
  return toUserView(rows[0]);
}

/** Current role and region of a user (re-read on every request), or null if the user is gone. */
export async function getUserAccess(pool: Pool, userId: number): Promise<{ role: Role; region: string | null } | null> {
  const { rows } = await pool.query('SELECT role, region FROM users WHERE id = $1', [userId]);
  return rows[0] ? { role: rows[0].role, region: rows[0].region ?? null } : null;
}

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'declined', 'cancelled', 'refunded'];

export function parsePaymentStatus(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !PAYMENT_STATUSES.includes(v)) {
    throw badRequest(`status must be one of: ${PAYMENT_STATUSES.join(', ')}`);
  }
  return v;
}
