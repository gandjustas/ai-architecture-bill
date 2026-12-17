import { Router } from "express";
import { query } from "../db";
import { requireAuth, requireAdmin } from "../auth";
import { isCurrency } from "../currencies";

export const productsRouter = Router();

productsRouter.use(requireAuth);

productsRouter.get("/", async (_req, res) => {
  const result = await query(
    "SELECT id, name, price_cents, currency, stock FROM products ORDER BY id"
  );
  res.json({ products: result.rows });
});

productsRouter.post("/", requireAdmin, async (req, res) => {
  const { name, price_cents, stock, currency } = req.body ?? {};
  if (typeof name !== "string" || name.trim() === "") {
    res.status(400).json({ error: "name is required" });
    return;
  }
  if (currency !== undefined && !isCurrency(currency)) {
    res.status(400).json({ error: "currency must be one of RUB, USD, EUR" });
    return;
  }
  if (!Number.isInteger(price_cents) || price_cents < 0) {
    res.status(400).json({ error: "price_cents must be a non-negative integer" });
    return;
  }
  const stockValue = stock === undefined ? 0 : stock;
  if (!Number.isInteger(stockValue) || stockValue < 0) {
    res.status(400).json({ error: "stock must be a non-negative integer" });
    return;
  }
  const result = await query(
    "INSERT INTO products (name, price_cents, stock, currency) VALUES ($1, $2, $3, $4) RETURNING id, name, price_cents, currency, stock",
    [name.trim(), price_cents, stockValue, currency ?? "RUB"]
  );
  res.status(201).json({ product: result.rows[0] });
});

productsRouter.patch("/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "invalid product id" });
    return;
  }
  const { name, price_cents, stock, currency } = req.body ?? {};
  const updates: string[] = [];
  const params: any[] = [];
  if (name !== undefined) {
    if (typeof name !== "string" || name.trim() === "") {
      res.status(400).json({ error: "name must be a non-empty string" });
      return;
    }
    params.push(name.trim());
    updates.push(`name = $${params.length}`);
  }
  if (price_cents !== undefined) {
    if (!Number.isInteger(price_cents) || price_cents < 0) {
      res.status(400).json({ error: "price_cents must be a non-negative integer" });
      return;
    }
    params.push(price_cents);
    updates.push(`price_cents = $${params.length}`);
  }
  if (stock !== undefined) {
    if (!Number.isInteger(stock) || stock < 0) {
      res.status(400).json({ error: "stock must be a non-negative integer" });
      return;
    }
    params.push(stock);
    updates.push(`stock = $${params.length}`);
  }
  if (currency !== undefined) {
    if (!isCurrency(currency)) {
      res.status(400).json({ error: "currency must be one of RUB, USD, EUR" });
      return;
    }
    params.push(currency);
    updates.push(`currency = $${params.length}`);
  }
  if (updates.length === 0) {
    res.status(400).json({ error: "nothing to update" });
    return;
  }
  params.push(id);
  const result = await query(
    `UPDATE products SET ${updates.join(", ")} WHERE id = $${params.length}
     RETURNING id, name, price_cents, currency, stock`,
    params
  );
  if (result.rowCount === 0) {
    res.status(404).json({ error: "product not found" });
    return;
  }
  res.json({ product: result.rows[0] });
});