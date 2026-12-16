import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate, requireRole } from '../auth.js';
import type { TokenService } from '../auth.js';
import { parseCurrency } from '../currency.js';
import type { Currency } from '../currency.js';
import { withTransaction } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import {
  MAX_PRICE_KOPECKS,
  MAX_STOCK,
  asObject,
  parseId,
  requireInt,
  requireString,
} from '../validation.js';

interface ProductRow {
  id: number;
  name: string;
  description: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
  active: boolean;
}

const toProduct = (p: ProductRow) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  priceKopecks: p.price_kopecks,
  currency: p.currency,
  stock: p.stock,
});

export function parsePaging(query: Record<string, unknown>): { limit: number; offset: number } {
  const num = (v: unknown, def: number, min: number, max: number, name: string) => {
    if (v === undefined) return def;
    if (typeof v !== 'string' || !/^\d+$/.test(v)) throw badRequest(`Invalid "${name}"`);
    return Math.min(Math.max(Number(v), min), max);
  };
  return {
    limit: num(query.limit, 50, 1, 200, 'limit'),
    offset: num(query.offset, 0, 0, 1_000_000_000, 'offset'),
  };
}

export function productsRouter(pool: Pool, tokens: TokenService): Router {
  const r = Router();
  const auth = authenticate(tokens, pool);
  const admin = requireRole('admin');

  // Public catalog: only active products.
  r.get('/', async (req, res) => {
    const { limit, offset } = parsePaging(req.query);
    const { rows } = await pool.query<ProductRow>(
      'SELECT * FROM products WHERE active ORDER BY id LIMIT $1 OFFSET $2',
      [limit, offset],
    );
    res.json({ products: rows.map(toProduct) });
  });

  r.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await pool.query<ProductRow>(
      'SELECT * FROM products WHERE id = $1 AND active',
      [id],
    );
    if (!rows[0]) throw notFound('Product not found');
    res.json({ product: toProduct(rows[0]) });
  });

  r.post('/', auth, admin, async (req, res) => {
    const body = asObject(req.body);
    const name = requireString(body, 'name', { max: 200 });
    const description =
      body.description === undefined ? '' : requireString(body, 'description', { min: 0, max: 5000 });
    const price = requireInt(body, 'priceKopecks', 0, MAX_PRICE_KOPECKS);
    const currency = body.currency === undefined ? 'RUB' : parseCurrency(body.currency);
    const stock = requireInt(body, 'stock', 0, MAX_STOCK);
    const { rows } = await pool.query<ProductRow>(
      `INSERT INTO products (name, description, price_kopecks, currency, stock)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [name, description, price, currency, stock],
    );
    res.status(201).json({ product: toProduct(rows[0]!) });
  });

  r.patch('/:id', auth, admin, async (req, res) => {
    const id = parseId(req.params.id);
    const body = asObject(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const add = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if (body.name !== undefined) add('name', requireString(body, 'name', { max: 200 }));
    if (body.description !== undefined) {
      add('description', requireString(body, 'description', { min: 0, max: 5000 }));
    }
    if (body.priceKopecks !== undefined) {
      add('price_kopecks', requireInt(body, 'priceKopecks', 0, MAX_PRICE_KOPECKS));
    }
    if (body.currency !== undefined) {
      // A new currency makes the old number meaningless, so a new price is required with it.
      if (body.priceKopecks === undefined) {
        throw badRequest('Changing "currency" requires a new "priceKopecks"');
      }
      add('currency', parseCurrency(body.currency));
    }
    if (body.stock !== undefined) add('stock', requireInt(body, 'stock', 0, MAX_STOCK));
    if (sets.length === 0) throw badRequest('Nothing to update');
    vals.push(id);
    const { rows } = await pool.query<ProductRow>(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $${vals.length} AND active RETURNING *`,
      vals,
    );
    if (!rows[0]) throw notFound('Product not found');
    res.json({ product: toProduct(rows[0]) });
  });

  // Soft delete: products referenced by past orders must stay in the database.
  r.delete('/:id', auth, admin, async (req, res) => {
    const id = parseId(req.params.id);
    await withTransaction(pool, async (tx) => {
      const { rowCount } = await tx.query(
        'UPDATE products SET active = FALSE WHERE id = $1 AND active',
        [id],
      );
      if (!rowCount) throw notFound('Product not found');
      await tx.query('DELETE FROM cart_items WHERE product_id = $1', [id]);
    });
    res.status(204).end();
  });

  return r;
}
