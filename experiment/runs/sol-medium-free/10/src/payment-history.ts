import { Router } from "express";
import { authenticate } from "./auth";
import { pool } from "./db";
import { HttpError, pagination, requireRole, route, uuid } from "./http";

const paymentView = `
  SELECT p.id, p.order_id, p.method, p.provider_payment_id,
         o.currency, p.amount_minor::double precision AS amount_minor, p.paid_at,
         CASE WHEN r.amount_minor IS NULL THEN 'paid'
              WHEN r.amount_minor = p.amount_minor THEN 'refunded'
              ELSE 'partially_refunded' END AS status,
         CASE WHEN jsonb_array_length(r.refunds) = 1 THEN r.refunds -> 0 ->> 'provider_refund_id' END
           AS provider_refund_id,
         r.amount_minor::double precision AS refunded_amount_minor, r.refunded_at,
         CASE WHEN jsonb_array_length(r.refunds) = 1 THEN r.refunds -> 0 ->> 'reason' END AS refund_reason,
         r.refunds
    FROM payments p JOIN orders o ON o.id = p.order_id
    CROSS JOIN LATERAL (
      SELECT sum(pr.amount_minor) AS amount_minor, max(pr.created_at) AS refunded_at,
             COALESCE(jsonb_agg(jsonb_build_object(
               'id', pr.id, 'return_id', pr.return_id, 'provider_refund_id', pr.provider_refund_id,
               'amount_minor', pr.amount_minor, 'reason', pr.reason, 'created_at', pr.created_at
             ) ORDER BY pr.created_at, pr.id), '[]'::jsonb) AS refunds
        FROM refunds pr WHERE pr.payment_id = p.id
    ) r
   WHERE o.shipping_region = $1::text`;

export const paymentHistoryRouter = Router();
paymentHistoryRouter.use(authenticate, requireRole("support", "admin"));

paymentHistoryRouter.get("/", route(async (req, res) => {
  const { limit, offset } = pagination(req.query);
  const { rows } = await pool.query(
    `${paymentView} ORDER BY p.paid_at DESC, p.id DESC LIMIT $2 OFFSET $3`,
    [req.auth!.user.region, limit, offset],
  );
  res.json(rows);
}));

paymentHistoryRouter.get("/:orderId", route(async (req, res) => {
  const { rows } = await pool.query(
    `${paymentView} AND p.order_id = $2 ORDER BY p.paid_at, p.id`,
    [req.auth!.user.region, uuid(req.params.orderId)],
  );
  if (!rows[0]) throw new HttpError(404, "payment_not_found", "Payment not found");
  // Keep the original top-level fields when there is exactly one payment.
  res.json({ ...(rows.length === 1 ? rows[0] : {}), order_id: rows[0].order_id, payments: rows });
}));
