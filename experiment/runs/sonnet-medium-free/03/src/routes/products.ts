import { Router } from "express";
import { pool } from "../db";
import { requireAdmin, requireAuth } from "../auth";
import { currencyField } from "../currency";
import { badRequest, idParam, intField, notFound } from "../errors";

export const productsRouter = Router();

const COLS = "id, name, description, price_kopecks, currency, stock, active";

// Каталог открыт всем; неактивные (снятые с продажи) товары видит только администратор — через ?all=1.
productsRouter.get("/", async (req, res) => {
  let showAll = false;
  if (req.query.all === "1") {
    requireAuth(req, res, () => undefined);
    requireAdmin(req, res, () => undefined);
    showAll = true;
  }
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM products ${showAll ? "" : "WHERE active"} ORDER BY id`
  );
  res.json(rows);
});

productsRouter.get("/:id", async (req, res) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM products WHERE id = $1 AND active`, [idParam(req.params.id)]);
  if (!rows[0]) throw notFound("Товар не найден");
  res.json(rows[0]);
});

productsRouter.post("/", requireAuth, requireAdmin, async (req, res) => {
  const { name, description = "", priceKopecks, stock, currency = "RUB" } = req.body ?? {};
  if (typeof name !== "string" || !name.trim()) throw badRequest("Нужно название");
  if (typeof description !== "string") throw badRequest("Некорректное описание");
  const price = intField(priceKopecks, "priceKopecks");
  const st = intField(stock, "stock");
  const cur = currencyField(currency);
  const { rows } = await pool.query(
    `INSERT INTO products (name, description, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [name.trim(), description, price, cur, st]
  );
  res.status(201).json(rows[0]);
});

productsRouter.patch("/:id", requireAuth, requireAdmin, async (req, res) => {
  const id = idParam(req.params.id);
  const b = req.body ?? {};
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (b.name !== undefined) {
    if (typeof b.name !== "string" || !b.name.trim()) throw badRequest("Некорректное название");
    add("name", b.name.trim());
  }
  if (b.description !== undefined) {
    if (typeof b.description !== "string") throw badRequest("Некорректное описание");
    add("description", b.description);
  }
  if (b.priceKopecks !== undefined) add("price_kopecks", intField(b.priceKopecks, "priceKopecks"));
  if (b.currency !== undefined) add("currency", currencyField(b.currency));
  if (b.stock !== undefined) add("stock", intField(b.stock, "stock"));
  if (b.active !== undefined) {
    if (typeof b.active !== "boolean") throw badRequest("active должно быть boolean");
    add("active", b.active);
  }
  if (!sets.length) throw badRequest("Нечего обновлять");
  vals.push(id);
  const { rows } = await pool.query(
    `UPDATE products SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING ${COLS}`,
    vals
  );
  if (!rows[0]) throw notFound("Товар не найден");
  res.json(rows[0]);
});

// «Удаление» — снятие с продажи, т.к. товар может фигурировать в заказах.
productsRouter.delete("/:id", requireAuth, requireAdmin, async (req, res) => {
  const { rowCount } = await pool.query("UPDATE products SET active = FALSE WHERE id = $1", [idParam(req.params.id)]);
  if (!rowCount) throw notFound("Товар не найден");
  res.status(204).end();
});
