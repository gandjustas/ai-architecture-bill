import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, initDb } from './db.ts';

declare global {
  namespace Express {
    interface Request {
      user?: { id: number; email: string; role: string; region: string | null };
    }
  }
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(hash, 'hex'));
}

export const ADMIN_EMAIL = 'admin@shop.test';
export const ADMIN_PASSWORD = 'admin123';
export const MANAGER_EMAIL = 'manager@shop.test';
export const MANAGER_PASSWORD = 'manager123';
export const SUPPORT_EMAIL = 'support@shop.test';
export const SUPPORT_PASSWORD = 'support123';

export async function setup() {
  await initDb();
  const staff = [
    [ADMIN_EMAIL, ADMIN_PASSWORD, 'admin', 'MSK'],
    [MANAGER_EMAIL, MANAGER_PASSWORD, 'manager', 'MSK'],
    [SUPPORT_EMAIL, SUPPORT_PASSWORD, 'support', 'MSK'],
    ['admin-spb@shop.test', 'admin123', 'admin', 'SPB'],
    ['manager-spb@shop.test', 'manager123', 'manager', 'SPB'],
    ['support-spb@shop.test', 'support123', 'support', 'SPB'],
  ];
  for (const [email, password, role, region] of staff) {
    await pool.query(
      `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING`,
      [email, hashPassword(password), role, region],
    );
  }
}

async function auth(req: Request, res: Response, next: NextFunction) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const { rows } = await pool.query(
    'SELECT u.id, u.email, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1',
    [token],
  );
  if (!rows[0]) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  req.user = rows[0];
  next();
}

function adminOnly(req: Request, res: Response, next: NextFunction) {
  if (req.user!.role !== 'admin') {
    res.status(403).json({ error: 'admin only' });
    return;
  }
  next();
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

const CURRENCIES = ['RUB', 'USD', 'EUR'];
const MIN_PAYMENT_KOPECKS: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };
// Порог «больше 5000 рублей» и его эквиваленты в минорных единицах.
const BIG_ORDER_THRESHOLD_KOPECKS: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

// Заглушка карточного шлюза: принимает любую карту из 16 цифр, возвращает id транзакции.
function chargeCard(cardNumber: unknown, amountKopecks: number, currency: string): string | null {
  if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber) || amountKopecks <= 0 || !CURRENCIES.includes(currency)) {
    return null;
  }
  return `CARD-${currency}-${randomBytes(8).toString('hex')}`;
}

function refundCardCharge(transactionId: string, amountKopecks: number, reason: string): { id: string; reason: string } {
  return { id: `RFND-${transactionId.slice(5)}-${randomBytes(4).toString('hex')}-${amountKopecks}`, reason };
}

// Заглушка PayPal API: аккаунт, сумма в основных единицах валюты строкой и код валюты.
function paypalCreatePayment(accountEmail: unknown, amountMajor: string, currency: string): { id: string; state: string } {
  const valid = typeof accountEmail === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(accountEmail)
    && /^\d+\.\d{2}$/.test(amountMajor) && CURRENCIES.includes(currency);
  return { id: `PAY-${randomBytes(8).toString('hex')}`, state: valid ? 'approved' : 'declined' };
}

function paypalRefundPayment(paymentId: string, amountMajor: string, currency: string, reason: string): { id: string; state: string; reason: string } {
  const valid = paymentId.startsWith('PAY-') && /^\d+\.\d{2}$/.test(amountMajor) && CURRENCIES.includes(currency);
  return { id: `RE-${randomBytes(8).toString('hex')}`, state: valid ? 'refunded' : 'declined', reason };
}

export const sentNotifications: { to: string; message: string }[] = [];

// Заглушка отправки уведомлений.
function sendNotification(to: string, message: string) {
  sentNotifications.push({ to, message });
  console.log(`[notification] to=${to}: ${message}`);
}

type OrderRow = {
  id: number; user_id: number; status: string; total_kopecks: number; currency: string; created_at: Date;
  assembly_started: boolean; cancel_reason: string | null;
  discount_kopecks: number; promo_code: string | null;
  region: string; delivery_address: { region: string; city: string; street: string };
};
type ItemRow = { product_id: number; quantity: number; price_kopecks: number; returned_quantity: number };
type PaymentRow = { method: string; amount_kopecks: number; payment_id: string; refunded_kopecks: number };
type RefundRow = { id: number; amount_kopecks: number; reason: string; items: { productId: number; quantity: number }[]; created_at: Date; allocations: unknown[] };

