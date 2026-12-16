import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticated, requireRole, type User } from './auth.js';
import { db, transaction } from './db.js';
import { installment, paymentRequest, processPayment } from './payments.js';
import { reason as cancellationReason, refundRequest, returnItems } from './refunds.js';
import { notifyCancellation } from './notifications.js';
import { calculatePrice, checkoutRequest } from './pricing.js';
import { HttpError, pagination, uuid } from './http.js';
import { lockCart } from './shop.js';

export const orders = Router();
orders.use(authenticated);
const customer = requireRole('customer');
const readOrders = requireRole('customer', 'manager', 'admin');

// Один и тот же фильтр для списков, просмотра и блокировки перед изменениями.
const visibleOrder = '(o.user_id = $1::uuid OR o.delivery_region = $2::text)';

function orderScope(user: User) {
  if (user.role === 'customer') return [user.id, null];
  if (user.role === 'admin' || user.role === 'manager') return [null, user.region];
  throw new HttpError(403, 'Недостаточно прав');
}

const details = `SELECT o.id, o.user_id, o.status, o.currency, to_json(o.total_kopecks) AS total_kopecks,
  o.delivery_address, o.delivery_region,
  to_json(o.subtotal_kopecks) AS subtotal_kopecks, to_json(o.discount_kopecks) AS discount_kopecks,
  o.promo_code, o.created_at, o.assembly_started, o.cancellation_reason,
  p.payments, to_json(p.gross - p.refunded) AS paid_kopecks,
  to_json(p.refunded) AS refunded_kopecks,
  to_json(CASE WHEN o.status = 'cancelled' THEN 0 ELSE o.total_kopecks - p.gross END) AS remaining_kopecks,
  (SELECT coalesce(json_agg(json_build_object('id', r.id, 'kind', r.kind, 'reason', r.reason,
    'amount_kopecks', r.amount_kopecks, 'items', r.items, 'created_at', r.created_at)
    ORDER BY r.created_at, r.id), '[]'::json) FROM order_refunds r WHERE r.order_id = o.id) AS refunds,
  CASE WHEN p.n = 1 THEN p.payments->0->>'payment_method' END AS payment_method,
  CASE WHEN p.n = 1 THEN p.payments->0->>'payment_id' END AS payment_id,
  CASE WHEN p.n = 1 THEN p.payments->0->>'refund_id' END AS refund_id,
  CASE WHEN p.n = 1 THEN p.payments->0->>'refunded_at' END AS refunded_at,
  (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', i.name,
     'price_kopecks', i.price_kopecks, 'currency', o.currency, 'quantity', i.quantity,
     'returned_quantity', i.returned_quantity) ORDER BY i.product_id)
   FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o
  CROSS JOIN LATERAL (
    SELECT count(*) AS n,
      coalesce(sum(t.amount_kopecks), 0) AS gross, coalesce(sum(t.refunded_kopecks), 0) AS refunded,
      coalesce(json_agg(json_build_object(
        'payment_id', t.payment_id, 'payment_method', t.payment_method,
        'amount_kopecks', t.amount_kopecks, 'currency', o.currency, 'paid_at', t.paid_at,
        'refund_id', t.refund_id, 'refunded_at', t.refunded_at,
        'refunded_kopecks', t.refunded_kopecks, 'refunds', t.refunds
      ) ORDER BY t.paid_at NULLS FIRST, t.payment_id), '[]'::json) AS payments
    FROM payment_balances t WHERE t.order_id = o.id
  ) p`;

