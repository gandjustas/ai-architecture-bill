import { checkOrderMinimum, collectPayment, Currency, decimalAmount } from './payments';
import { distributeRefund, returnItems } from './returns';
import { Router } from 'express';
import { PoolClient } from 'pg';
import { db, transaction } from './db';
import { authenticate } from './auth';
import { HttpError, pathId, positiveInt } from './errors';
import { deliveryAddress } from './regions';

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
  const address = deliveryAddress(req.body?.delivery_address);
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
      `INSERT INTO orders(user_id,currency,promo_code,subtotal_kopecks,discount_kopecks,delivery_address)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id,status,created_at,currency,assembly_started,promo_code,subtotal_kopecks,discount_kopecks,total_kopecks,
         delivery_address,delivery_region`,
      [owner, currency, promoCode, subtotal.toString(), discount.toString(), address]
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

type Actor = { id: number; role: string; region: string | null };

// $1 ограничивает владельца, $2 включает обязательную проверку региона даже при неизвестном регионе сотрудника.
const visibleOrder = '($1::integer IS NULL OR o.user_id=$1) AND (NOT $2::boolean OR o.delivery_region=$3)';

function orderScope(actor: Actor, ownOnly = false) {
  const regionalStaff = actor.role === 'manager' || actor.role === 'admin';
  return [regionalStaff && !ownOnly ? null : actor.id, regionalStaff || actor.role === 'support', actor.region];
}

shop.get('/orders', async (_req, res) => {
  const { rows } = await db.query(
    `SELECT o.id,o.user_id,o.status,o.created_at,o.assembly_started,o.cancellation_reason,o.delivery_address,o.delivery_region,
       o.currency,s.payment_ref,s.payment_method,s.refund_ref,s.refund_amount_kopecks,
       coalesce(s.payments,'[]'::jsonb) AS payments,coalesce(s.paid_kopecks,0) AS paid_kopecks,
       CASE WHEN o.status='cancelled' THEN 0 ELSE o.total_kopecks-coalesce(s.paid_kopecks,0) END AS remaining_kopecks,
       o.promo_code,o.subtotal_kopecks,o.discount_kopecks,o.total_kopecks,
       json_agg(json_build_object('product_id',i.product_id,'name',i.name,
         'price_kopecks',i.price_kopecks,'quantity',i.quantity,'returned_quantity',i.returned_quantity) ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id=o.id
     LEFT JOIN order_payment_summary s ON s.order_id=o.id
     WHERE ${visibleOrder}
     GROUP BY o.id,s.payment_ref,s.payment_method,s.refund_ref,s.refund_amount_kopecks,s.payments,s.paid_kopecks
     ORDER BY o.id DESC`, orderScope(res.locals.user)
  );
  res.json(rows);
});

shop.get('/payments', async (_req, res) => {
  const { role } = res.locals.user;
  if (role !== 'support' && role !== 'admin') throw new HttpError(403, 'Нет доступа к журналу платежей');
  const { rows } = await db.query(
    `SELECT p.order_id,p.payment_ref,p.payment_method,o.currency,p.amount_kopecks,p.refund_ref,
       p.refund_amount_kopecks,coalesce(p.refunds,'[]'::jsonb) AS refunds,
       o.cancellation_reason AS refund_reason
     FROM payment_details p JOIN orders o ON o.id=p.order_id WHERE o.delivery_region=$1 ORDER BY p.id DESC`,
    [res.locals.user.region]
  );
  res.json(rows);
});

async function lockOrder(client: PoolClient, orderId: number, actor: Actor, ownOnly = false) {
  const { rows: [order] } = await client.query<{
    user_id: number; status: string; assembly_started: boolean; currency: Currency;
    subtotal_kopecks: string; total_kopecks: string;
  }>(
    `SELECT user_id,status,assembly_started,currency,subtotal_kopecks,total_kopecks
     FROM orders o WHERE o.id=$4 AND ${visibleOrder} FOR UPDATE`, [...orderScope(actor, ownOnly), orderId]
  );
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return order;
}

function installmentAmount(value: unknown): bigint {
  if ((typeof value !== 'number' || !Number.isSafeInteger(value)) &&
      (typeof value !== 'string' || !/^\d+$/.test(value))) {
    throw new HttpError(400, 'Укажите целую сумму платежа в минимальных единицах валюты');
  }
  const amount = BigInt(value);
  if (amount <= 0n) throw new HttpError(400, 'Сумма платежа должна быть положительной');
  return amount;
}