function orderJson(order: OrderRow, items: ItemRow[], payments: PaymentRow[], refunds: RefundRow[]) {
  return {
    id: order.id,
    userId: order.user_id,
    status: order.status,
    subtotalKopecks: order.total_kopecks + order.discount_kopecks,
    discountKopecks: order.discount_kopecks,
    totalKopecks: order.total_kopecks,
    paidKopecks: payments.reduce((sum, p) => sum + p.amount_kopecks, 0),
    refundedKopecks: refunds.reduce((sum, r) => sum + r.amount_kopecks, 0),
    promoCode: order.promo_code,
    currency: order.currency,
    region: order.region,
    deliveryAddress: order.delivery_address,
    payments: payments.map((p) => ({
      method: p.method,
      amountKopecks: p.amount_kopecks,
      paymentId: p.payment_id,
      refundedKopecks: p.refunded_kopecks,
    })),
    refunds: refunds.map((r) => ({
      id: r.id,
      amountKopecks: r.amount_kopecks,
      reason: r.reason,
      items: r.items,
      allocations: r.allocations,
      createdAt: r.created_at,
    })),
    assemblyStarted: order.assembly_started,
    cancelReason: order.cancel_reason,
    createdAt: order.created_at,
    items: items.map((i) => ({
      productId: i.product_id,
      quantity: i.quantity,
      returnedQuantity: i.returned_quantity,
      priceKopecks: i.price_kopecks,
    })),
  };
}

async function orderWithItems(id: number) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const items = await pool.query(
    'SELECT product_id, quantity, price_kopecks, returned_quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
    [id],
  );
  const payments = await pool.query(
    `SELECT p.method, p.amount_kopecks, p.payment_id,
       COALESCE((SELECT SUM(pr.amount_kopecks) FROM payment_refunds pr WHERE pr.payment_id = p.id), 0)::int AS refunded_kopecks
     FROM payments p WHERE p.order_id = $1 ORDER BY p.id`,
    [id],
  );
  const refunds = await pool.query(
    `SELECT r.id, r.amount_kopecks, r.reason, r.items, r.created_at,
       COALESCE(json_agg(json_build_object('method', p.method, 'amountKopecks', pr.amount_kopecks, 'providerRefundId', pr.provider_refund_id) ORDER BY pr.id)
         FILTER (WHERE pr.id IS NOT NULL), '[]') AS allocations
     FROM refunds r
     LEFT JOIN payment_refunds pr ON pr.refund_id = r.id
     LEFT JOIN payments p ON p.id = pr.payment_id
     WHERE r.order_id = $1 GROUP BY r.id ORDER BY r.id`,
    [id],
  );
  return orderJson(rows[0], items.rows, payments.rows, refunds.rows);
}

const AVAILABLE_TO_REFUND_SQL =
  `SELECT COALESCE(SUM(p.amount_kopecks - COALESCE((SELECT SUM(pr.amount_kopecks) FROM payment_refunds pr WHERE pr.payment_id = p.id), 0)), 0)::int AS available
   FROM payments p WHERE p.order_id = $1`;

// Распределяет сумму возврата по платежам заказа (от ранних к поздним), возвращает null при отказе провайдера.
async function refundAcrossPayments(client: PoolClient, refundId: number, order: OrderRow, amount: number, reason: string) {
  const { rows: pays } = await client.query(
    `SELECT p.*, COALESCE((SELECT SUM(pr.amount_kopecks) FROM payment_refunds pr WHERE pr.payment_id = p.id), 0)::int AS refunded
     FROM payments p WHERE p.order_id = $1 ORDER BY p.id`,
    [order.id],
  );
  let remaining = amount;
  const allocations = [];
  for (const payment of pays) {
    if (remaining <= 0) break;
    const available = payment.amount_kopecks - payment.refunded;
    if (available <= 0) continue;
    const take = Math.min(available, remaining);
    let providerRefundId: string;
    if (payment.method === 'card') {
      providerRefundId = refundCardCharge(payment.payment_id, take, reason).id;
    } else {
      const refund = paypalRefundPayment(payment.payment_id, (take / 100).toFixed(2), order.currency, reason);
      if (refund.state !== 'refunded') return null;
      providerRefundId = refund.id;
    }
    await client.query(
      'INSERT INTO payment_refunds (refund_id, payment_id, amount_kopecks, provider_refund_id) VALUES ($1, $2, $3, $4)',
      [refundId, payment.id, take, providerRefundId],
    );
    allocations.push({ method: payment.method, amountKopecks: take, providerRefundId });
    remaining -= take;
  }
  return allocations;
}

