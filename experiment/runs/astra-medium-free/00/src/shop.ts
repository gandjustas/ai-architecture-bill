import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { PoolClient } from 'pg';
import { db, transaction } from './db';
import { authenticate } from './auth';
import { HttpError, pathId, positiveInt } from './errors';

export const shop = Router();
shop.get('/products', async (_req, res) => {
  res.json((await db.query('SELECT id,name,price_kopecks,stock FROM products ORDER BY id')).rows);
});
shop.use(authenticate);

async function lockCart(client: PoolClient, userId: number) {
  await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
}

shop.get('/cart', async (_req, res) => {
  const { rows } = await db.query(
    `SELECT c.product_id,p.name,p.price_kopecks,p.stock,c.quantity
     FROM cart_items c JOIN products p ON p.id=c.product_id WHERE c.user_id=$1 ORDER BY p.id`,
    [res.locals.user.id]
  );
  res.json(rows);
});

shop.put('/cart/:id', async (req, res) => {
  const product = pathId(req.params.id);
  const quantity = positiveInt(req.body?.quantity);
  const owner = res.locals.user.id;
  await transaction(async client => {
    await lockCart(client, owner);
    const { rows: [item] } = await client.query('SELECT stock FROM products WHERE id=$1', [product]);
    if (!item) throw new HttpError(404, 'Товар не найден');
    if (item.stock < quantity) throw new HttpError(409, 'Недостаточно товара');
    await client.query(
      `INSERT INTO cart_items(user_id,product_id,quantity) VALUES ($1,$2,$3)
       ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity`, [owner, product, quantity]
    );
  });
  res.sendStatus(204);
});

shop.delete('/cart/:id', async (req, res) => {
  const product = pathId(req.params.id);
  const owner = res.locals.user.id;
  await transaction(async client => {
    await lockCart(client, owner);
    await client.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [owner, product]);
  });
  res.sendStatus(204);
});

shop.post('/orders', async (_req, res) => {
  const owner = res.locals.user.id;
  const order = await transaction(async client => {
    await lockCart(client, owner);
    const { rows } = await client.query(
      `SELECT p.id,p.stock,c.quantity FROM products p JOIN cart_items c ON c.product_id=p.id
       WHERE c.user_id=$1 ORDER BY p.id FOR UPDATE OF p`, [owner]
    );
    if (!rows.length) throw new HttpError(409, 'Корзина пуста');
    for (const item of rows) {
      if (item.stock < item.quantity) throw new HttpError(409, 'Недостаточный остаток товара ' + item.id);
    }
    const { rows: [created] } = await client.query(
      'INSERT INTO orders(user_id) VALUES ($1) RETURNING id,status,created_at', [owner]
    );
    await client.query(
      `INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity)
       SELECT $2,p.id,p.name,p.price_kopecks,c.quantity FROM cart_items c
       JOIN products p ON p.id=c.product_id WHERE c.user_id=$1`, [owner, created.id]
    );
    await client.query(
      `UPDATE products p SET stock=p.stock-c.quantity FROM cart_items c
       WHERE c.user_id=$1 AND c.product_id=p.id`, [owner]
    );
    await client.query('DELETE FROM cart_items WHERE user_id=$1', [owner]);
    return created;
  });
  res.status(201).json(order);
});

shop.get('/orders', async (_req, res) => {
  const { id, role } = res.locals.user;
  const { rows } = await db.query(
    `SELECT o.id,o.user_id,o.status,o.created_at,o.payment_ref,
       sum(i.price_kopecks::numeric*i.quantity)::text AS total_kopecks,
       json_agg(json_build_object('product_id',i.product_id,'name',i.name,
         'price_kopecks',i.price_kopecks,'quantity',i.quantity) ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id=o.id
     WHERE o.user_id=$1 OR $2::boolean GROUP BY o.id ORDER BY o.id DESC`, [id, role === 'admin']
  );
  res.json(rows);
});

async function lockOrder(client: PoolClient, orderId: number, owner: number) {
  const { rows: [order] } = await client.query(
    'SELECT status,payment_ref FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE', [orderId, owner]
  );
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return order;
}

function chargeTestCard(token: unknown) {
  if (token === 'card_declined') throw new HttpError(402, 'Банк отклонил платёж');
  if (token !== 'card_ok') throw new HttpError(400, 'Неизвестный тестовый токен карты');
  return randomUUID();
}

shop.post('/orders/:id/pay', async (req, res) => {
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user.id);
    if (order.status === 'paid') return order;
    if (order.status !== 'pending') throw new HttpError(409, 'Заказ отменён');
    const ref = chargeTestCard(req.body?.card_token);
    await client.query("UPDATE orders SET status='paid',payment_ref=$2 WHERE id=$1", [id, ref]);
    return { status: 'paid', payment_ref: ref };
  });
  res.json(result);
});

shop.post('/orders/:id/cancel', async (req, res) => {
  const id = pathId(req.params.id);
  await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user.id);
    if (order.status === 'cancelled') return;
    if (order.status !== 'pending') throw new HttpError(409, 'Заказ уже оплачен');
    await client.query(
      `SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
       WHERE i.order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]
    );
    await client.query(
      `UPDATE products p SET stock=p.stock+i.quantity FROM order_items i
       WHERE i.order_id=$1 AND i.product_id=p.id`, [id]
    );
    await client.query("UPDATE orders SET status='cancelled' WHERE id=$1", [id]);
  });
  res.json({ status: 'cancelled' });
});
