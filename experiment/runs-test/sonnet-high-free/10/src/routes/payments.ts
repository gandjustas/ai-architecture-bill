import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate, requireRole } from '../auth.js';
import type { Role, TokenService } from '../auth.js';
import type { Currency } from '../currency.js';
import { badRequest, notFound } from '../errors.js';
import { parseId } from '../validation.js';
import { parsePaging } from './products.js';

/**
 * Roles that read the payments of orders delivered to their region (plus their own payments).
 * Managers are deliberately not among them.
 */
const REGIONAL_PAYMENT_READERS: readonly Role[] = ['admin', 'support'];

interface PaymentRow {
  id: number;
  order_id: number;
  amount_kopecks: number;
  currency: Currency;
  method: 'card' | 'paypal';
  card_last4: string | null;
  payer_email: string | null;
  status: 'succeeded' | 'declined';
  failure_reason: string | null;
  created_at: Date;
  user_id: number;
  order_status: string;
  shipping_region: string | null;
}
interface RefundRow {
  id: number;
  payment_id: number;
  amount_kopecks: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  reason: string | null;
  failure_reason: string | null;
  created_at: Date;
}

async function load(pool: Pool, where: string, vals: unknown[], tail = '') {
  const { rows } = await pool.query<PaymentRow>(
    `SELECT p.*, o.user_id, o.status AS order_status, o.shipping_region
       FROM payments p JOIN orders o ON o.id = p.order_id
      ${where ? 'WHERE ' + where : ''} ORDER BY p.id DESC ${tail}`,
    vals,
  );
  if (rows.length === 0) return [];
  const { rows: refunds } = await pool.query<RefundRow>(
    'SELECT * FROM refunds WHERE payment_id = ANY($1) ORDER BY id',
    [rows.map((r) => r.id)],
  );
  return rows.map((p) => ({
    id: p.id,
    orderId: p.order_id,
    orderStatus: p.order_status,
    userId: p.user_id,
    shippingRegion: p.shipping_region,
    amountKopecks: p.amount_kopecks,
    currency: p.currency,
    method: p.method,
    cardLast4: p.card_last4,
    payerEmail: p.payer_email,
    status: p.status,
    failureReason: p.failure_reason,
    createdAt: p.created_at,
    refunds: refunds
      .filter((f) => f.payment_id === p.id)
      .map((f) => ({
        id: f.id,
        amountKopecks: f.amount_kopecks,
        currency: f.currency,
        status: f.status,
        reason: f.reason,
        failureReason: f.failure_reason,
        createdAt: f.created_at,
      })),
  }));
}

/**
 * Read-only view of payments (there is no way to create or refund anything here).
 * Customers see their own payments, support and admin see all, managers have no access.
 */
export function paymentsRouter(pool: Pool, tokens: TokenService): Router {
  const r = Router();
  r.use(authenticate(tokens, pool));
  r.use(requireRole('customer', 'support', 'admin'));

  r.get('/', async (req, res) => {
    const { limit, offset } = parsePaging(req.query);
    const where: string[] = [];
    const vals: unknown[] = [];
    const add = (cond: string, v: unknown) => {
      vals.push(v);
      where.push(cond.replace('?', `$${vals.length}`));
    };
    if (REGIONAL_PAYMENT_READERS.includes(req.user!.role)) {
      vals.push(req.user!.id, req.user!.region);
      where.push(`(o.user_id = $${vals.length - 1} OR o.shipping_region = $${vals.length})`);
      if (req.query.userId !== undefined) add('o.user_id = ?', parseId(req.query.userId, 'userId'));
    } else {
      add('o.user_id = ?', req.user!.id);
    }
    if (req.query.orderId !== undefined) add('p.order_id = ?', parseId(req.query.orderId, 'orderId'));
    if (req.query.status !== undefined) {
      if (req.query.status !== 'succeeded' && req.query.status !== 'declined') {
        throw badRequest('Invalid status filter');
      }
      add('p.status = ?', req.query.status);
    }
    if (req.query.method !== undefined) {
      if (req.query.method !== 'card' && req.query.method !== 'paypal') {
        throw badRequest('Invalid method filter');
      }
      add('p.method = ?', req.query.method);
    }
    vals.push(limit, offset);
    const payments = await load(
      pool,
      where.join(' AND '),
      vals,
      `LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
    );
    res.json({ payments });
  });

  r.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const [payment] = await load(pool, 'p.id = $1', [id]);
    const u = req.user!;
    const visible =
      !!payment &&
      (payment.userId === u.id ||
        (REGIONAL_PAYMENT_READERS.includes(u.role) && u.region !== null && payment.shippingRegion === u.region));
    if (!payment || !visible) {
      throw notFound('Payment not found');
    }
    res.json({ payment });
  });

  return r;
}
