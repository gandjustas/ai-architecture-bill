import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, notFound } from '../errors';
import { requireAuth, requirePermission } from '../auth';
import { currencySchema } from '../currency';

/**
 * Просмотр платежей и возвратов для поддержки и администратора (payments:read).
 * Только чтение: возврат делается отменой заказа и требует refunds:create, которого у поддержки нет.
 * Полный номер карты не хранится; отдаются только последние 4 цифры.
 */
const router = Router();
router.use(requireAuth, requirePermission('payments:read'));

const listQuery = z.object({
  orderId: z.coerce.number().int().positive().optional(),
  userId: z.coerce.number().int().positive().optional(),
  status: z.enum(['pending', 'succeeded', 'declined', 'voided']).optional(),
  method: z.enum(['card', 'paypal']).optional(),
  currency: currencySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const SELECT_PAYMENT = `
  SELECT p.id, p.order_id AS "orderId", o.user_id AS "userId", o.status AS "orderStatus",
         p.method, p.amount_kopecks AS "amountKopecks", p.currency, p.status,
         p.card_last4 AS "cardLast4", p.provider_order_id AS "paypalOrderId", p.payer_email AS "payerEmail",
         p.gateway_transaction_id AS "transactionId", p.decline_reason AS "declineReason",
         p.created_at AS "createdAt", p.updated_at AS "updatedAt"
  FROM payments p JOIN orders o ON o.id = p.order_id`;

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const filters: Array<[string, unknown]> = [
      ['p.order_id', q.orderId],
      ['o.user_id', q.userId],
      ['p.status', q.status],
      ['p.method', q.method],
      ['p.currency', q.currency],
    ];
    const where: string[] = [];
    const values: unknown[] = [];
    for (const [column, value] of filters) {
      if (value === undefined) continue;
      values.push(value);
      where.push(`${column} = $${values.length}`);
    }
    values.push(q.limit, q.offset);
    const result = await pool.query(
      `${SELECT_PAYMENT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY p.id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    res.json({ items: result.rows });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const result = await pool.query(`${SELECT_PAYMENT} WHERE p.id = $1`, [id]);
    if (!result.rows[0]) throw notFound('Payment not found');
    const refunds = await pool.query(
      `SELECT id, method, amount_kopecks AS "amountKopecks", currency, status, reason,
              provider_refund_id AS "refundId", failure_reason AS "failureReason", created_at AS "createdAt"
       FROM refunds WHERE payment_id = $1 ORDER BY id`,
      [id],
    );
    res.json({ ...result.rows[0], refunds: refunds.rows });
  }),
);

export default router;
