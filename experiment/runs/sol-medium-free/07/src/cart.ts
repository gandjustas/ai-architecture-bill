import { Router } from "express";
import { PoolClient } from "pg";
import { authenticate } from "./auth";
import { pool, transaction } from "./db";
import { HttpError, intField, objectBody, requireRole, route, uuid } from "./http";

export const cartRouter = Router();
cartRouter.use(authenticate, requireRole("customer"));

export async function lockCart(client: PoolClient, userId: string): Promise<void> {
  // The owner row also locks an empty cart against concurrent additions.
  await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
}

cartRouter.get("/", route(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id AS product_id, p.name, p.currency, p.price_minor,
            CASE WHEN p.currency = 'RUB' THEN p.price_minor END AS price_kopecks,
            p.stock::double precision AS stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
      WHERE c.user_id = $1 ORDER BY p.name, p.id`,
    [req.auth!.user.id],
  );
  res.json(rows);
}));

cartRouter.put("/items/:productId", route(async (req, res) => {
  const userId = req.auth!.user.id;
  const productId = uuid(req.params.productId);
  const quantity = intField(objectBody(req.body).quantity, "quantity", 1);
  await transaction(async (client) => {
    await lockCart(client, userId);
    const result = await client.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       SELECT $1, id, $3 FROM products WHERE id = $2
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
    if (!result.rowCount) throw new HttpError(404, "product_not_found", "Product not found");
  });
  res.sendStatus(204);
}));

cartRouter.delete("/items/:productId", route(async (req, res) => {
  const userId = req.auth!.user.id;
  const productId = uuid(req.params.productId);
  await transaction(async (client) => {
    await lockCart(client, userId);
    await client.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
  });
  res.sendStatus(204);
}));
