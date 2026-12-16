import { collectPayment, refundPayment, decimalAmount } from './payments';
import { Router } from 'express';
import { PoolClient } from 'pg';
import { db, transaction } from './db';
import { authenticate } from './auth';
import { HttpError, pathId, positiveInt } from './errors';

export const shop = Router();
shop.get('/products', async (_req, res) => {
  res.json((await db.query('SELECT id,name,price_kopecks,currency,stock FROM products ORDER BY id')).rows);
});
shop.use(authenticate);

async function lockCart(client: PoolClient, userId: number) {
  await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
}

shop.get('/cart', async (_req, res) => {
  const { rows } = await db.query(
    `SELECT c.product_id,p.name,p.price_kopecks,p.currency,p.stock,c.quantity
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

shop.post('/orders', async (req, res) => {
  const owner = res.locals.user.id;
  const promoCode = req.body?.promo_code ?? null;
  if (promoCode !== null && promoCode !== 'SALE20') throw new HttpError(400, 'Неизвестный промокод');
  const order = await transaction(async client => {
    await lockCart(client, owner);
    const { rows } = await client.query(
      `SELECT p.id,p.stock,p.currency,p.price_kopecks,c.quantity FROM products p JOIN cart_items c ON c.product_id=p.id
       WHERE c.user_id=$1 ORDER BY p.id FOR UPDATE OF p`, [owner]
    );
    if (!rows.length) throw new HttpError(409, 'Корзина пуста');
    const currency = rows[0].currency;
    let subtotal = 0n;
    for (const item of rows) {
      if (item.currency !== currency) throw new HttpError(409, 'В заказе могут быть товары только одной валюты');
      if (item.stock < item.quantity) throw new HttpError(409, 'Недостаточный остаток товара ' + item.id);
      subtotal += BigInt(item.price_kopecks) * BigInt(item.quantity);
    }
    const volumePercent = currency === 'RUB' && subtotal > 500_000n ? 10 : 0;
    const promoPercent = promoCode === 'SALE20' ? 20 : 0;
    const percent = Math.min(50, Math.max(volumePercent, promoPercent));
    const discount = subtotal * BigInt(percent) / 100n;
    const { rows: [created] } = await client.query(
      `INSERT INTO orders(user_id,currency,promo_code,subtotal_kopecks,discount_kopecks)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id,status,created_at,currency,assembly_started,promo_code,subtotal_kopecks,discount_kopecks,total_kopecks`,
      [owner, currency, promoCode, subtotal.toString(), discount.toString()]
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
    `SELECT o.id,o.user_id,o.status,o.created_at,o.assembly_started,o.cancellation_reason,
       o.currency,o.payment_ref,o.payment_method,o.refund_ref,o.refund_amount_kopecks,
       o.promo_code,o.subtotal_kopecks,o.discount_kopecks,o.total_kopecks,
       json_agg(json_build_object('product_id',i.product_id,'name',i.name,
         'price_kopecks',i.price_kopecks,'quantity',i.quantity) ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id=o.id
     WHERE o.user_id=$1 OR $2::boolean GROUP BY o.id ORDER BY o.id DESC`, [id, role === 'admin' || role === 'manager']
  );
  res.json(rows);
});

shop.get('/payments', async (_req, res) => {
  const { role } = res.locals.user;
  if (role !== 'support' && role !== 'admin') throw new HttpError(403, 'Нет доступа к журналу платежей');
  const { rows } = await db.query(
    `SELECT o.id AS order_id,o.payment_ref,o.payment_method,o.currency,
       o.total_kopecks AS amount_kopecks,
       o.refund_ref,o.refund_amount_kopecks,o.cancellation_reason AS refund_reason
     FROM orders o WHERE o.payment_ref IS NOT NULL ORDER BY o.id DESC`
  );
  res.json(rows);
});

async function lockOrder(client: PoolClient, orderId: number, owner: number, allowOtherOwners = false) {
  const { rows: [order] } = await client.query(
    `SELECT user_id,status,assembly_started,cancellation_reason,currency,total_kopecks,payment_ref,payment_method,refund_ref,refund_amount_kopecks
     FROM orders WHERE id=$1 AND (user_id=$2 OR $3::boolean) FOR UPDATE`, [orderId, owner, allowOtherOwners]
  );
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return order;
}

shop.post('/orders/:id/pay', async (req, res) => {
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user.id);
    if (order.status === 'paid' || order.status === 'delivered') {
      return { status: order.status, currency: order.currency, payment_method: order.payment_method, payment_ref: order.payment_ref };
    }
    if (order.status !== 'pending') throw new HttpError(409, 'Заказ отменён');
    const payment = collectPayment(req.body, { minorUnits: order.total_kopecks, currency: order.currency });
    await client.query(
      "UPDATE orders SET status='paid',payment_ref=$2,payment_method=$3 WHERE id=$1",
      [id, payment.payment_ref, payment.payment_method]
    );
    return { status: 'paid', ...payment };
  });
  res.json(result);
});

shop.post('/orders/:id/start-assembly', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user.id, true);
    if (order.status === 'cancelled' || order.status === 'delivered') {
      throw new HttpError(409, 'Сборка доступна только для открытого заказа');
    }
    if (!order.assembly_started) {
      await client.query('UPDATE orders SET assembly_started=true WHERE id=$1', [id]);
    }
    return { status: order.status, assembly_started: true };
  });
  res.json(result);
});

shop.post('/orders/:id/deliver', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const id = pathId(req.params.id);
  await transaction(async client => {
    const { rows: [order] } = await client.query('SELECT status FROM orders WHERE id=$1 FOR UPDATE', [id]);
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (order.status === 'delivered') return;
    if (order.status !== 'paid') throw new HttpError(409, 'Доставка доступна только для оплаченного заказа');
    await client.query("UPDATE orders SET status='delivered',assembly_started=true WHERE id=$1", [id]);
  });
  res.json({ status: 'delivered' });
});

shop.post('/orders/:id/cancel', async (req, res) => {
  const id = pathId(req.params.id);
  const actor = res.locals.user;
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, actor.id, actor.role === 'admin');
    if (order.status === 'cancelled') {
      return { status: order.status, currency: order.currency, refund_ref: order.refund_ref,
        refund_amount_kopecks: order.refund_amount_kopecks, cancellation_reason: order.cancellation_reason };
    }
    if (order.status === 'delivered') throw new HttpError(409, 'Доставленный заказ нельзя отменить');
    if (order.assembly_started) throw new HttpError(409, 'Сборка уже началась, отменить заказ нельзя');
    if (order.status === 'paid' && actor.role === 'support') throw new HttpError(403, 'Поддержке запрещено оформлять возврат');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason || reason.includes('\0')) throw new HttpError(400, 'Укажите текстовую причину отмены');

    let refund = null;
    if (order.status === 'paid') {
      refund = refundPayment(order.payment_method, order.payment_ref, { minorUnits: order.total_kopecks, currency: order.currency }, reason);
    }
    await client.query(
      `SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
       WHERE i.order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]
    );
    await client.query(
      `UPDATE products p SET stock=p.stock+i.quantity FROM order_items i
       WHERE i.order_id=$1 AND i.product_id=p.id`, [id]
    );
    const { rows: [cancelled] } = await client.query(
      `UPDATE orders SET status='cancelled',refund_ref=$2,refund_amount_kopecks=$3,cancellation_reason=$4 WHERE id=$1
       RETURNING status,currency,refund_ref,refund_amount_kopecks,cancellation_reason`,
      [id, refund?.refund_ref ?? null, refund?.refund_amount_kopecks ?? null, reason]
    );
    const message = refund
      ? `Заказ №${id} отменён. Возврат через ${order.payment_method}: ${decimalAmount(refund.refund_amount_kopecks)} ${order.currency}.`
      : `Заказ №${id} отменён.`;
    // Почтовая заглушка сохраняет отправленное письмо в транзакционном журнале.
    await client.query(
      `INSERT INTO cancellation_notifications(order_id,recipient_email,message)
       SELECT $1,email,$3 FROM users WHERE id=$2`, [id, order.user_id, `${message} Причина: ${reason}`]
    );
    return cancelled;
  });
  res.json(result);
});
