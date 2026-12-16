import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import { transaction } from './db.js';
import { isCurrency, type Currency } from './money.js';
import { approvePayPalOrder, capturePayPalOrder, createPayPalOrder, refundPayPalPayment } from './paypal.js';
import { normalizeRegion } from './region.js';
import type { Role } from './roles.js';

type User = { id: number; email: string; role: Role; region: string | null };
type Price = { priceMinor: number; currency: Currency };
type Product = Price & { id: number; name: string; stock: number };
type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'delivered';

declare global {
  namespace Express {
    interface Locals {
      user: User;
    }
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const productFields = 'id, name, price_minor AS "priceMinor", currency, stock';
const minimumPaymentMinor: Record<Currency, number> = { RUB: 10000, USD: 200, EUR: 200 };
const orderAccess = `(($1 = 'customer' AND o.user_id = $2)
  OR ($1 IN ('manager', 'admin') AND o.delivery_region = $3))`;

function withLegacyPrice<T extends Price>(item: T) {
  return item.currency === 'RUB' ? { ...item, priceKopecks: item.priceMinor } : item;
}

function deriveKey(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

function isInteger(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 2147483647;
}

function parseId(value: string | string[]) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new HttpError(400, 'Invalid ID');
  const id = Number(value);
  if (!isInteger(id, 1)) throw new HttpError(400, 'Invalid ID');
  return id;
}

function credentials(body: { email?: unknown; password?: unknown } = {}) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const { password } = body;
  if (email.length > 254 || email.includes('\0') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'Valid email and password of 8 to 128 characters required');
  }
  return { email, password };
}

function requireRole(...allowed: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!allowed.includes(res.locals.user.role)) throw new HttpError(403, 'Forbidden');
    next();
  };
}

async function readOrders(db: Pool | PoolClient, user: User, id?: number) {
  const { rows } = await db.query(
    `SELECT o.id, o.user_id AS "userId", o.status, o.total_minor AS "totalMinor", o.currency,
            o.total_minor + o.discount_minor AS "subtotalMinor", o.discount_minor AS "discountMinor",
            o.promo_code AS "promoCode",
            o.delivery_region AS "deliveryRegion",
            CASE WHEN o.delivery_address IS NOT NULL
              THEN json_build_object('region', o.delivery_region, 'address', o.delivery_address)
            END AS "deliveryAddress",
            o.created_at AS "createdAt", o.assembly_started AS "assemblyStarted",
            COALESCE((SELECT sum(p.amount_minor) FROM order_payments p
              WHERE p.order_id = o.id AND p.status = 'COMPLETED'), 0) AS "paidMinor",
            (SELECT json_agg(json_build_object(
               'productId', i.product_id, 'name', i.name, 'priceMinor', i.price_minor,
               'quantity', i.quantity, 'returnedQuantity', i.returned_quantity, 'currency', o.currency
             ) ORDER BY i.product_id)
             FROM order_items i WHERE i.order_id = o.id) AS items,
            (SELECT json_agg(json_build_object(
               'provider', r.provider, 'amountMinor', r.amount_minor, 'currency', r.currency, 'reason', r.reason
             ) ORDER BY r.provider, r.payment_id, r.id) FROM refunds r WHERE r.order_id = o.id) AS refunds
     FROM orders o
     WHERE ${orderAccess} AND ($4::integer IS NULL OR o.id = $4)
     ORDER BY o.id DESC`,
    [user.role, user.id, user.region, id ?? null]
  );
  return rows.map(({ refunds, items, ...row }) => {
    const totalMinor = Number(row.totalMinor);
    const paidMinor = Number(row.paidMinor);
    for (const refund of refunds ?? []) {
      if (refund.currency === 'RUB') refund.amountKopecks = refund.amountMinor;
    }
    return {
      ...row,
      totalMinor,
      paidMinor,
      remainingMinor: row.status === 'cancelled' ? 0 : totalMinor - paidMinor,
      subtotalMinor: Number(row.subtotalMinor),
      discountMinor: Number(row.discountMinor),
      items: items?.map(withLegacyPrice) ?? null,
      ...(row.currency === 'RUB' ? { totalKopecks: totalMinor } : {}),
      ...(refunds ? { refunds } : {}),
      ...(refunds?.length === 1 ? { refund: refunds[0] } : {})
    };
  });
}

