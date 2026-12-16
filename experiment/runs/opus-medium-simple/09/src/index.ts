import express, { Request, Response, NextFunction } from 'express';
import { Pool, PoolClient } from 'pg';
import crypto from 'crypto';

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json());

type User = { id: number; role: 'customer' | 'manager' | 'support' | 'admin'; region: string | null };

const isRegionStaff = (u: User) => u.role === 'admin' || u.role === 'manager';

// Видеть и отменять заказ может его владелец, а менеджер и администратор — заказы своего региона.
const canAccessOrder = (u: User, order: any) =>
  order.user_id === u.id || (isRegionStaff(u) && u.region !== null && order.delivery_region === u.region);

// ---------- helpers ----------

// Express 4 не ловит ошибки из async-обработчиков, поэтому оборачиваем.
const h = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

async function currentUser(req: Request): Promise<User | null> {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return null;
  const r = await db.query(
    'SELECT u.id, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1',
    [token],
  );
  return r.rows[0] || null;
}

async function transaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// Заглушка платёжного шлюза: карта, оканчивающаяся на 0000, отклоняется.
function chargeCard(cardNumber: string, amount: number, currency: string): { ok: boolean; paymentId?: string } {
  if (!/^\d{16}$/.test(cardNumber) || cardNumber.endsWith('0000')) return { ok: false };
  console.log(`Charged ${amount} minor units ${currency} from card *${cardNumber.slice(-4)}`);
  return { ok: true, paymentId: crypto.randomUUID() };
}

// Заглушка PayPal: свой формат — сумма строкой в основных единицах валюты, ответ со статусом.
// Счёт с адресом на @declined.test отклоняется.
function paypalCreateAndCapture(payerEmail: string, amount: { currency: string; value: string }) {
  if (!payerEmail.includes('@') || payerEmail.endsWith('@declined.test')) {
    return { status: 'DECLINED' as const };
  }
  console.log(`PayPal: ${amount.value} ${amount.currency} from ${payerEmail}`);
  return { status: 'COMPLETED' as const, id: 'PAYPAL-' + crypto.randomUUID() };
}

// Заглушка возврата по карте.
function refundCard(paymentId: string, amount: number, currency: string, reason: string): { ok: boolean; refundId?: string } {
  console.log(`Refunded ${amount} minor units ${currency} for card payment ${paymentId}, reason: ${reason}`);
  return { ok: true, refundId: crypto.randomUUID() };
}

// Заглушка возврата в PayPal (свой формат, как и при оплате).
function paypalRefundCapture(captureId: string, body: { amount: { currency: string; value: string }; note_to_payer: string }) {
  console.log(`PayPal refund: ${body.amount.value} ${body.amount.currency} for ${captureId}, note: ${body.note_to_payer}`);
  return { status: 'COMPLETED' as const, id: 'PAYPAL-REFUND-' + crypto.randomUUID() };
}

// Заглушка отправки уведомления покупателю.
function notifyUser(email: string, text: string) {
  console.log(`Notify ${email}: ${text}`);
}

function isPositiveInt(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) > 0;
}

const CURRENCIES = ['RUB', 'USD', 'EUR'];

// Минимальная сумма заказа для оплаты, в минимальных единицах валюты.
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Порог скидки 10%: сумма больше 5000 RUB (или эквивалента по тому же курсу, что и MIN_PAYMENT).
const DISCOUNT_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

// Скидка в процентах: большая из подходящих, не более 50%.
function discountPercent(subtotal: number, currency: string, promoCode: string | null): number {
  let percent = 0;
  if (subtotal > DISCOUNT_THRESHOLD[currency]) percent = Math.max(percent, 10);
  if (promoCode === 'SALE20') percent = Math.max(percent, 20);
  return Math.min(percent, 50);
}

// У всех поддерживаемых валют 100 минимальных единиц (копеек/центов) в основной.
function formatMoney(minor: number): string {
  return (minor / 100).toFixed(2);
}

function validProduct(b: any): boolean {
  return !!b.name && Number.isInteger(b.price) && b.price >= 0 &&
    Number.isInteger(b.stock) && b.stock >= 0 && CURRENCIES.includes(b.currency);
}

// ---------- auth ----------