orders.get('/', readOrders, async (req, res) => {
  const { limit, offset } = pagination.parse(req.query);
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE ${visibleOrder}
     ORDER BY o.created_at DESC, o.id DESC LIMIT $3 OFFSET $4`,
    [...orderScope(user), limit, offset]
  );
  res.json(result.rows);
});

orders.get('/:id', readOrders, async (req, res) => {
  const user = res.locals.user;
  const result = await db.query(
    `${details} WHERE ${visibleOrder} AND o.id = $3`,
    [...orderScope(user), uuid.parse(req.params.id)]
  );
  if (!result.rowCount) throw new HttpError(404, 'Заказ не найден');
  res.json(result.rows[0]);
});

async function readOrder(client: PoolClient, id: string) {
  return (await client.query(`${details} WHERE o.id = $1`, [id])).rows[0];
}

orders.post('/', customer, async (req, res) => {
  const { promo_code, delivery_address } = checkoutRequest.parse(req.body);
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
    let subtotal = 0;
    for (const item of rows) {
      if (Number(item.stock) < item.quantity) {
        throw new HttpError(409, 'Недостаточно товара ' + item.id);
      }
      subtotal += item.price_kopecks * item.quantity;
      if (!Number.isSafeInteger(subtotal)) throw new HttpError(409, 'Превышена максимальная сумма заказа');
    }
    const price = calculatePrice({ amountMinor: subtotal, currency }, promo_code);
    const { rows: [created] } = await client.query(
      `INSERT INTO orders(user_id, currency, subtotal_kopecks, discount_kopecks, total_kopecks,
                          promo_code, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [userId, currency, price.subtotal_kopecks, price.discount_kopecks, price.total_kopecks,
        price.promo_code, delivery_address]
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
    `SELECT status, assembly_started, subtotal_kopecks, total_kopecks, currency
     FROM orders o WHERE ${visibleOrder} AND o.id = $3 FOR UPDATE`,
    [...orderScope(actor), id]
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
    // Отдельный запрос после получения блокировки видит платежи предыдущей транзакции.
    const { rows: [balance] } = await client.query(
      'SELECT coalesce(sum(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1',
      [id]
    );
    const paid = Number(balance.paid);
    const money = installment(current.money, paid, payment.amount_kopecks);
    const paymentId = processPayment(id, money, payment);
    if (!paymentId) throw new HttpError(402, 'Платёж отклонён');
    await client.query(
      `INSERT INTO payments(order_id, payment_id, payment_method, amount_kopecks)
       VALUES ($1, $2, $3, $4)`,
      [id, paymentId, payment.method, money.amountMinor]
    );
    if (paid + money.amountMinor >= current.money.amountMinor) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [id]);
    }
    return readOrder(client, id);
  });
  res.json(order);
});

orders.post('/:id/start-assembly', requireRole('admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const order = await transaction(async client => {
    const current = await lockOrder(client, id, res.locals.user);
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
    const current = await lockOrder(client, id, res.locals.user);
    if (current.status !== 'paid') throw new HttpError(409, 'Доставить можно только оплаченный заказ');
    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [id]);
    return readOrder(client, id);
  });
  res.json(order);
});

orders.post('/:id/refunds', requireRole('manager', 'admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { reason, items } = refundRequest.parse(req.body);
  const order = await transaction(async client => {
    const current = await lockOrder(client, id, res.locals.user);
    if (current.status === 'cancelled') throw new HttpError(409, 'Заказ уже отменён');
    await returnItems(client, id, current, reason, items);
    return readOrder(client, id);
  });
  res.status(201).json(order);
});

const cancellation = z.object({ reason: cancellationReason }).strict();

orders.post('/:id/cancel', requireRole('customer', 'manager', 'admin'), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { reason } = cancellation.parse(req.body);
  const { order, operationId } = await transaction(async client => {
    const current = await lockOrder(client, id, res.locals.user);
    if (current.status === 'delivered') throw new HttpError(409, 'Заказ уже доставлен');
    if (current.assembly_started) throw new HttpError(409, 'Сборка уже начата, отмена невозможна');
    if (current.status !== 'pending' && current.status !== 'paid') {
      throw new HttpError(409, 'Заказ уже отменён');
    }
    const operationId = await returnItems(client, id, current, reason);
    await client.query(
      "UPDATE orders SET status = 'cancelled', cancellation_reason = $2 WHERE id = $1", [id, reason]
    );
    return { order: await readOrder(client, id), operationId };
  });
  notifyCancellation(order, operationId);
  res.json(order);
});
