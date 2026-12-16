import { Router } from "express";
import { pool } from "../db";
import { requireAuth, requireRoles } from "../auth";
import { idParam, notFound } from "../errors";

// Платежи и возвраты видят поддержка и администратор. Только чтение: возврат создаётся
// исключительно при отмене заказа (POST /orders/:id/cancel), доступной покупателю-владельцу и администратору,
// поэтому поддержка вернуть деньги не может. Данные карты не хранятся — только последние 4 цифры.
export const paymentsRouter = Router();
paymentsRouter.use(requireAuth, requireRoles("support", "admin"));

const PAY_COLS =
  "id, order_id, method, amount_kopecks, currency, status, gateway_ref, card_last4, payer_email, created_at";
const REFUND_COLS = "id, order_id, payment_id, method, amount_kopecks, currency, gateway_ref, reason, created_at";

paymentsRouter.get("/", async (req, res) => {
  const vals: unknown[] = [];
  let where = "";
  if (req.query.orderId !== undefined) {
    vals.push(idParam(req.query.orderId));
    where = "WHERE order_id = $1";
  }
  const { rows } = await pool.query(`SELECT ${PAY_COLS} FROM payments ${where} ORDER BY id DESC`, vals);
  res.json(rows);
});

paymentsRouter.get("/:id", async (req, res) => {
  const id = idParam(req.params.id);
  const { rows } = await pool.query(`SELECT ${PAY_COLS} FROM payments WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound("Платёж не найден");
  const { rows: refunds } = await pool.query(`SELECT ${REFUND_COLS} FROM refunds WHERE payment_id = $1 ORDER BY id`, [id]);
  res.json({ ...rows[0], refunds });
});