app.post('/register', h(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });
  const exists = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
  if (exists.rowCount) return res.status(409).json({ error: 'email already registered' });
  const r = await db.query(
    "INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'customer', $3) RETURNING id, email, role, region",
    [email, hashPassword(password), req.body.region || null],
  );
  res.status(201).json(r.rows[0]);
}));

app.post('/login', h(async (req, res) => {
  const { email, password } = req.body;
  const r = await db.query('SELECT id, password_hash FROM users WHERE email = $1', [email]);
  const user = r.rows[0];
  if (!user || !password || !checkPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'wrong email or password' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  await db.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, user.id]);
  res.json({ token });
}));

// ---------- products ----------

app.get('/products', h(async (_req, res) => {
  const r = await db.query('SELECT id, name, price, currency, stock FROM products ORDER BY id');
  res.json(r.rows);
}));

app.post('/products', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  if (user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const { name, price, currency, stock } = req.body;
  if (!validProduct(req.body)) {
    return res.status(400).json({ error: 'name, price (minor units), currency (RUB/USD/EUR) and stock required' });
  }
  const r = await db.query(
    'INSERT INTO products (name, price, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *',
    [name, price, currency, stock],
  );
  res.status(201).json(r.rows[0]);
}));

app.put('/products/:id', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  if (user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const { name, price, currency, stock } = req.body;
  if (!validProduct(req.body)) {
    return res.status(400).json({ error: 'name, price (minor units), currency (RUB/USD/EUR) and stock required' });
  }
  const r = await db.query(
    'UPDATE products SET name = $1, price = $2, currency = $3, stock = $4 WHERE id = $5 RETURNING *',
    [name, price, currency, stock, req.params.id],
  );
  if (!r.rowCount) return res.status(404).json({ error: 'product not found' });
  res.json(r.rows[0]);
}));

// ---------- cart ----------

app.get('/cart', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const r = await db.query(
    `SELECT p.id AS product_id, p.name, p.price, p.currency, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`,
    [user.id],
  );
  const total = r.rows.reduce((sum: number, i: any) => sum + i.price * i.quantity, 0);
  res.json({ items: r.rows, total, currency: r.rows[0]?.currency ?? null });
}));

// Установить количество товара в корзине (0 — удалить).
app.put('/cart/:productId', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const productId = Number(req.params.productId);
  const { quantity } = req.body;
  if (quantity === 0) {
    await db.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [user.id, productId]);
    return res.status(204).end();
  }
  if (!isPositiveInt(quantity)) return res.status(400).json({ error: 'quantity must be a positive integer' });
  const p = await db.query('SELECT currency FROM products WHERE id = $1', [productId]);
  if (!p.rowCount) return res.status(404).json({ error: 'product not found' });
  // В корзине (а значит и в заказе) — товары только одной валюты.
  const other = await db.query(
    `SELECT 1 FROM cart_items c JOIN products pr ON pr.id = c.product_id
     WHERE c.user_id = $1 AND c.product_id <> $2 AND pr.currency <> $3`,
    [user.id, productId, p.rows[0].currency],
  );
  if (other.rowCount) return res.status(409).json({ error: 'cart already contains items in another currency' });
  await db.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [user.id, productId, quantity],
  );
  res.status(204).end();
}));

// ---------- orders ----------

