import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticated, requireRole, type User } from './auth.js';
import { db, transaction } from './db.js';
import { paymentRequest, processPayment, refundPayment } from './payments.js';
import { notifyCancellation } from './notifications.js';
import { HttpError, pagination, uuid } from './http.js';
import { lockCart } from './shop.js';

export const orders = Router();
orders.use(authenticated);
const customer = requireRole('customer');
const readOrders = requireRole('customer', 'manager', 'admin');

function ownerFilter(user: User) {
  return user.role === 'admin' || user.role === 'manager' ? null : user.id;
}

const details = `SELECT o.id, o.user_id, o.status, o.currency, to_json(o.total_kopecks) AS total_kopecks,
  o.created_at, o.assembly_started, o.cancellation_reason,
  o.payment_method, o.payment_id, o.refund_id, o.refunded_at,
  (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', i.name,
     'price_kopecks', i.price_kopecks, 'currency', o.currency, 'quantity', i.quantity) ORDER BY i.product_id)
   FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o`;

orders.get('/', readOrders, async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE ($1::uuid IS NULL OR o.user_id = $1)
     ORDER BY o.created_at DESC, o.id DESC LIMIT $2 OFFSET $3`,
    [ownerFilter(user), limit, offset]
  );
  res.json(result.rows);
});

orders.get('/:id', readOrders, async (req, res) => {
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE o.id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`,
    [uuid.parse(req.params.id), ownerFilter(user)]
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
      `SELECT p.id, p.price_kopecks, p.currency, p.stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`, [userId]
    );
    if (!rows.length) throw new HttpError(409, 'Корзина пуста');
    const currency = rows[0].currency;
    if (rows.some(item => item.currency !== currency)) {
      throw new HttpError(409, 'В одном заказе все товары должны быть в одной валюте');
    }
    let total = 0;
    for (const item of rows) {
      if (Number(item.stock) < item.quantity) {
        throw new HttpError(409, 'Недостаточно товара ' + item.id);
      }
      total += item.price_kopecks * item.quantity;
      if (!Number.isSafeInteger(total)) throw new HttpError(409, 'Превышена максимальная сумма заказа');
    }
    const { rows: [created] } = await client.query(
      'INSERT INTO orders(user_id, total_kopecks, currency) VALUES ($1, $2, $3) RETURNING id',
      [userId, total, currency]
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

async function lockOrder(client: PoolClient, id: string, actor: User) {
  const { rows: [order] } = await client.query(
    `SELECT status, assembly_started, total_kopecks, currency, payment_method, payment_id
     FROM orders WHERE id = $1 AND (user_id = $2 OR $3 = 'admin') FOR UPDATE`,
    [id, actor.id, actor.role]
  );
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return { ...order, money: { amountMinor: Number(order.total_kopecks), currency: order.currency } };
}

orders.post('/:id/pay', customer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const payment = paymentRequest.parse(req.body);
  const order = await transaction(async client => {
    const current = await lockOrder(client, id, res.locals.user);
    if (current.status !== 'pending') throw new HttpError(409, 'Заказ не ожидает оплаты');
    const paymentId = processPayment(id, current.money, payment);
    if (!paymentId) throw new HttpError(402, 'Платёж отклонён');
    await client.query(
      "UPDATE orders SET status = 'paid', payment_id = $2, payment_method = $3 WHERE id = $1",
      [id, paymentId, payment.method]
    );
    return readOrder(client, id);
  });
  res.json(order);
});

orders.post('/:id/start-assembly', requireRole('admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const order = await transaction(async client => {
    const { rows: [current] } = await client.query(
      'SELECT status, assembly_started FROM orders WHERE id = $1 FOR UPDATE', [id]
    );
    if (!current) throw new HttpError(404, 'Заказ не найден');
    if (current.status !== 'pending' && current.status !== 'paid') {
      throw new HttpError(409, 'Нельзя начать сборку отменённого или доставленного заказа');
    }
    if (current.assembly_started) throw new HttpError(409, 'Сборка уже начата');
    await client.query('UPDATE orders SET assembly_started = true WHERE id = $1', [id]);
    return readOrder(client, id);
  });
  res.json(order);
});

orders.post('/:id/deliver', requireRole('admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const order = await transaction(async client => {
    const { rows: [current] } = await client.query(
      'SELECT status FROM orders WHERE id = $1 FOR UPDATE', [id]
    );
    if (!current) throw new HttpError(404, 'Заказ не найден');
    if (current.status !== 'paid') throw new HttpError(409, 'Доставить можно только оплаченный заказ');
    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [id]);
    return readOrder(client, id);
  });
  res.json(order);
});

const cancellation = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

orders.post('/:id/cancel', requireRole('customer', 'admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { reason } = cancellation.parse(req.body);
  const order = await transaction(async client => {
    const current = await lockOrder(client, id, res.locals.user);
    if (current.status === 'delivered') throw new HttpError(409, 'Заказ уже доставлен');
    if (current.assembly_started) throw new HttpError(409, 'Сборка уже начата, отмена невозможна');
    if (current.status !== 'pending' && current.status !== 'paid') {
      throw new HttpError(409, 'Заказ уже отменён');
    }
    await client.query(
      `SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
       WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p`, [id]
    );
    await client.query(
      `UPDATE products p SET stock = p.stock + i.quantity FROM order_items i
       WHERE i.order_id = $1 AND p.id = i.product_id`, [id]
    );
    const refundId = current.status === 'paid'
      ? refundPayment(current.payment_method, current.payment_id, current.money, reason)
      : null;
    await client.query(
      `UPDATE orders SET status = 'cancelled', refund_id = $2, cancellation_reason = $3,
       refunded_at = CASE WHEN $2::text IS NOT NULL THEN clock_timestamp() END
      WHERE id = $1`, [id, refundId, reason]
    );
    return readOrder(client, id);
  });
  notifyCancellation(order);
  res.json(order);
});