async function cartJson(userId: number) {
  const { rows } = await pool.query(
    `SELECT c.product_id, p.name, p.price_kopecks, p.currency, p.stock, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [userId],
  );
  const singleCurrency = new Set(rows.map((r) => r.currency)).size <= 1;
  return {
    items: rows.map((r) => ({
      productId: r.product_id,
      name: r.name,
      priceKopecks: r.price_kopecks,
      currency: r.currency,
      stock: r.stock,
      quantity: r.quantity,
    })),
    totalKopecks: singleCurrency ? rows.reduce((sum, r) => sum + r.price_kopecks * r.quantity, 0) : null,
  };
}

export const app = express();
app.use(express.json());

app.post('/register', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 6) {
    res.status(400).json({ error: 'email and password (min 6 chars) required' });
    return;
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'buyer') RETURNING id, email, role`,
      [email, hashPassword(password)],
    );
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.code === '23505') {
      res.status(409).json({ error: 'email already registered' });
      return;
    }
    throw err;
  }
});

app.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  if (!rows[0] || typeof password !== 'string' || !verifyPassword(password, rows[0].password_hash)) {
    res.status(401).json({ error: 'invalid email or password' });
    return;
  }
  const token = randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, rows[0].id]);
  res.json({ token, role: rows[0].role });
});

app.get('/products', async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM products ORDER BY id');
  res.json(rows.map((p) => ({ id: p.id, name: p.name, priceKopecks: p.price_kopecks, currency: p.currency, stock: p.stock })));
});

app.post('/products', auth, adminOnly, async (req, res) => {
  const { name, priceKopecks, stock, currency = 'RUB' } = req.body ?? {};
  if (typeof name !== 'string' || !name.trim() || !isPositiveInt(priceKopecks)
    || !Number.isInteger(stock) || stock < 0 || !CURRENCIES.includes(currency)) {
    res.status(400).json({ error: 'name, priceKopecks (>0), stock (>=0) and currency (RUB, USD, EUR) required' });
    return;
  }
  const { rows } = await pool.query(
    'INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *',
    [name, priceKopecks, currency, stock],
  );
  res.status(201).json({ id: rows[0].id, name: rows[0].name, priceKopecks: rows[0].price_kopecks, currency: rows[0].currency, stock: rows[0].stock });
});

app.patch('/products/:id', auth, adminOnly, async (req, res) => {
  const { name, priceKopecks, stock, currency } = req.body ?? {};
  if (priceKopecks !== undefined && !isPositiveInt(priceKopecks)
    || stock !== undefined && (!Number.isInteger(stock) || stock < 0)
    || name !== undefined && (typeof name !== 'string' || !name.trim())
    || currency !== undefined && !CURRENCIES.includes(currency)) {
    res.status(400).json({ error: 'invalid fields' });
    return;
  }
  const { rows } = await pool.query(
    `UPDATE products SET
       name = COALESCE($2, name),
       price_kopecks = COALESCE($3, price_kopecks),
       stock = COALESCE($4, stock),
       currency = COALESCE($5, currency)
     WHERE id = $1 RETURNING *`,
    [req.params.id, name ?? null, priceKopecks ?? null, stock ?? null, currency ?? null],
  );
  if (!rows[0]) {
    res.status(404).json({ error: 'product not found' });
    return;
  }
  res.json({ id: rows[0].id, name: rows[0].name, priceKopecks: rows[0].price_kopecks, currency: rows[0].currency, stock: rows[0].stock });
});

app.get('/cart', auth, async (req, res) => {
  res.json(await cartJson(req.user!.id));
});

app.post('/cart/items', auth, async (req, res) => {
  const { productId, quantity } = req.body ?? {};
  if (!isPositiveInt(productId) || !isPositiveInt(quantity)) {
    res.status(400).json({ error: 'productId and quantity (>0) required' });
    return;
  }
  const product = await pool.query('SELECT id FROM products WHERE id = $1', [productId]);
  if (!product.rows[0]) {
    res.status(404).json({ error: 'product not found' });
    return;
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [req.user!.id, productId, quantity],
  );
  res.json(await cartJson(req.user!.id));
});