app.post('/orders', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const promoCode = req.body.promoCode ? String(req.body.promoCode) : null;
  if (promoCode && promoCode !== 'SALE20') return res.status(400).json({ error: 'unknown promo code' });
  // Адрес доставки: { region, city, street }; регион заказа берётся из адреса.
  const address = req.body.deliveryAddress;
  if (!address || typeof address.region !== 'string' || !address.region || !address.city || !address.street) {
    return res.status(400).json({ error: 'deliveryAddress {region, city, street} required' });
  }

  const order = await transaction(async (c) => {
    // Блокируем строки товаров, чтобы два заказа не списали один и тот же остаток.
    const items = await c.query(
      `SELECT p.id, p.name, p.price, p.currency, p.stock, ci.quantity
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [user.id],
    );
    if (!items.rowCount) throw new HttpError(400, 'cart is empty');

    for (const i of items.rows) {
      if (i.stock < i.quantity) throw new HttpError(409, `not enough stock for "${i.name}"`);
    }

    // Валюта товара могла поменяться после добавления в корзину — проверяем ещё раз.
    const currency = items.rows[0].currency;
    if (items.rows.some((i: any) => i.currency !== currency)) {
      throw new HttpError(409, 'cannot mix currencies in one order');
    }

    // total — сумма к оплате после скидки; по ней идут оплата, возврат и проверка минимальной суммы.
    const subtotal = items.rows.reduce((sum: number, i: any) => sum + i.price * i.quantity, 0);
    const discount = Math.floor(subtotal * discountPercent(subtotal, currency, promoCode) / 100);
    const total = subtotal - discount;
    const o = await c.query(
      `INSERT INTO orders (user_id, subtotal, discount, promo_code, total, currency, delivery_address, delivery_region)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [user.id, subtotal, discount, promoCode, total, currency,
        { region: address.region, city: address.city, street: address.street }, address.region],
    );
    for (const i of items.rows) {
      await c.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [i.quantity, i.id]);
      await c.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)',
        [o.rows[0].id, i.id, i.quantity, i.price],
      );
    }
    await c.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return o.rows[0];
  });

  res.status(201).json(order);
}));

app.get('/orders', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  // Свои заказы видят все; менеджер и администратор — ещё и заказы своего региона.
  const regionFilter = isRegionStaff(user) ? user.region : null;
  const r = await db.query(
    'SELECT * FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id DESC',
    [user.id, regionFilter],
  );
  res.json(r.rows);
}));

app.get('/orders/:id', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const o = await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = o.rows[0];
  if (!order || !canAccessOrder(user, order)) {
    return res.status(404).json({ error: 'order not found' });
  }
  const items = await db.query(
    `SELECT oi.product_id, p.name, oi.quantity, oi.price
     FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1`,
    [order.id],
  );
  const payments = await db.query(
    'SELECT id, method, amount, provider_payment_id, refund_id, created_at FROM payments WHERE order_id = $1 ORDER BY id',
    [order.id],
  );
  const paid = payments.rows.reduce((sum: number, p: any) => sum + p.amount, 0);
  res.json({ ...order, items: items.rows, payments: payments.rows, paid });
}));

app.post('/orders/:id/pay', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const { method, cardNumber, paypalEmail } = req.body;
  if (method === 'card' && typeof cardNumber !== 'string') {
    return res.status(400).json({ error: 'cardNumber required' });
  }
  if (method === 'paypal' && typeof paypalEmail !== 'string') {
    return res.status(400).json({ error: 'paypalEmail required' });
  }
  if (method !== 'card' && method !== 'paypal') {
    return res.status(400).json({ error: 'method must be card or paypal' });
  }

  if (req.body.amount !== undefined && !isPositiveInt(req.body.amount)) {
    return res.status(400).json({ error: 'amount must be a positive integer (minor units)' });
  }

  const result = await transaction(async (c) => {
    const o = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = o.rows[0];
    if (!order || order.user_id !== user.id) throw new HttpError(404, 'order not found');
    if (order.status !== 'created') throw new HttpError(409, `order is ${order.status}`);
    if (order.total < MIN_PAYMENT[order.currency]) {
      throw new HttpError(422, `minimum order amount is ${formatMoney(MIN_PAYMENT[order.currency])} ${order.currency}`);
    }

    // Заказ можно оплачивать частями; без amount оплачивается весь остаток. Переплата запрещена.
    const p = await c.query('SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE order_id = $1', [order.id]);
    const remaining = order.total - p.rows[0].paid;
    const amount: number = req.body.amount ?? remaining;
    if (amount > remaining) {
      throw new HttpError(422, `amount exceeds remaining ${formatMoney(remaining)} ${order.currency}`);
    }

    let providerPaymentId: string | undefined;
    if (method === 'card') {
      const payment = chargeCard(cardNumber, amount, order.currency);
      if (payment.ok) providerPaymentId = payment.paymentId;
    } else {
      const money = { currency: order.currency, value: formatMoney(amount) };
      const payment = paypalCreateAndCapture(paypalEmail, money);
      if (payment.status === 'COMPLETED') providerPaymentId = payment.id;
    }
    if (!providerPaymentId) throw new HttpError(402, 'payment declined');

    const pay = await c.query(
      'INSERT INTO payments (order_id, method, amount, provider_payment_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [order.id, method, amount, providerPaymentId],
    );

    let updated = order;
    if (amount === remaining) {
      const u = await c.query("UPDATE orders SET status = 'paid' WHERE id = $1 RETURNING *", [order.id]);
      updated = u.rows[0];
    }
    return { order: updated, payment: pay.rows[0], remaining: remaining - amount };
  });

  res.json(result);
}));

