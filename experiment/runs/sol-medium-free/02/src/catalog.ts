import { Router } from "express";
import { authenticate } from "./auth";
import { pool } from "./db";
import { HttpError, intField, invalid, objectBody, requireRole, route, uuid } from "./http";

export const catalogRouter = Router();
const productFields = "id, name, price_kopecks, stock::double precision AS stock";

function productName(value: unknown): string {
  if (typeof value !== "string") invalid("name must be a string");
  const name = value.trim();
  if (!name || name.length > 200 || name.includes("\0")) {
    invalid("name must contain 1 to 200 characters without null bytes");
  }
  return name;
}

catalogRouter.get("/", route(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT ${productFields} FROM products ORDER BY name, id`,
  );
  res.json(rows);
}));

catalogRouter.post("/", authenticate, requireRole("admin"), route(async (req, res) => {
  const body = objectBody(req.body);
  const { rows } = await pool.query(
    `INSERT INTO products (name, price_kopecks, stock) VALUES ($1, $2, $3)
     RETURNING ${productFields}`,
    [
      productName(body.name),
      intField(body.price_kopecks, "price_kopecks"),
      intField(body.stock, "stock", 0, Number.MAX_SAFE_INTEGER),
    ],
  );
  res.status(201).json(rows[0]);
}));

catalogRouter.patch("/:id", authenticate, requireRole("admin"), route(async (req, res) => {
  const id = uuid(req.params.id);
  const body = objectBody(req.body);
  const name = body.name === undefined ? null : productName(body.name);
  const price = body.price_kopecks === undefined ? null : intField(body.price_kopecks, "price_kopecks");
  const stock = body.stock === undefined ? null : intField(body.stock, "stock", 0, Number.MAX_SAFE_INTEGER);
  if (name === null && price === null && stock === null) invalid("Provide a field to update");

  const { rows } = await pool.query(
    `UPDATE products
        SET name = COALESCE($2, name),
            price_kopecks = COALESCE($3, price_kopecks),
            stock = COALESCE($4, stock)
      WHERE id = $1
      RETURNING ${productFields}`,
    [id, name, price, stock],
  );
  if (!rows[0]) throw new HttpError(404, "product_not_found", "Product not found");
  res.json(rows[0]);
}));