app.delete('/cart/items/:productId', auth, async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [req.user!.id, req.params.productId]);
  res.json(await cartJson(req.user!.id));
});

app.post('/orders', auth, async (req, res) => {
  const { promoCode, address } = req.body ?? {};
  if (promoCode != null && promoCode !== 'SALE20') {
    res.status(400).json({ error: 'unknown promo code' });
    return;
  }
  if (!address || typeof address !== 'object'
    || ['region', 'city', 'street'].some((k) => typeof address[k] !== 'string' || !address[k].trim())) {
    res.status(400).json({ error: 'delivery address with region, city and street required' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: items } = await client.query(
      `SELECT c.product_id, c.quantity, p.price_kopecks, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY c.product_id FOR UPDATE OF p`,
      [req.user!.id],
    );
    if (items.length === 0) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'cart is empty' });
      return;
    }
    const currencies = new Set(items.map((i) => i.currency));
    if (currencies.size > 1) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'cart contains products in different currencies' });
      return;
    }
    for (const item of items) {
      if (item.stock < item.quantity) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: `not enough stock for product ${item.product_id}` });
        return;
      }
    }
    const subtotal = items.reduce((sum, i) => sum + i.price_kopecks * i.quantity, 0);
    let discountPercent = 0;
    if (subtotal > BIG_ORDER_THRESHOLD_KOPECKS[items[0].currency]) discountPercent = 10;
    if (promoCode === 'SALE20') discountPercent = Math.max(discountPercent, 20);
    discountPercent = Math.min(discountPercent, 50);
    const discount = Math.round(subtotal * discountPercent / 100);
    const total = subtotal - discount;
    const { rows } = await client.query(
      `INSERT INTO orders (user_id, status, total_kopecks, currency, discount_kopecks, promo_code, region, delivery_address)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7) RETURNING *`,
      [req.user!.id, total, items[0].currency, discount, promoCode ?? null, address.region, address],
    );
    const order = rows[0];
    for (const item of items) {
      await client.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [item.product_id, item.quantity]);
      await client.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)',
        [order.id, item.product_id, item.quantity, item.price_kopecks],
      );
    }
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    await client.query('COMMIT');
    res.status(201).json(await orderWithItems(order.id));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.get('/orders', auth, async (req, res) => {
  const role = req.user!.role;
  if (role === 'support') {
    res.status(403).json({ error: 'support has no access to orders, use /payments' });
    return;
  }
  const staff = role === 'admin' || role === 'manager';
  const { rows } = await pool.query(
    staff ? 'SELECT * FROM orders WHERE region = $1 ORDER BY id' : 'SELECT * FROM orders WHERE user_id = $1 ORDER BY id',
    [staff ? req.user!.region : req.user!.id],
  );
  const result = [];
  for (const order of rows) {
    result.push(await orderWithItems(order.id));
  }
  res.json(result);
});

app.get('/orders/:id', auth, async (req, res) => {
  const role = req.user!.role;
  if (role === 'support') {
    res.status(403).json({ error: 'support has no access to orders, use /payments' });
    return;
  }
  const order = await orderWithItems(Number(req.params.id));
  const staff = role === 'admin' || role === 'manager';
  if (!order || (staff ? order.region !== req.user!.region : order.userId !== req.user!.id)) {
    res.status(404).json({ error: 'order not found' });
    return;
  }
  res.json(order);
});

app.get('/payments', auth, async (req, res) => {
  const role = req.user!.role;
  if (role !== 'support' && role !== 'admin') {
    res.status(403).json({ error: 'payments are visible to support and admin only' });
    return;
  }
  const { rows } = await pool.query(
    `SELECT p.order_id, o.user_id, o.status, p.method, p.amount_kopecks, o.currency, p.payment_id, p.created_at,
       COALESCE((SELECT SUM(pr.amount_kopecks) FROM payment_refunds pr WHERE pr.payment_id = p.id), 0)::int AS refunded_kopecks
     FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.region = $1 ORDER BY p.id`,
    [req.user!.region],
  );
  res.json(rows.map((p) => ({
    orderId: p.order_id,
    userId: p.user_id,
    status: p.status,
    amountKopecks: p.amount_kopecks,
    currency: p.currency,
    method: p.method,
    paymentId: p.payment_id,
    refundedKopecks: p.refunded_kopecks,
    createdAt: p.created_at,
  })));
});

