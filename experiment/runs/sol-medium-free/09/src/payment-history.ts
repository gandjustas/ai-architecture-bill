import { Router } from "express";
import { authenticate } from "./auth";
import { pool } from "./db";
import { HttpError, pagination, requireRole, route, uuid } from "./http";

const paymentView = `
  SELECT p.id, p.order_id, p.method, p.provider_payment_id,
         o.currency, p.amount_minor::double precision AS amount_minor, p.paid_at,
         CASE WHEN r.payment_id IS NULL THEN 'paid' ELSE 'refunded' END AS status,
         r.provider_refund_id, r.amount_minor::double precision AS refunded_amount_minor,
         r.created_at AS refunded_at, r.reason AS refund_reason
    FROM payments p JOIN orders o ON o.id = p.order_id
    LEFT JOIN refunds r ON r.payment_id = p.id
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
