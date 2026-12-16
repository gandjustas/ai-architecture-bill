import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { notFound } from '../errors';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, currentUser, requirePermission } from '../middleware/auth';
import { CURRENCIES } from '../money';

/*
 * Read-only view of payments and their refunds for support (and managers/admins).
 * Regional: only payments of orders delivered to the caller's region; a payment of
 * another region is "not found", and a caller without a region sees none.
 * Deliberately has no write endpoints: refunds are only issued by cancelling an
 * order, which requires refunds:create. Card data is limited to the last 4
 * digits; the buyer's PayPal approval link is not exposed.
 */

const PAYMENT_SELECT = `
  SELECT p.id,
         p.order_id            AS "orderId",
         o.status              AS "orderStatus",
         o.delivery_region     AS "deliveryRegion",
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
                    'returnId',         r.return_id,
                    'status',           r.status,
                    'reason',           r.reason,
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
paymentsRouter.use(authenticate, requirePermission('payments:read:region'));

// `o.delivery_region = $1` is false for a NULL region on either side, so a caller
// without a region and orders without one never match.
paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const q = parse(listQuerySchema, req.query);
    const { rows } = await pool.query(
      `${PAYMENT_SELECT}
        WHERE o.delivery_region = $1
          AND ($2::bigint IS NULL OR p.order_id = $2)
          AND ($3::bigint IS NULL OR o.user_id = $3)
          AND ($4::text IS NULL OR p.status = $4)
          AND ($5::text IS NULL OR p.method = $5)
          AND ($6::text IS NULL OR p.currency = $6)
        ORDER BY p.id DESC
        LIMIT $7 OFFSET $8`,
      [
        actor.region,
        q.orderId ?? null,
        q.userId ?? null,
        q.status ?? null,
        q.method ?? null,
        q.currency ?? null,
        q.limit,
        q.offset,
      ],
    );
    res.json({ items: rows, limit: q.limit, offset: q.offset });
  }),
);

paymentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const id = parse(idSchema, req.params.id);
    const { rows } = await pool.query(`${PAYMENT_SELECT} WHERE p.id = $1 AND o.delivery_region = $2`, [
      id,
      actor.region,
    ]);
    if (!rows[0]) throw notFound('Payment not found');
    res.json(rows[0]);
  }),
);
