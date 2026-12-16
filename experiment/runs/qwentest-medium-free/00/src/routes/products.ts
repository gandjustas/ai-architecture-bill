import { Router } from 'express';
import { pool } from '../db';
import { HttpError } from '../errors';
import { requireAdmin, requireAuth } from '../auth';
import { requireId, requireInt, requireString } from '../validation';

export const productsRouter = Router();

interface ProductRow {
  id: number;
  name: string;
  price_kopecks: number;
  stock: number;
}

function serialize(p: ProductRow) {
  return { id: p.id, name: p.name, priceKopecks: p.price_kopecks, stock: p.stock };
}

productsRouter.get('/', async (_req, res) => {
  const { rows } = await pool.query<ProductRow>(
    'SELECT id, name, price_kopecks, stock FROM products ORDER BY id'
  );
  res.json({ products: rows.map(serialize) });
});

productsRouter.post('/', requireAuth, requireAdmin, async (req, res) => {
  const name = requireString(req.body?.name, 'name');
  const priceKopecks = requireInt(req.body?.priceKopecks, 'priceKopecks', 0);
  const stock = requireInt(req.body?.stock, 'stock', 0);
  const { rows } = await pool.query<ProductRow>(
    'INSERT INTO products (name, price_kopecks, stock) VALUES ($1, $2, $3) RETURNING id, name, price_kopecks, stock',
    [name, priceKopecks, stock]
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
  if (name === undefined && priceKopecks === undefined && stock === undefined) {
    throw new HttpError(400, 'nothing to update');
  }
  const { rows } = await pool.query<ProductRow>(
    `UPDATE products SET
       name = COALESCE($2, name),
       price_kopecks = COALESCE($3, price_kopecks),
       stock = COALESCE($4, stock)
     WHERE id = $1
     RETURNING id, name, price_kopecks, stock`,
    [id, name ?? null, priceKopecks ?? null, stock ?? null]
  );
  if (rows.length === 0) throw new HttpError(404, 'product not found');
  res.json({ product: serialize(rows[0]) });
});