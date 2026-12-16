import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate } from '../auth.js';
import type { TokenService } from '../auth.js';
import type { Currency } from '../currency.js';
import type { Queryable } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { MAX_QTY_PER_LINE, asObject, parseId, requireInt } from '../validation.js';

interface CartRow {
  product_id: number;
  name: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
  quantity: number;
}

async function loadCart(q: Queryable, userId: number) {
  const { rows } = await q.query<CartRow>(
    `SELECT c.product_id, p.name, p.price_kopecks, p.currency, p.stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
      WHERE c.user_id = $1
      ORDER BY c.product_id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.product_id,
    name: r.name,
    priceKopecks: r.price_kopecks,
    currency: r.currency,
    quantity: r.quantity,
    subtotalKopecks: r.price_kopecks * r.quantity,
    available: r.stock,
  }));
  return {
    // null for an empty cart; a cart never holds more than one currency
    currency: items[0]?.currency ?? null,
    items,
    totalKopecks: items.reduce((s, i) => s + i.subtotalKopecks, 0),
  };
}

export function cartRouter(pool: Pool, tokens: TokenService): Router {
  const r = Router();
  r.use(authenticate(tokens, pool));

  r.get('/', async (req, res) => {
    res.json(await loadCart(pool, req.user!.id));
  });

  // Add a product to the cart (quantities of an already present product are summed).
  r.post('/items', async (req, res) => {
    const body = asObject(req.body);
    const productId = requireInt(body, 'productId', 1, 2_147_483_647);
    const quantity = requireInt(body, 'quantity', 1, MAX_QTY_PER_LINE);
    await upsertItem(pool, req.user!.id, productId, quantity, true);
    res.status(201).json(await loadCart(pool, req.user!.id));
  });

  // Set the exact quantity; 0 removes the line.
  r.put('/items/:productId', async (req, res) => {
    const productId = parseId(req.params.productId, 'productId');
    const body = asObject(req.body);
    const quantity = requireInt(body, 'quantity', 0, MAX_QTY_PER_LINE);
    if (quantity === 0) {
      await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
        req.user!.id,
        productId,
      ]);
    } else {
      await upsertItem(pool, req.user!.id, productId, quantity, false);
    }
    res.json(await loadCart(pool, req.user!.id));
  });

  r.delete('/items/:productId', async (req, res) => {
    const productId = parseId(req.params.productId, 'productId');
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
      req.user!.id,
      productId,
    ]);
    res.json(await loadCart(pool, req.user!.id));
  });

  r.delete('/', async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    res.json(await loadCart(pool, req.user!.id));
  });

  return r;
}

async function upsertItem(
  pool: Pool,
  userId: number,
  productId: number,
  quantity: number,
  additive: boolean,
): Promise<void> {
  const { rows } = await pool.query<{ stock: number; currency: Currency }>(
    'SELECT stock, currency FROM products WHERE id = $1 AND active',
    [productId],
  );
  if (!rows[0]) throw notFound('Product not found');
  // One order = one currency, so the cart cannot mix currencies either.
  const { rows: others } = await pool.query<{ currency: Currency }>(
    `SELECT DISTINCT p.currency FROM cart_items c JOIN products p ON p.id = c.product_id
      WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3`,
    [userId, productId, rows[0].currency],
  );
  if (others.length > 0) {
    throw conflict(
      'currency_mismatch',
      'The cart holds products in another currency; an order cannot mix currencies',
      { productCurrency: rows[0].currency, cartCurrency: others[0]!.currency },
    );
  }
  const { rows: cur } = await pool.query<{ quantity: number }>(
    'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, productId],
  );
  const target = additive ? (cur[0]?.quantity ?? 0) + quantity : quantity;
  if (target > MAX_QTY_PER_LINE) {
    throw conflict('quantity_limit', `At most ${MAX_QTY_PER_LINE} units of one product per cart`);
  }
  if (target > rows[0].stock) {
    throw conflict('insufficient_stock', 'Not enough stock', {
      productId,
      requested: target,
      available: rows[0].stock,
    });
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [userId, productId, target],
  );
}
