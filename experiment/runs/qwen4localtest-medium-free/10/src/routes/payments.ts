import { Router } from "express";
import { query } from "../db";
import { requireAuth } from "../auth";

export const paymentsRouter = Router();

paymentsRouter.use(requireAuth);

// платежи по заказам своего региона видят администратор, менеджер и поддержка;
// возврат (refund) делается только через отмену заказа и доступен владельцу/админу его региона,
// поддержка может только смотреть платежи
paymentsRouter.get("/", async (req, res) => {
  if (!["admin", "manager", "support"].includes(req.user!.role)) {
    res.status(403).json({ error: "staff role required" });
    return;
  }
  if (!req.user!.region) {
    res.status(403).json({ error: "no region assigned" });
    return;
  }
  const result = await query(
    `SELECT p.id, p.order_id, o.status AS order_status, o.total_cents, o.currency AS order_currency,
            o.delivery_region,
            p.amount_cents, p.method, p.currency, p.status, p.gateway_ref, p.created_at,
            u.id AS user_id, u.email AS user_email
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN users u ON o.user_id = u.id
     WHERE o.delivery_region = $1
     ORDER BY p.id`,
    [req.user!.region]
  );
  res.json({ payments: result.rows });
});