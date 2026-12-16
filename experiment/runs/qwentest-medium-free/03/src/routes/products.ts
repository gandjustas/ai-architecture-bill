import { Router } from 'express';
import { pool } from '../db';
import { HttpError } from '../errors';
import { requireAdmin, requireAuth } from '../auth';
import { requireCurrency, requireId, requireInt, requireString, type Currency } from '../validation';

export const productsRouter = Router();

interface ProductRow {
  id: number;
  name: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
}

const PRODUCT_COLS = 'id, name, price_kopecks, currency, stock';

function serialize(p: ProductRow) {
  return {
    id: p.id,
    name: p.name,
    priceKopecks: p.price_kopecks,
    currency: p.currency,
    stock: p.stock,
  };
}

productsRouter.get('/', async (_req, res) => {
  const { rows } = await pool.query<ProductRow>(
    `SELECT ${PRODUCT_COLS} FROM products ORDER BY id`
  );
  res.json({ products: rows.map(serialize) });
});

productsRouter.post('/', requireAuth, requireAdmin, async (req, res) => {
  const name = requireString(req.body?.name, 'name');
  const priceKopecks = requireInt(req.body?.priceKopecks, 'priceKopecks', 0);
  const currency = req.body?.currency === undefined ? 'RUB' : requireCurrency(req.body.currency);
  const stock = requireInt(req.body?.stock, 'stock', 0);
  const { rows } = await pool.query<ProductRow>(
    `INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4) RETURNING ${PRODUCT_COLS}`,
    [name, priceKopecks, currency, stock]
  );
  res.status(201).json({ product: serialize(rows[0]) });
});

productsRouter.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = requireId(req.params.id, 'id');
  const name = req.body?.name === undefined ? undefined : requireString(req.body.name, 'name');
  const priceKopecks =
    req.body?.priceKopecks === undefined
      ? undefined
      : requireInt(req.body.priceKopecks, 'priceKopecks', 0);
  const stock =
    req.body?.stock === undefined ? undefined : requireInt(req.body.stock, 'stock', 0);
  const currency =
    req.body?.currency === undefined ? undefined : requireCurrency(req.body.currency);
  if (
    name === undefined &&
    priceKopecks === undefined &&
    stock === undefined &&
    currency === undefined
  ) {
    throw new HttpError(400, 'nothing to update');
  }
  const { rows } = await pool.query<ProductRow>(
    `UPDATE products SET
       name = COALESCE($2, name),
       price_kopecks = COALESCE($3, price_kopecks),
       stock = COALESCE($4, stock),
       currency = COALESCE($5, currency)
     WHERE id = $1
     RETURNING ${PRODUCT_COLS}`,
    [id, name ?? null, priceKopecks ?? null, stock ?? null, currency ?? null]
  );
  if (rows.length === 0) throw new HttpError(404, 'product not found');
  res.json({ product: serialize(rows[0]) });
});