async function lockCart(db: PoolClient, userId: number) {
  await db.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
}

async function lockOrder(db: PoolClient, orderId: number, user: User) {
  const { rows: [order] } = await db.query<{
    status: OrderStatus; totalMinor: string; discountMinor: string; currency: Currency; assemblyStarted: boolean;
  }>(
    `SELECT status, total_minor AS "totalMinor", discount_minor AS "discountMinor",
            currency, assembly_started AS "assemblyStarted"
     FROM orders o WHERE ${orderAccess} AND o.id = $4 FOR UPDATE`,
    [user.role, user.id, user.region, orderId]
  );
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

async function lockPayableOrder(db: PoolClient, user: User, orderId: number) {
  const order = await lockOrder(db, orderId, user);
  if (order.status !== 'pending') throw new HttpError(409, 'Order is no longer pending');
  const minimum = minimumPaymentMinor[order.currency];
  if (Number(order.totalMinor) < minimum) {
    throw new HttpError(409, `Order total must be at least ${minimum / 100} ${order.currency}`);
  }
  const { rows: [payment] } = await db.query<{ paid: string }>(
    `SELECT COALESCE(sum(amount_minor), 0) AS paid FROM order_payments
     WHERE order_id = $1 AND status = 'COMPLETED'`,
    [orderId]
  );
  return { currency: order.currency, remainingMinor: Number(order.totalMinor) - Number(payment.paid) };
}

function paymentAmount(value: unknown, remainingMinor: number) {
  const amount = value === undefined ? remainingMinor : value;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new HttpError(400, 'amountMinor must be a positive integer');
  }
  if (amount > remainingMinor) throw new HttpError(409, 'Payment exceeds the remaining order balance');
  return amount;
}

async function finishPayment(db: PoolClient, user: User, id: number, amountMinor: number, remainingMinor: number) {
  if (amountMinor === remainingMinor) await db.query("UPDATE orders SET status = 'paid' WHERE id = $1", [id]);
  const [order] = await readOrders(db, user, id);
  return order;
}

function parsePayPalOrderId(value: unknown) {
  if (typeof value !== 'string' || value.length !== 32 || !/^[0-9a-f]+$/.test(value)) {
    throw new HttpError(400, 'Valid paypalOrderId required');
  }
  return value;
}

async function chargeTestCard(db: PoolClient, orderId: number, cardNumber: unknown, amountMinor: number, currency: Currency) {
  if (cardNumber === '4000000000000002') throw new HttpError(402, 'Card declined');
  if (cardNumber !== '4242424242424242') throw new HttpError(400, 'Use a supported test card number');
  await db.query('INSERT INTO card_payments (order_id, amount_minor, currency) VALUES ($1, $2, $3)', [
    orderId, amountMinor, currency
  ]);
}

async function refundCardPayment(db: PoolClient, paymentId: string, amountMinor: number, reason: string | null) {
  const { rowCount } = await db.query(
    `INSERT INTO refunds (order_id, provider, payment_id, amount_minor, currency, reason)
     SELECT order_id, 'card', id::text, $2, currency, $3 FROM card_payments WHERE id = $1`,
    [paymentId, amountMinor, reason]
  );
  if (!rowCount) throw new Error('Card payment not found');
}

async function refundOrderPayments(db: PoolClient, orderId: number, reason: string | null, requestedMinor?: number) {
  const { rows } = await db.query<{ provider: 'card' | 'paypal'; payment_id: string; available: string }>(
    `SELECT p.provider, p.payment_id, p.amount_minor - COALESCE((
       SELECT sum(r.amount_minor) FROM refunds r WHERE r.provider = p.provider AND r.payment_id = p.payment_id
     ), 0) AS available
     FROM order_payments p WHERE p.order_id = $1 AND p.status = 'COMPLETED'
     ORDER BY p.provider, CASE WHEN p.provider = 'card' THEN p.payment_id::bigint END, p.payment_id`,
    [orderId]
  );
  const available = rows.reduce((total, payment) => total + Number(payment.available), 0);
  const refundMinor = requestedMinor ?? available;
  if (refundMinor > available) throw new HttpError(409, 'Refund exceeds the unrefunded payments');

  let remaining = refundMinor;
  for (const payment of rows) {
    if (!remaining) break;
    const amount = Math.min(remaining, Number(payment.available));
    if (amount <= 0) continue;
    const refund = payment.provider === 'card' ? refundCardPayment : refundPayPalPayment;
    await refund(db, payment.payment_id, amount, reason);
    remaining -= amount;
  }
  return refundMinor > 0;
}

