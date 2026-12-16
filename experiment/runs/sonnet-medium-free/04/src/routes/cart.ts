import { Router } from "express";
import { pool } from "../db";
import { requireAuth, requireCustomer } from "../auth";
import { conflict, idParam, intField, notFound } from "../errors";

export const cartRouter = Router();
cartRouter.use(requireAuth, requireCustomer);

async function loadCart(userId: number) {
  const { rows } = await pool.query(
    `SELECT p.id AS product_id, p.name, p.price_kopecks, p.currency, ci.quantity,
            p.price_kopecks * ci.quantity AS subtotal_kopecks, p.stock
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1 ORDER BY p.id`,
    [userId]
  );
  const total = rows.reduce((s: number, r: any) => s + r.subtotal_kopecks, 0);
  const currencies = [...new Set(rows.map((r: any) => r.currency))];
  // currency: null для пустой корзины; "mixed" возможна, только если админ сменил валюту товара (такую корзину оформить нельзя)
  return { currency: currencies.length === 0 ? null : currencies.length === 1 ? currencies[0] : "mixed", items: rows, totalKopecks: total };
}

cartRouter.get("/", async (req, res) => {
  res.json(await loadCart(req.user!.id));
});

// Установить количество товара в корзине (0 — удалить позицию).
cartRouter.put("/items", async (req, res) => {
  const productId = intField(req.body?.productId, "productId", 1);
  const quantity = intField(req.body?.quantity, "quantity", 0);
  const userId = req.user!.id;

  if (quantity === 0) {
    await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
    return res.json(await loadCart(userId));
  }
  const { rows } = await pool.query("SELECT stock, active, currency FROM products WHERE id = $1", [productId]);
  if (!rows[0] || !rows[0].active) throw notFound("Товар не найден");
  if (quantity > rows[0].stock) throw conflict(`На складе только ${rows[0].stock} шт.`);
  // В одном заказе нельзя смешивать валюты — не пускаем в корзину товар другой валюты.
  const { rows: other } = await pool.query(
    `SELECT DISTINCT p.currency FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1 AND ci.product_id <> $2`,
    [userId, productId]
  );
  if (other.some((r: any) => r.currency !== rows[0].currency)) {
    throw conflict(`В корзине товары в другой валюте; в одном заказе нельзя смешивать валюты (этот товар в ${rows[0].currency})`);
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [userId, productId, quantity]
  );
  res.json(await loadCart(userId));
});

cartRouter.delete("/items/:productId", async (req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [
    req.user!.id,
    idParam(req.params.productId),
  ]);
  res.json(await loadCart(req.user!.id));
});

cartRouter.delete("/", async (req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1", [req.user!.id]);
  res.status(204).end();
});
