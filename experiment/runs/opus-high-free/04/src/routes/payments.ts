import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { notFound } from '../errors';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, requirePermission } from '../middleware/auth';
import { CURRENCIES } from '../money';

/*
 * Read-only view of payments and their refunds for support (and managers/admins).
 * Deliberately has no write endpoints: refunds are only issued by cancelling a
 * paid order, which requires refunds:create. Card data is limited to the last 4
 * digits; the buyer's PayPal approval link is not exposed.
 */

const PAYMENT_SELECT = `
  SELECT p.id,
         p.order_id            AS "orderId",
         o.status              AS "orderStatus",
         o.user_id             AS "userId",
         u.email               AS "userEmail",
         p.method,
         p.status,
         p.currency,
         p.amount_minor        AS "amountMinor",
         p.card_last4          AS "cardLast4",
         p.provider_payment_id AS "providerPaymentId",
         p.provider_capture_id AS "providerCaptureId",
         p.failure_reason      AS "failureReason",
         p.created_at          AS "createdAt",
         p.updated_at          AS "updatedAt",
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id',               r.id,
                    'status',           r.status,
                    'currency',         r.currency,
                    'amountMinor',      r.amount_minor,
                    'providerRefundId', r.provider_refund_id,
                    'failureReason',    r.failure_reason,
                    'createdAt',        r.created_at
                  ) ORDER BY r.id)
             FROM refunds r
            WHERE r.payment_id = p.id
         ), '[]'::json) AS refunds
    FROM payments p
    JOIN orders o ON o.id = p.order_id
    JOIN users  u ON u.id = o.user_id`;

const listQuerySchema = paginationSchema.extend({
  orderId: idSchema.optional(),
  userId: idSchema.optional(),
  status: z.enum(['pending', 'succeeded', 'declined', 'error', 'cancelled']).optional(),
  method: z.enum(['card', 'paypal']).optional(),
  currency: z.enum(CURRENCIES).optional(),
});

export const paymentsRouter = Router();
paymentsRouter.use(authenticate, requirePermission('payments:read:any'));

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = parse(listQuerySchema, req.query);
    const { rows } = await pool.query(
      `${PAYMENT_SELECT}
        WHERE ($1::bigint IS NULL OR p.order_id = $1)
          AND ($2::bigint IS NULL OR o.user_id = $2)
          AND ($3::text IS NULL OR p.status = $3)
          AND ($4::text IS NULL OR p.method = $4)
          AND ($5::text IS NULL OR p.currency = $5)
        ORDER BY p.id DESC
        LIMIT $6 OFFSET $7`,
      [q.orderId ?? null, q.userId ?? null, q.status ?? null, q.method ?? null, q.currency ?? null, q.limit, q.offset],
    );
    res.json({ items: rows, limit: q.limit, offset: q.offset });
  }),
);

paymentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { rows } = await pool.query(`${PAYMENT_SELECT} WHERE p.id = $1`, [id]);
    if (!rows[0]) throw notFound('Payment not found');
    res.json(rows[0]);
  }),
);