shop.post('/orders/:id/pay', async (req, res) => {
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user, true);
    if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён');
    const key = req.get('Idempotency-Key');
    if (key !== undefined && (!key.trim() || key.length > 200)) throw new HttpError(400, 'Некорректный Idempotency-Key');
    const requested = req.body?.amount_kopecks === undefined ? undefined : installmentAmount(req.body.amount_kopecks);
    const { rows: previous } = await client.query(
      'SELECT payment_ref,payment_method,amount_kopecks,request_key FROM payments WHERE order_id=$1 ORDER BY id', [id]
    );
    const paid = previous.reduce<bigint>((sum, p) => sum + BigInt(p.amount_kopecks), 0n);
    const remaining = BigInt(order.total_kopecks) - paid;
    const prior = key === undefined ? undefined : previous.find(p => p.request_key === key);
    const legacyRetry = requested === undefined && key === undefined && remaining === 0n;
    const receipt = prior ?? (legacyRetry ? previous[previous.length - 1] : undefined);
    if (receipt) {
      if (prior && ((requested !== undefined && requested !== BigInt(prior.amount_kopecks)) ||
          (req.body?.payment_method ?? 'card') !== prior.payment_method)) {
        throw new HttpError(409, 'Ключ уже использован для другого платежа');
      }
      return { status: order.status, currency: order.currency, payment_ref: receipt.payment_ref,
        payment_method: receipt.payment_method, amount_kopecks: receipt.amount_kopecks,
        paid_kopecks: paid.toString(), remaining_kopecks: remaining.toString() };
    }
    checkOrderMinimum({ minorUnits: order.total_kopecks, currency: order.currency });
    const amount = requested ?? remaining;
    if (amount <= 0n || amount > remaining) throw new HttpError(409, 'Платёж превышает остаток к оплате');
    const payment = collectPayment(req.body, { minorUnits: amount.toString(), currency: order.currency });
    await client.query(
      'INSERT INTO payments(order_id,payment_ref,payment_method,amount_kopecks,request_key) VALUES ($1,$2,$3,$4,$5)',
      [id, payment.payment_ref, payment.payment_method, amount.toString(), key ?? null]
    );
    const status = amount === remaining ? 'paid' : 'pending';
    if (status === 'paid') await client.query("UPDATE orders SET status='paid' WHERE id=$1", [id]);
    return { status, ...payment, amount_kopecks: amount.toString(), paid_kopecks: (paid + amount).toString(),
      remaining_kopecks: (remaining - amount).toString() };
  });
  res.json(result);
});

shop.post('/orders/:id/start-assembly', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user);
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
    const order = await lockOrder(client, id, res.locals.user);
    if (order.status === 'delivered') return;
    if (order.status !== 'paid') throw new HttpError(409, 'Доставка доступна только для оплаченного заказа');
    await client.query("UPDATE orders SET status='delivered',assembly_started=true WHERE id=$1", [id]);
  });
  res.json({ status: 'delivered' });
});

async function cancellationReceipt(client: PoolClient, id: number) {
  const { rows: [receipt] } = await client.query(
    `SELECT o.status,o.currency,o.cancellation_reason,s.refund_ref,s.refund_amount_kopecks,
       coalesce(s.payments,'[]'::jsonb) AS payments
     FROM orders o LEFT JOIN order_payment_summary s ON s.order_id=o.id WHERE o.id=$1`, [id]
  );
  return receipt;
}

shop.post('/orders/:id/refunds', async (req, res) => {
  const actor = res.locals.user;
  if (actor.role !== 'manager' && actor.role !== 'admin') throw new HttpError(403, 'Требуются права менеджера или администратора');
  const id = pathId(req.params.id);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, actor);
    return returnItems(client, id, order, req.body, req.get('Idempotency-Key'));
  });
  res.json(result);
});

shop.post('/orders/:id/cancel', async (req, res) => {
  const id = pathId(req.params.id);
  const actor = res.locals.user;
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, actor);
    if (order.status === 'cancelled') return cancellationReceipt(client, id);
    if (order.status === 'delivered') throw new HttpError(409, 'Доставленный заказ нельзя отменить');
    if (order.assembly_started) throw new HttpError(409, 'Сборка уже началась, отменить заказ нельзя');
    if (actor.role === 'support') {
      const payments = await client.query('SELECT 1 FROM payments WHERE order_id=$1 LIMIT 1', [id]);
      if (payments.rowCount) throw new HttpError(403, 'Поддержке запрещено оформлять возврат');
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason || reason.includes('\0')) throw new HttpError(400, 'Укажите текстовую причину отмены');

    const refundedNow = await distributeRefund(client, id, order.currency, reason, null, null);
    await client.query(
      `SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
       WHERE i.order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]
    );
    await client.query(
      `UPDATE products p SET stock=p.stock+(i.quantity-i.returned_quantity) FROM order_items i
       WHERE i.order_id=$1 AND i.product_id=p.id`, [id]
    );
    await client.query('UPDATE order_items SET returned_quantity=quantity WHERE order_id=$1', [id]);
    await client.query("UPDATE orders SET status='cancelled',cancellation_reason=$2 WHERE id=$1", [id, reason]);
    const cancelled = await cancellationReceipt(client, id);
    const message = refundedNow !== '0'
      ? `Заказ №${id} отменён. Сумма возврата: ${decimalAmount(refundedNow)} ${order.currency}.`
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
