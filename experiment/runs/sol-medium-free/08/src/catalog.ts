import { Router } from "express";
import { authenticate } from "./auth";
import { pool, transaction } from "./db";
import { HttpError, intField, invalid, objectBody, requireRole, route, uuid } from "./http";
import { Currency, readCurrency } from "./money";

export const catalogRouter = Router();
const productFields = `
  id, name, currency, price_minor, stock::double precision AS stock,
  CASE WHEN currency = 'RUB' THEN price_minor END AS price_kopecks`;

function readPrice(body: Record<string, unknown>, currency: Currency): number | null {
  const price = body.price_minor === undefined ? null : intField(body.price_minor, "price_minor");
  if (body.price_kopecks === undefined || (body.price_kopecks === null && price !== null)) return price;
  if (currency !== "RUB") invalid("Use price_minor for non-RUB prices");
  const legacyPrice = intField(body.price_kopecks, "price_kopecks");
  if (price !== null && price !== legacyPrice) invalid("price_minor and price_kopecks must match");
  return legacyPrice;
}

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
  const currency = body.currency === undefined ? "RUB" : readCurrency(body.currency);
  const price = readPrice(body, currency);
  if (price === null) invalid("price_minor is required");
  const { rows } = await pool.query(
    `INSERT INTO products (name, price_minor, stock, currency) VALUES ($1, $2, $3, $4)
     RETURNING ${productFields}`,
    [
      productName(body.name),
      price,
      intField(body.stock, "stock", 0, Number.MAX_SAFE_INTEGER),
      currency,
    ],
  );
  res.status(201).json(rows[0]);
}));

catalogRouter.patch("/:id", authenticate, requireRole("admin"), route(async (req, res) => {
  const id = uuid(req.params.id);
  const body = objectBody(req.body);
  const name = body.name === undefined ? null : productName(body.name);
  const currency = body.currency === undefined ? null : readCurrency(body.currency);
  const stock = body.stock === undefined ? null : intField(body.stock, "stock", 0, Number.MAX_SAFE_INTEGER);

  const product = await transaction(async (client) => {
    const current = await client.query<{ currency: Currency }>(
      "SELECT currency FROM products WHERE id = $1 FOR UPDATE",
      [id],
    );
    if (!current.rows[0]) throw new HttpError(404, "product_not_found", "Product not found");
    const price = readPrice(body, currency ?? current.rows[0].currency);
    if (name === null && price === null && stock === null && currency === null) {
      invalid("Provide a field to update");
    }

    const { rows } = await client.query(
      `UPDATE products
          SET name = COALESCE($2, name),
              price_minor = COALESCE($3, price_minor),
              stock = COALESCE($4, stock),
              currency = COALESCE($5, currency)
        WHERE id = $1
        RETURNING ${productFields}`,
      [id, name, price, stock, currency],
    );
    return rows[0];
  });
  res.json(product);
}));