app.post('/orders/:id/cancel', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return res.status(400).json({ error: 'reason required' });

  const { order, refunded } = await transaction(async (c) => {
    const o = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = o.rows[0];
    // Отменить может владелец заказа, а менеджер и администратор — заказы своего региона.
    if (!order || !canAccessOrder(user, order)) {
      throw new HttpError(404, 'order not found');
    }
    if (order.status !== 'created' && order.status !== 'paid') {
      throw new HttpError(409, `order is ${order.status}`);
    }
    // После начала сборки отменить нельзя — ни оплаченный, ни неоплаченный заказ.
    if (order.assembly_started_at) throw new HttpError(409, 'assembly already started');

    // Возвращаем все успешные платежи (и при полной, и при частичной оплате) через того же провайдера.
    const payments = await c.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [order.id]);
    let refunded = 0;
    for (const p of payments.rows) {
      let refundId: string | undefined;
      if (p.method === 'card') {
        const r = refundCard(p.provider_payment_id, p.amount, order.currency, reason);
        if (r.ok) refundId = r.refundId;
      } else {
        const amount = { currency: order.currency, value: formatMoney(p.amount) };
        const r = paypalRefundCapture(p.provider_payment_id, { amount, note_to_payer: reason });
        if (r.status === 'COMPLETED') refundId = r.id;
      }
      if (!refundId) throw new HttpError(502, `refund failed for payment ${p.id}`);
      await c.query('UPDATE payments SET refund_id = $1 WHERE id = $2', [refundId, p.id]);
      refunded += p.amount;
    }

    const items = await c.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [order.id]);
    for (const i of items.rows) {
      await c.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [i.quantity, i.product_id]);
    }
    const u = await c.query(
      "UPDATE orders SET status = 'cancelled', cancel_reason = $1 WHERE id = $2 RETURNING *",
      [reason, order.id],
    );
    return { order: u.rows[0], refunded };
  });

  const owner = await db.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
  const text = refunded > 0
    ? `Заказ №${order.id} отменён (причина: ${reason}), ${formatMoney(refunded)} ${order.currency} возвращены.`
    : `Заказ №${order.id} отменён (причина: ${reason}).`;
  notifyUser(owner.rows[0].email, text);

  res.json({ ...order, refunded });
}));

// Менеджер или администратор отмечает начало сборки; после этого заказ отменить нельзя.
app.post('/orders/:id/start-assembly', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  if (!isRegionStaff(user)) return res.status(403).json({ error: 'forbidden' });
  const r = await db.query(
    `UPDATE orders SET assembly_started_at = now()
     WHERE id = $1 AND delivery_region = $2 AND status IN ('created', 'paid') AND assembly_started_at IS NULL
     RETURNING *`,
    [req.params.id, user.region],
  );
  if (!r.rowCount) return res.status(409).json({ error: 'order not found, closed or already in assembly' });
  res.json(r.rows[0]);
}));

// Администратор отмечает оплаченный заказ доставленным; после этого отмена невозможна.
app.post('/orders/:id/deliver', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  if (user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const r = await db.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND delivery_region = $2 AND status = 'paid' RETURNING *",
    [req.params.id, user.region],
  );
  if (!r.rowCount) return res.status(409).json({ error: 'order not found or not paid' });
  res.json(r.rows[0]);
}));

// ---------- payments ----------

// Платежи (только просмотр) по заказам своего региона — для поддержки и администратора.
// Возврат делается только через отмену заказа.
app.get('/payments', h(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  if (user.role !== 'support' && user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const r = await db.query(
    `SELECT p.id, p.order_id, o.user_id, o.status AS order_status, p.method, p.amount, o.currency,
            p.provider_payment_id, p.refund_id, p.created_at
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1 ORDER BY p.id DESC`,
    [user.region],
  );
  res.json(r.rows);
}));

// ---------- errors ----------

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'internal error' });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Listening on ${port}`));
