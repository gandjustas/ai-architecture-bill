import { Router } from "express";
import { PoolClient } from "pg";
import { authenticate } from "./auth";
import { pool } from "./db";
import { requireRole, route } from "./http";

export async function sendCancellationNotice(client: PoolClient, orderId: string, reason: string, refunded: boolean) {
  const message = refunded
    ? "Заказ отменён. Полная сумма возвращена тем же способом, которым был оплачен заказ."
    : "Заказ отменён.";
  // The stub delivers to the buyer's database inbox in the cancellation transaction.
  await client.query(
    "INSERT INTO cancellation_notifications (order_id, message, reason) VALUES ($1, $2, $3)",
    [orderId, `${message} Причина отмены — ${reason}`, reason],
  );
}

export const notificationsRouter = Router();

notificationsRouter.get("/", authenticate, requireRole("customer"), route(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT n.order_id, n.message, n.reason, n.sent_at
       FROM cancellation_notifications n JOIN orders o ON o.id = n.order_id
      WHERE o.user_id = $1 ORDER BY n.sent_at DESC, n.order_id DESC`,
    [req.auth!.user.id],
  );
  res.json(rows);
}));