function parseReturnItems(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw new HttpError(400, 'Returned items required');
  const items = new Map<number, number>();
  for (const item of value) {
    const { productId, quantity } = item ?? {};
    if (!isInteger(productId, 1) || !isInteger(quantity, 1) || items.has(productId)) {
      throw new HttpError(400, 'Each returned item needs a unique product ID and positive quantity');
    }
    items.set(productId, quantity);
  }
  return items;
}

async function returnAmount(
  db: PoolClient, orderId: number, items: Map<number, number>, total: bigint, discount: bigint
) {
  const { rows } = await db.query<{
    product_id: number; price_minor: number; quantity: number; returned_quantity: number;
  }>(
    'SELECT product_id, price_minor, quantity, returned_quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
    [orderId]
  );
  const subtotal = total + discount;
  // Round the cumulative net price at unit boundaries so split returns add up exactly.
  const netAt = (gross: bigint) => subtotal === 0n ? 0n : (gross * total + subtotal / 2n) / subtotal;
  let grossBeforeLine = 0n;
  let amount = 0n;
  let matched = 0;
  for (const line of rows) {
    const unitPrice = BigInt(line.price_minor);
    const quantity = items.get(line.product_id);
    if (quantity !== undefined) {
      matched++;
      if (quantity > line.quantity - line.returned_quantity) {
        throw new HttpError(409, 'Return exceeds the remaining quantity for an item');
      }
      const before = grossBeforeLine + unitPrice * BigInt(line.returned_quantity);
      amount += netAt(before + unitPrice * BigInt(quantity)) - netAt(before);
    }
    grossBeforeLine += unitPrice * BigInt(line.quantity);
  }
  if (matched !== items.size) throw new HttpError(400, 'Returned item is not in this order');
  return Number(amount);
}

async function restock(db: PoolClient, productIds: number[], quantities: number[]) {
  // Match checkout's product lock order.
  await db.query('SELECT id FROM products WHERE id = ANY($1::integer[]) ORDER BY id FOR NO KEY UPDATE', [productIds]);
  await db.query(
    `UPDATE products p SET stock = p.stock + i.quantity
     FROM unnest($1::integer[], $2::integer[]) AS i(product_id, quantity) WHERE p.id = i.product_id`,
    [productIds, quantities]
  );
}

async function sendCancellationNotice(db: PoolClient, orderId: number, refunded: boolean, reason: string) {
  const message = `Заказ №${orderId} отменён.${refunded ? ' Оплата возвращена.' : ''} Причина: ${reason}`;
  await db.query(
    `INSERT INTO cancellation_notifications (order_id, recipient, message)
     SELECT o.id, u.email, $2 FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1`,
    [orderId, message]
  );
}

