import { Router } from "express";
import { pool } from "../db";
import { requireAuth, loadRegion, requireRoles } from "../auth";
import { staffRegion } from "../region";
import { idParam, notFound } from "../errors";

// Платежи и возвраты видят поддержка и администратор. Только чтение: возврат создаётся
// исключительно при отмене заказа (POST /orders/:id/cancel), доступной покупателю-владельцу и администратору,
// поэтому поддержка вернуть деньги не может. Данные карты не хранятся — только последние 4 цифры.
export const paymentsRouter = Router();
paymentsRouter.use(requireAuth, requireRoles("support", "admin"), loadRegion);

const PAY_COLS =
  "p.id, p.order_id, p.method, p.amount_kopecks, p.currency, p.status, p.gateway_ref, p.card_last4, p.payer_email, p.created_at";
const REFUND_COLS = "id, order_id, payment_id, return_id, method, amount_kopecks, currency, gateway_ref, reason, created_at";

paymentsRouter.get("/", async (req, res) => {
  // Только платежи по заказам региона сотрудника.
  const vals: unknown[] = [staffRegion(req.user!)];
  let where = "WHERE o.region = $1";
  if (req.query.orderId !== undefined) {
    vals.push(idParam(req.query.orderId));
    where += " AND p.order_id = $2";
  }
  const { rows } = await pool.query(
    `SELECT ${PAY_COLS} FROM payments p JOIN orders o ON o.id = p.order_id ${where} ORDER BY p.id DESC`,
    vals
  );
  res.json(rows);
});

paymentsRouter.get("/:id", async (req, res) => {
  const id = idParam(req.params.id);
  const { rows } = await pool.query(
    `SELECT ${PAY_COLS} FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 AND o.region = $2`,
    [id, staffRegion(req.user!)]
  );
  if (!rows[0]) throw notFound("Платёж не найден");
  const { rows: refunds } = await pool.query(`SELECT ${REFUND_COLS} FROM refunds WHERE payment_id = $1 ORDER BY id`, [id]);
  res.json({ ...rows[0], refunds });
});
