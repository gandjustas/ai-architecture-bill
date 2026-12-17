import { Router } from "express";
import { query } from "../db";
import { requireAuth } from "../auth";

export const cartRouter = Router();

cartRouter.use(requireAuth);

async function getCart(userId: number) {
  const items = await query(
    `SELECT ci.product_id, ci.quantity, p.name, p.price_cents, p.currency, p.stock
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.product_id`,
    [userId]
  );
  const total = items.rows.reduce(
    (sum: number, r: any) => sum + r.price_cents * r.quantity,
    0
  );
  const currency = items.rows.length > 0 ? items.rows[0].currency : null;
  return { items: items.rows, total_cents: total, currency };
}

cartRouter.get("/", async (req, res) => {
  res.json(await getCart(req.user!.id));
});

cartRouter.post("/", async (req, res) => {
  const { product_id, quantity } = req.body ?? {};
  const userId = req.user!.id;
  if (!Number.isInteger(product_id) || !Number.isInteger(quantity) || quantity < 1) {
    res.status(400).json({ error: "product_id (integer) and quantity (integer >= 1) are required" });
    return;
  }
  const product = await query("SELECT id, stock, currency FROM products WHERE id = $1", [product_id]);
  if (product.rowCount === 0) {
    res.status(404).json({ error: "product not found" });
    return;
  }
  // в корзине не может быть товаров в разных валютах
  const existingCurrency = await query(
    `SELECT DISTINCT p.currency
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1`,
    [userId]
  );
  if (existingCurrency.rowCount! > 0 && existingCurrency.rows[0].currency !== product.rows[0].currency) {
    res.status(409).json({
      error: `cart contains items in ${existingCurrency.rows[0].currency}; cannot add ${product.rows[0].currency} product`,
    });
    return;
  }
  const existing = await query(
    "SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2",
    [userId, product_id]
  );
  const newQuantity = (existing.rowCount ? existing.rows[0].quantity : 0) + quantity;
  if (newQuantity > product.rows[0].stock) {
    res.status(409).json({ error: "not enough stock in warehouse" });
    return;
  }
  await query(
    `INSERT INTO cart_items (user_id, product_id, quantity)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
    [userId, product_id, newQuantity]
  );
  res.status(201).json(await getCart(userId));
});

cartRouter.patch("/:productId", async (req, res) => {
  const productId = Number(req.params.productId);
  const { quantity } = req.body ?? {};
  const userId = req.user!.id;
  if (!Number.isInteger(productId)) {
    res.status(400).json({ error: "invalid product id" });
    return;
  }
  if (!Number.isInteger(quantity) || quantity < 1) {
    res.status(400).json({ error: "quantity must be an integer >= 1" });
    return;
  }
  const product = await query("SELECT id, stock FROM products WHERE id = $1", [productId]);
  if (product.rowCount === 0) {
    res.status(404).json({ error: "product not found" });
    return;
  }
  if (quantity > product.rows[0].stock) {
    res.status(409).json({ error: "not enough stock in warehouse" });
    return;
  }
  const result = await query(
    `UPDATE cart_items SET quantity = $3
     WHERE user_id = $1 AND product_id = $2
     RETURNING product_id`,
    [userId, productId, quantity]
  );
  if (result.rowCount === 0) {
    res.status(404).json({ error: "item not in cart" });
    return;
  }
  res.json(await getCart(userId));
});

cartRouter.delete("/:productId", async (req, res) => {
  const productId = Number(req.params.productId);
  if (!Number.isInteger(productId)) {
    res.status(400).json({ error: "invalid product id" });
    return;
  }
  const result = await query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [
    req.user!.id,
    productId,
  ]);
  if (result.rowCount === 0) {
    res.status(404).json({ error: "item not in cart" });
    return;
  }
  res.json(await getCart(req.user!.id));
});

export { getCart };