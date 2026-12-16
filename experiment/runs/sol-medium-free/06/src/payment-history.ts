import { Router } from "express";
import { authenticate } from "./auth";
import { pool } from "./db";
import { HttpError, pagination, requireRole, route, uuid } from "./http";

const paymentView = `
  SELECT o.id AS order_id, o.payment_method AS method, o.payment_reference AS provider_payment_id,
         o.currency, o.total_minor::double precision AS amount_minor, o.paid_at,
         CASE WHEN r.order_id IS NULL THEN 'paid' ELSE 'refunded' END AS status,
         r.provider_refund_id, r.amount_minor::double precision AS refunded_amount_minor,
         r.created_at AS refunded_at, r.reason AS refund_reason
    FROM orders o LEFT JOIN refunds r ON r.order_id = o.id
   WHERE o.paid_at IS NOT NULL`;

export const paymentHistoryRouter = Router();
paymentHistoryRouter.use(authenticate, requireRole("support", "admin"));

paymentHistoryRouter.get("/", route(async (req, res) => {
  const { limit, offset } = pagination(req.query);
  const { rows } = await pool.query(
    `${paymentView} ORDER BY o.paid_at DESC, o.id DESC LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  res.json(rows);
}));

paymentHistoryRouter.get("/:orderId", route(async (req, res) => {
  const { rows } = await pool.query(
    `${paymentView} AND o.id = $1`,
    [uuid(req.params.orderId)],
  );
  if (!rows[0]) throw new HttpError(404, "payment_not_found", "Payment not found");
  res.json(rows[0]);
}));