app.post('/orders/:id/pay', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = rows[0];
    if (!order || order.user_id !== req.user!.id) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'order not found' });
      return;
    }
    if (order.status !== 'pending') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `order is ${order.status}` });
      return;
    }
    const minimum = MIN_PAYMENT_KOPECKS[order.currency];
    if (order.total_kopecks < minimum) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `minimum payment amount is ${minimum / 100} ${order.currency}` });
      return;
    }
    const { rows: [paidRow] } = await client.query(
      'SELECT COALESCE(SUM(amount_kopecks), 0)::int AS paid FROM payments WHERE order_id = $1',
      [order.id],
    );
    const remaining = order.total_kopecks - paidRow.paid;
    const { method, cardNumber, paypalEmail, amountKopecks = remaining } = req.body ?? {};
    if (!isPositiveInt(amountKopecks)) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'amountKopecks must be a positive integer' });
      return;
    }
    if (amountKopecks > remaining) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `overpayment is not allowed, remaining is ${remaining}` });
      return;
    }
    let paymentId: string | null;
    if (method === 'card') {
      paymentId = chargeCard(cardNumber, amountKopecks, order.currency);
    } else if (method === 'paypal') {
      const payment = paypalCreatePayment(paypalEmail, (amountKopecks / 100).toFixed(2), order.currency);
      paymentId = payment.state === 'approved' ? payment.id : null;
    } else {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'method must be card or paypal' });
      return;
    }
    if (!paymentId) {
      await client.query('ROLLBACK');
      res.status(402).json({ error: 'payment declined' });
      return;
    }
    await client.query(
      'INSERT INTO payments (order_id, method, amount_kopecks, payment_id) VALUES ($1, $2, $3, $4)',
      [order.id, method, amountKopecks, paymentId],
    );
    if (paidRow.paid + amountKopecks >= order.total_kopecks) {
      await client.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [order.id]);
    }
    await client.query('COMMIT');
    res.json(await orderWithItems(order.id));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/orders/:id/cancel', auth, async (req, res) => {
  const { reason } = req.body ?? {};
  if (typeof reason !== 'string' || !reason.trim()) {
    res.status(400).json({ error: 'cancellation reason required' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = rows[0];
    const allowed = order
      && (order.user_id === req.user!.id || (req.user!.role === 'admin' && order.region === req.user!.region));
    if (!allowed) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'order not found' });
      return;
    }
    if (order.status !== 'pending' && order.status !== 'paid') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `order is ${order.status}, only pending or paid orders can be cancelled` });
      return;
    }
    if (order.assembly_started) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'order assembly has started, cancellation is not allowed' });
      return;
    }
    const { rows: items } = await client.query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id', [order.id]);
    const remainingItems = items
      .filter((i) => i.quantity > i.returned_quantity)
      .map((i) => ({ productId: i.product_id, quantity: i.quantity - i.returned_quantity }));
    const { rows: [agg] } = await client.query(AVAILABLE_TO_REFUND_SQL, [order.id]);
    let allocations: { providerRefundId: string }[] = [];
    if (agg.available > 0) {
      const { rows: [refundRow] } = await client.query(
        'INSERT INTO refunds (order_id, amount_kopecks, reason, items) VALUES ($1, $2, $3, $4) RETURNING id',
        [order.id, agg.available, reason, JSON.stringify(remainingItems)],
      );
      const result = await refundAcrossPayments(client, refundRow.id, order, agg.available, reason);
      if (!result) {
        await client.query('ROLLBACK');
        res.status(502).json({ error: 'refund declined' });
        return;
      }
      allocations = result;
    }
    for (const item of remainingItems) {
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [item.productId, item.quantity]);
      await client.query(
        'UPDATE order_items SET returned_quantity = quantity WHERE order_id = $1 AND product_id = $2',
        [order.id, item.productId],
      );
    }
    await client.query(
      `UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`,
      [order.id, reason],
    );
    await client.query('COMMIT');
    const { rows: [buyer] } = await pool.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
    sendNotification(
      buyer.email,
      allocations.length
        ? `Заказ №${order.id} отменён, возврат ${allocations.map((a) => a.providerRefundId).join(', ')} на сумму ${(agg.available / 100).toFixed(2)} ${order.currency}. Причина: ${reason}.`
        : `Заказ №${order.id} отменён. Причина: ${reason}.`,
    );
    res.json(await orderWithItems(order.id));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/orders/:id/refund', auth, async (req, res) => {
  const role = req.user!.role;
  if (role !== 'manager' && role !== 'admin') {
    res.status(403).json({ error: 'only manager or admin can refund items' });
    return;
  }
  const { items: requested, reason } = req.body ?? {};
  if (typeof reason !== 'string' || !reason.trim()) {
    res.status(400).json({ error: 'refund reason required' });
    return;
  }
  if (!Array.isArray(requested) || requested.length === 0
    || requested.some((i) => !i || !isPositiveInt(i.productId) || !isPositiveInt(i.quantity))) {
    res.status(400).json({ error: 'items must be a non-empty list of {productId, quantity}' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = rows[0];
    if (!order || order.region !== req.user!.region) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'order not found' });
      return;
    }
    if (order.status === 'cancelled') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'order is cancelled' });
      return;
    }
    const { rows: orderItems } = await client.query('SELECT * FROM order_items WHERE order_id = $1 FOR UPDATE', [order.id]);
    const byProduct = new Map(orderItems.map((i) => [i.product_id, i]));
    let gross = 0;
    for (const r of requested) {
      const item = byProduct.get(r.productId);
      if (!item || r.quantity > item.quantity - item.returned_quantity) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: `invalid return quantity for product ${r.productId}` });
        return;
      }
      item.returned_quantity += r.quantity;
      gross += item.price_kopecks * r.quantity;
    }
    const subtotal = order.total_kopecks + order.discount_kopecks;
    const computed = Math.round(gross * order.total_kopecks / subtotal);
    const { rows: [agg] } = await client.query(AVAILABLE_TO_REFUND_SQL, [order.id]);
    if (agg.available <= 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'nothing left to refund' });
      return;
    }
    const amount = Math.min(computed, agg.available);
    if (amount <= 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'refund amount is zero' });
      return;
    }
    const { rows: [refundRow] } = await client.query(
      'INSERT INTO refunds (order_id, amount_kopecks, reason, items) VALUES ($1, $2, $3, $4) RETURNING id',
      [order.id, amount, reason, JSON.stringify(requested)],
    );
    const allocations = await refundAcrossPayments(client, refundRow.id, order, amount, reason);
    if (!allocations) {
      await client.query('ROLLBACK');
      res.status(502).json({ error: 'refund declined' });
      return;
    }
    for (const r of requested) {
      await client.query(
        'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [order.id, r.productId, r.quantity],
      );
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [r.productId, r.quantity]);
    }
    await client.query('COMMIT');
    res.json(await orderWithItems(order.id));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/orders/:id/assemble', auth, async (req, res) => {
  const role = req.user!.role;
  if (role !== 'admin' && role !== 'manager') {
    res.status(403).json({ error: 'only manager or admin can start assembly' });
    return;
  }
  const { rows } = await pool.query(
    `UPDATE orders SET assembly_started = TRUE WHERE id = $1 AND status IN ('pending', 'paid') AND region = $2 RETURNING id`,
    [req.params.id, req.user!.region],
  );
  if (!rows[0]) {
    const exists = await pool.query('SELECT id FROM orders WHERE id = $1 AND region = $2', [req.params.id, req.user!.region]);
    res.status(exists.rows[0] ? 409 : 404).json({
      error: exists.rows[0] ? 'assembly can be started only for pending or paid orders' : 'order not found',
    });
    return;
  }
  res.json(await orderWithItems(Number(req.params.id)));
});

app.post('/orders/:id/deliver', auth, adminOnly, async (req, res) => {
  const { rows } = await pool.query(
    `UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' AND region = $2 RETURNING id`,
    [req.params.id, req.user!.region],
  );
  if (!rows[0]) {
    const exists = await pool.query('SELECT id FROM orders WHERE id = $1 AND region = $2', [req.params.id, req.user!.region]);
    res.status(exists.rows[0] ? 409 : 404).json({
      error: exists.rows[0] ? 'only paid orders can be delivered' : 'order not found',
    });
    return;
  }
  res.json(await orderWithItems(Number(req.params.id)));
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(err.status ?? 500).json({ error: err.status ? err.message : 'internal error' });
});