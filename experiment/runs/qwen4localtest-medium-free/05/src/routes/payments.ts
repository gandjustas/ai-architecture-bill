import { Router } from "express";
import { query } from "../db";
import { requireAuth } from "../auth";

export const paymentsRouter = Router();

paymentsRouter.use(requireAuth);

// платежи видят администратор, менеджер и поддержка;
// возврат (refund) делается только через отмену заказа и доступно администратору/владельцу,
// поддержка может только смотреть платежи
paymentsRouter.get("/", async (req, res) => {
  if (!["admin", "manager", "support"].includes(req.user!.role)) {
    res.status(403).json({ error: "staff role required" });
    return;
  }
  const result = await query(
    `SELECT p.id, p.order_id, o.status AS order_status, o.total_cents, o.currency AS order_currency,
            p.amount_cents, p.method, p.currency, p.status, p.gateway_ref, p.created_at,
            u.id AS user_id, u.email AS user_email
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN users u ON o.user_id = u.id
     ORDER BY p.id`
  );
  res.json({ payments: result.rows });
});