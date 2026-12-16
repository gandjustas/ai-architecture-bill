import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticated, requireRole } from './auth.js';
import { db, transaction } from './db.js';
import { HttpError, pagination, uuid } from './http.js';
import { currencySchema } from './money.js';

export const shop = Router();

const fields = 'id, name, price_kopecks, currency, to_json(stock) AS stock';
const product = z.object({
  name: z.string().trim().min(1).max(200),
  price_kopecks: z.number().int().positive().max(2147483647),
  currency: currencySchema.default('RUB'),
  stock: z.number().int().nonnegative().max(2147483647)
}).strict();

shop.get('/products', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const result = await db.query(
    `SELECT ${fields} FROM products ORDER BY name, id LIMIT $1 OFFSET $2`, [limit, offset]
  );
  res.json(result.rows);
});

shop.post('/products', authenticated, requireRole('admin'), async (req, res) => {
  const { name, price_kopecks, currency, stock } = product.parse(req.body);
  const result = await db.query(
    `INSERT INTO products(name, price_kopecks, currency, stock) VALUES ($1,$2,$3,$4) RETURNING ${fields}`,
    [name, price_kopecks, currency, stock]
  );
  res.status(201).json(result.rows[0]);
});

shop.patch('/products/:id', authenticated, requireRole('admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const data = product.partial().refine(value => Object.keys(value).length > 0).parse(req.body);
  const result = await db.query(
    `UPDATE products SET name = coalesce($2,name), price_kopecks = coalesce($3,price_kopecks),
     stock = coalesce($4,stock), currency = coalesce($5,currency) WHERE id = $1 RETURNING ${fields}`,
    [id, data.name, data.price_kopecks, data.stock, data.currency]
  );
  if (!result.rowCount) throw new HttpError(404, 'Товар не найден');
  res.json(result.rows[0]);
});

export const cart = Router();
cart.use(authenticated, requireRole('customer'));

// Общая блокировка для всех изменений корзины и оформления заказа.
export async function lockCart(client: PoolClient, userId: string) {
  await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
}

cart.get('/', async (_req, res) => {
  const result = await db.query(
    `SELECT c.product_id, p.name, p.price_kopecks, p.currency, c.quantity, to_json(p.stock) AS stock
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`, [res.locals.user.id]
  );
  res.json(result.rows);
});

cart.put('/items/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { quantity } = z.object({ quantity: z.number().int().min(1).max(10000) }).strict().parse(req.body);
  const userId = res.locals.user.id;
  await transaction(async client => {
    await lockCart(client, userId);
    const { rows: [item] } = await client.query('SELECT stock FROM products WHERE id = $1', [id]);
    if (!item) throw new HttpError(404, 'Товар не найден');
    if (Number(item.stock) < quantity) throw new HttpError(409, 'Недостаточно товара');
    await client.query(
      `INSERT INTO cart_items(user_id, product_id, quantity) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, id, quantity]
    );
  });
  res.sendStatus(204);
});

cart.delete('/items/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const userId = res.locals.user.id;
  await transaction(async client => {
    await lockCart(client, userId);
    await client.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, id]);
  });
  res.sendStatus(204);
});
