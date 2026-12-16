import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticated, requireRole } from './auth.js';
import { db, transaction } from './db.js';
import { charge } from './gateway.js';
import { HttpError, pagination, uuid } from './http.js';
import { lockCart } from './shop.js';

export const orders = Router();
orders.use(authenticated);
const customer = requireRole('customer');

const details = `SELECT o.id, o.user_id, o.status, to_json(o.total_kopecks) AS total_kopecks,
  o.created_at, o.payment_id,
  (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', i.name,
     'price_kopecks', i.price_kopecks, 'quantity', i.quantity) ORDER BY i.product_id)
   FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o`;

orders.get('/', async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE ($1::uuid IS NULL OR o.user_id = $1)
     ORDER BY o.created_at DESC, o.id DESC LIMIT $2 OFFSET $3`,
    [user.role === 'admin' ? null : user.id, limit, offset]
  );
  res.json(result.rows);
});

orders.get('/:id', async (req, res) => {
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE o.id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`,
    [uuid.parse(req.params.id), user.role === 'admin' ? null : user.id]
  );
  if (!result.rowCount) throw new HttpError(404, 'Заказ не найден');
  res.json(result.rows[0]);
});

async function readOrder(client: PoolClient, id: string) {
  return (await client.query(`${details} WHERE o.id = $1`, [id])).rows[0];
}

orders.post('/', customer, async (_req, res) => {
  const userId = res.locals.user.id;
  const order = await transaction(async client => {
    await lockCart(client, userId);
    // При оформлении и возврате всегда блокируем товары в порядке их UUID.
    const { rows } = await client.query(
      `SELECT p.id, p.price_kopecks, p.stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`, [userId]
    );
    if (!rows.length) throw new HttpError(409, 'Корзина пуста');
    let total = 0;
    for (const item of rows) {
      if (Number(item.stock) < item.quantity) {
        throw new HttpError(409, 'Недостаточно товара ' + item.id);
      }
      total += item.price_kopecks * item.quantity;
      if (!Number.isSafeInteger(total)) throw new HttpError(409, 'Превышена максимальная сумма заказа');
    }
    const { rows: [created] } = await client.query(
      'INSERT INTO orders(user_id, total_kopecks) VALUES ($1, $2) RETURNING id', [userId, total]
    );
    await client.query(
      `INSERT INTO order_items(order_id, product_id, name, price_kopecks, quantity)
       SELECT $1, p.id, p.name, p.price_kopecks, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.user_id = $2`,
      [created.id, userId]
    );
    await client.query(
      `UPDATE products p SET stock = p.stock - i.quantity FROM order_items i
       WHERE i.order_id = $1 AND p.id = i.product_id`, [created.id]
    );
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    return readOrder(client, created.id);
  });
  res.status(201).json(order);
});

async function lockPending(client: PoolClient, id: string, userId: string) {
  const { rows: [order] } = await client.query(
    'SELECT status, total_kopecks FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE',
    [id, userId]
  );
  if (!order) throw new HttpError(404, 'Заказ не найден');
  if (order.status !== 'pending') throw new HttpError(409, 'Заказ уже оплачен или отменён');
  return Number(order.total_kopecks);
}

orders.post('/:id/pay', customer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { card_token } = z.object({
    card_token: z.enum(['card_success', 'card_declined'])
  }).strict().parse(req.body);
  const order = await transaction(async client => {
    const amount = await lockPending(client, id, res.locals.user.id);
    const receipt = charge(id, amount, card_token);
    if (!receipt) throw new HttpError(402, 'Платёж отклонён');
    await client.query(
      "UPDATE orders SET status = 'paid', payment_id = $2 WHERE id = $1", [id, receipt.paymentId]
    );
    return readOrder(client, id);
  });
  res.json(order);
});

orders.post('/:id/cancel', customer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const order = await transaction(async client => {
    await lockPending(client, id, res.locals.user.id);
    await client.query(
      `SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
       WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p`, [id]
    );
    await client.query(
      `UPDATE products p SET stock = p.stock + i.quantity FROM order_items i
       WHERE i.order_id = $1 AND p.id = i.product_id`, [id]
    );
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [id]);
    return readOrder(client, id);
  });
  res.json(order);
});
