import { Router } from 'express';
import { authenticated, requireRole } from './auth.js';
import { db } from './db.js';
import { HttpError, pagination } from './http.js';

export const paymentHistory = Router();
paymentHistory.use(authenticated, requireRole('support', 'admin'));

// Источником служат успешные списания, включая впоследствии возвращённые.
const payments = `SELECT payment_id, id AS order_id, payment_method,
  to_json(total_kopecks) AS total_kopecks, currency,
  CASE WHEN refund_id IS NULL THEN 'paid' ELSE 'refunded' END AS status,
  refund_id, refunded_at, cancellation_reason AS refund_reason
  FROM orders WHERE payment_id IS NOT NULL`;

paymentHistory.get('/', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const result = await db.query(
    `${payments} ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`, [limit, offset]
  );
  res.json(result.rows);
});

paymentHistory.get('/:paymentId', async (req, res) => {
  const { rows: [payment] } = await db.query(
    `${payments} AND payment_id = $1`, [req.params.paymentId]
  );
  if (!payment) throw new HttpError(404, 'Платёж не найден');
  res.json(payment);
});