export function createApp(pool: Pool) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  const authenticate: RequestHandler = async (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1];
    if (!token) throw new HttpError(401, 'Authentication required');
    const { rows: [user] } = await pool.query<User>(
      `SELECT u.id, u.email, u.role, u.region FROM users u JOIN sessions s ON s.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashToken(token)]
    );
    if (!user) throw new HttpError(401, 'Invalid or expired session');
    res.locals.user = user;
    next();
  };
  const customer = requireRole('customer');
  const admin = requireRole('admin');
  const orderReader = requireRole('customer', 'manager', 'admin');

  app.post('/auth/register', async (req, res) => {
    const { email, password } = credentials(req.body);
    const region = normalizeRegion(req.body?.region);
    if (!region) throw new HttpError(400, 'Valid region required');
    const salt = randomBytes(16).toString('hex');
    const key = await deriveKey(password, salt);
    const { rows: [user] } = await pool.query<User>(
      `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
      [email, `${salt}:${key.toString('hex')}`, region]
    );
    if (!user) throw new HttpError(409, 'Email already registered');
    res.status(201).json(user);
  });

  app.post('/auth/login', async (req, res) => {
    const { email, password } = credentials(req.body);
    const { rows: [row] } = await pool.query<User & { password_hash: string }>(
      'SELECT id, email, role, region, password_hash FROM users WHERE email = $1', [email]
    );
    const [salt, hash] = row?.password_hash.split(':') ?? ['0'.repeat(32), '0'.repeat(128)];
    const key = await deriveKey(password, salt);
    if (!timingSafeEqual(key, Buffer.from(hash, 'hex')) || !row) {
      throw new HttpError(401, 'Invalid email or password');
    }
    const token = randomBytes(32).toString('hex');
    await pool.query('INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)', [hashToken(token), row.id]);
    res.json({ token, user: { id: row.id, email: row.email, role: row.role, region: row.region } });
  });

  app.get('/products', async (_req, res) => {
    const { rows } = await pool.query(`SELECT ${productFields} FROM products ORDER BY id`);
    res.json(rows.map(withLegacyPrice));
  });

  app.post('/products', authenticate, admin, async (req, res) => {
    const { name, priceKopecks, priceMinor = priceKopecks, currency = 'RUB', stock } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 200 || name.includes('\0') ||
        !isCurrency(currency) || !isInteger(priceMinor, 0) || !isInteger(stock, 0) ||
        (priceKopecks !== undefined && (currency !== 'RUB' || priceKopecks !== priceMinor))) {
      throw new HttpError(400, 'Valid name, currency, integer priceMinor and integer stock required');
    }
    const { rows: [product] } = await pool.query(
      `INSERT INTO products (name, price_minor, currency, stock) VALUES ($1, $2, $3, $4) RETURNING ${productFields}`,
      [name.trim(), priceMinor, currency, stock]
    );
    res.status(201).json(withLegacyPrice(product));
  });

  app.get('/cart', authenticate, customer, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT p.id AS "productId", p.name, p.price_minor AS "priceMinor", p.currency, p.stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id`,
      [res.locals.user.id]
    );
    res.json(rows.map(withLegacyPrice));
  });

  app.put('/cart/items/:productId', authenticate, customer, async (req, res) => {
    const userId = res.locals.user.id;
    const productId = parseId(req.params.productId);
    const { quantity } = req.body ?? {};
    if (!isInteger(quantity, 1)) throw new HttpError(400, 'Positive integer quantity required');
    await transaction(pool, async (db) => {
      await lockCart(db, userId);
      const { rowCount } = await db.query('SELECT id FROM products WHERE id = $1', [productId]);
      if (!rowCount) throw new HttpError(404, 'Product not found');
      await db.query(
        `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [userId, productId, quantity]
      );
    });
    res.json({ productId, quantity });
  });

  app.delete('/cart/items/:productId', authenticate, customer, async (req, res) => {
    const userId = res.locals.user.id;
    const productId = parseId(req.params.productId);
    await transaction(pool, async (db) => {
      await lockCart(db, userId);
      await db.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
    });
    res.sendStatus(204);
  });

  app.post('/orders', authenticate, customer, async (req, res) => {
    const user = res.locals.user;
    const deliveryRegion = normalizeRegion(req.body?.deliveryAddress?.region);
    const rawAddress = req.body?.deliveryAddress?.address;
    const deliveryAddress = typeof rawAddress === 'string' ? rawAddress.trim() : '';
    if (!deliveryRegion || !deliveryAddress || deliveryAddress.includes('\0')) {
      throw new HttpError(400, 'Delivery address and region required');
    }
    const promoCode = req.body?.promoCode === 'SALE20' ? 'SALE20' : null;
    const order = await transaction(pool, async (db) => {
      await lockCart(db, user.id);
      const { rows: items } = await db.query<Product & { quantity: number }>(
        `SELECT p.id, p.name, p.price_minor AS "priceMinor", p.currency, p.stock, c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1 ORDER BY p.id FOR NO KEY UPDATE OF p`,
        [user.id]
      );
      if (!items.length) throw new HttpError(409, 'Cart is empty');
      const { currency } = items[0];
      if (items.some((item) => item.currency !== currency)) {
        throw new HttpError(409, 'All items in an order must have the same currency');
      }
      let subtotal = 0n;
      for (const item of items) {
        if (item.quantity > item.stock) throw new HttpError(409, `Insufficient stock for product ${item.id}`);
        subtotal += BigInt(item.priceMinor) * BigInt(item.quantity);
      }
      if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(409, 'Order total is too large');

      const volumePercent = currency === 'RUB' && subtotal > 500000n ? 10 : 0;
      const discountPercent = Math.max(volumePercent, promoCode ? 20 : 0);
      const roundedDiscount = (subtotal * BigInt(discountPercent) + 50n) / 100n;
      const maximumDiscount = subtotal / 2n;
      const discount = roundedDiscount > maximumDiscount ? maximumDiscount : roundedDiscount;

      const { rows: [{ id }] } = await db.query<{ id: number }>(
        `INSERT INTO orders (user_id, total_minor, currency, discount_minor, promo_code, delivery_region, delivery_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [user.id, (subtotal - discount).toString(), currency, discount.toString(), promoCode, deliveryRegion, deliveryAddress]
      );
      await db.query(
        `INSERT INTO order_items (order_id, product_id, name, price_minor, quantity)
         SELECT $1, p.id, p.name, p.price_minor, c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.user_id = $2`,
        [id, user.id]
      );
      await db.query(
        `UPDATE products p SET stock = p.stock - i.quantity
         FROM order_items i WHERE i.order_id = $1 AND p.id = i.product_id`,
        [id]
      );
      await db.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
      const [created] = await readOrders(db, user, id);
      return created;
    });
    res.status(201).json(order);
  });

  app.get('/orders', authenticate, orderReader, async (_req, res) => {
    res.json(await readOrders(pool, res.locals.user));
  });

  app.get('/orders/:id', authenticate, orderReader, async (req, res) => {
    const [order] = await readOrders(pool, res.locals.user, parseId(req.params.id));
    if (!order) throw new HttpError(404, 'Order not found');
    res.json(order);
  });

  app.get('/payments', authenticate, requireRole('admin', 'support'), async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT p.order_id AS "orderId", p.provider, p.amount_minor AS "amountMinor", p.currency,
              CASE WHEN r.amount > 0 AND r.amount = p.amount_minor THEN 'REFUNDED'
                   WHEN r.amount > 0 THEN 'PARTIALLY_REFUNDED'
                   ELSE p.status END AS status
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN LATERAL (
         SELECT sum(amount_minor) AS amount FROM refunds WHERE provider = p.provider AND payment_id = p.payment_id
       ) r ON true
       WHERE o.delivery_region = $1
       ORDER BY p.order_id DESC, p.provider, p.payment_id`,
      [res.locals.user.region]
    );
    res.json(rows.map((payment) => ({ ...payment, amountMinor: Number(payment.amountMinor) })));
  });

  app.post('/orders/:id/pay', authenticate, customer, async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const { method = 'card', cardNumber, amountMinor } = req.body ?? {};
    if (method === 'paypal') {
      const checkout = await transaction(pool, async (db) => {
        const { remainingMinor, currency } = await lockPayableOrder(db, user, id);
        return createPayPalOrder(db, id, paymentAmount(amountMinor, remainingMinor), currency);
      });
      res.json(checkout);
      return;
    }
    if (method !== 'card') throw new HttpError(400, 'Payment method must be card or paypal');
    const order = await transaction(pool, async (db) => {
      const { remainingMinor, currency } = await lockPayableOrder(db, user, id);
      const amount = paymentAmount(amountMinor, remainingMinor);
      await chargeTestCard(db, id, cardNumber, amount, currency);
      return finishPayment(db, user, id, amount, remainingMinor);
    });
    res.json(order);
  });

  app.post('/orders/:id/pay/paypal/approve', authenticate, customer, async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const paypalOrderId = parsePayPalOrderId(req.body?.paypalOrderId);
    const checkout = await transaction(pool, async (db) => {
      await lockPayableOrder(db, user, id);
      const approved = await approvePayPalOrder(db, id, paypalOrderId);
      if (!approved) throw new HttpError(404, 'PayPal order not found');
      return approved;
    });
    res.json(checkout);
  });

  app.post('/orders/:id/pay/paypal/capture', authenticate, customer, async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const paypalOrderId = parsePayPalOrderId(req.body?.paypalOrderId);
    const order = await transaction(pool, async (db) => {
      const { remainingMinor } = await lockPayableOrder(db, user, id);
      const amount = await capturePayPalOrder(db, id, paypalOrderId, remainingMinor);
      if (amount === undefined) {
        throw new HttpError(409, 'PayPal payment must be approved and fit the remaining order balance');
      }
      return finishPayment(db, user, id, amount, remainingMinor);
    });
    res.json(order);
  });

  app.post('/orders/:id/refunds', authenticate, requireRole('manager', 'admin'), async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const order = await transaction(pool, async (db) => {
      const current = await lockOrder(db, id, user);
      if (current.status === 'cancelled') throw new HttpError(409, 'Order is cancelled');
      const items = parseReturnItems(req.body?.items);
      const { reason } = req.body;
      if (reason !== undefined && (typeof reason !== 'string' || reason.includes('\0'))) {
        throw new HttpError(400, 'Refund reason must be text');
      }
      const amount = await returnAmount(db, id, items, BigInt(current.totalMinor), BigInt(current.discountMinor));
      await refundOrderPayments(db, id, reason?.trim() || null, amount);

      const productIds = [...items.keys()];
      const quantities = [...items.values()];
      await restock(db, productIds, quantities);
      await db.query(
        `UPDATE order_items o SET returned_quantity = o.returned_quantity + i.quantity
         FROM unnest($2::integer[], $3::integer[]) AS i(product_id, quantity)
         WHERE o.order_id = $1 AND o.product_id = i.product_id`,
        [id, productIds, quantities]
      );
      const [updated] = await readOrders(db, user, id);
      return updated;
    });
    res.json(order);
  });

  app.post('/orders/:id/cancel', authenticate, requireRole('customer', 'manager', 'admin'), async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const order = await transaction(pool, async (db) => {
      const current = await lockOrder(db, id, user);
      if (current.status === 'delivered' || current.status === 'cancelled') {
        throw new HttpError(409, 'Order cannot be cancelled');
      }
      if (current.assemblyStarted) throw new HttpError(409, 'Order assembly has already started');
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason || reason.includes('\0')) throw new HttpError(400, 'Cancellation reason required');
      const refunded = await refundOrderPayments(db, id, reason);
      const { rows: remaining } = await db.query<{ product_id: number; quantity: number }>(
        `SELECT product_id, quantity - returned_quantity AS quantity
         FROM order_items WHERE order_id = $1 AND quantity > returned_quantity`,
        [id]
      );
      await restock(db, remaining.map((item) => item.product_id), remaining.map((item) => item.quantity));
      await db.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [id]);
      await sendCancellationNotice(db, id, refunded, reason);
      const [cancelled] = await readOrders(db, user, id);
      return cancelled;
    });
    res.json(order);
  });

  app.post('/orders/:id/start-assembly', authenticate, admin, async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const order = await transaction(pool, async (db) => {
      const current = await lockOrder(db, id, user);
      if (current.status === 'delivered' || current.status === 'cancelled') {
        throw new HttpError(409, 'Order assembly cannot be started');
      }
      await db.query('UPDATE orders SET assembly_started = true WHERE id = $1', [id]);
      const [started] = await readOrders(db, user, id);
      return started;
    });
    res.json(order);
  });

  app.post('/orders/:id/deliver', authenticate, admin, async (req, res) => {
    const user = res.locals.user;
    const id = parseId(req.params.id);
    const order = await transaction(pool, async (db) => {
      const current = await lockOrder(db, id, user);
      if (current.status !== 'paid') throw new HttpError(409, 'Only paid orders can be delivered');
      await db.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [id]);
      const [delivered] = await readOrders(db, user, id);
      return delivered;
    });
    res.json(order);
  });

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if (error.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON body' });
    } else if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large' });
    } else if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
      res.status(error.status).json({ error: 'Invalid request' });
    } else {
      console.error(error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
  app.use(handleError);
  return app;
}
