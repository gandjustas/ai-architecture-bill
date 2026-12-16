import { Router } from 'express';
import { authenticated, requireRole } from './auth.js';
import { db } from './db.js';
import { HttpError, pagination } from './http.js';

export const paymentHistory = Router();
paymentHistory.use(authenticated, requireRole('support', 'admin'));

// Источником служат успешные списания, включая впоследствии возвращённые.
const payments = `SELECT p.payment_id, p.order_id, p.payment_method, p.paid_at,
  to_json(p.amount_kopecks) AS amount_kopecks, to_json(o.total_kopecks) AS total_kopecks, o.currency,
  CASE WHEN p.refunded_kopecks = 0 THEN 'paid'
       WHEN p.refunded_kopecks = p.amount_kopecks THEN 'refunded'
       ELSE 'partially_refunded' END AS status,
  to_json(p.refunded_kopecks) AS refunded_kopecks, p.refunds,
  p.refund_id, p.refunded_at, p.refund_reason
  FROM payment_balances p JOIN orders o ON o.id = p.order_id
  WHERE o.delivery_region = $1`;

paymentHistory.get('/', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const result = await db.query(
    `${payments} ORDER BY p.paid_at DESC NULLS LAST, p.payment_id DESC LIMIT $2 OFFSET $3`,
    [res.locals.user.region, limit, offset]
  );
  res.json(result.rows);
});

paymentHistory.get('/:paymentId', async (req, res) => {
  const { rows: [payment] } = await db.query(
    `${payments} AND p.payment_id = $2`, [res.locals.user.region, req.params.paymentId]
  );
  if (!payment) throw new HttpError(404, 'Платёж не найден');
  res.json(payment);
});
