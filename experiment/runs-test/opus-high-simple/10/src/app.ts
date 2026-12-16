import express, { Request, Response, NextFunction } from 'express';
import { Pool, PoolClient } from 'pg';
import crypto from 'node:crypto';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://postgres@127.0.0.1:54329/ct_opus_high_simple',
});

// Все цены и суммы — в копейках (integer).
export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id serial PRIMARY KEY,
      email text UNIQUE NOT NULL,
      password_hash text NOT NULL,
      role text NOT NULL
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));
    CREATE TABLE IF NOT EXISTS sessions (
      token text PRIMARY KEY,
      user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS products (
      id serial PRIMARY KEY,
      name text NOT NULL,
      price int NOT NULL CHECK (price >= 0),
      stock int NOT NULL CHECK (stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id int NOT NULL REFERENCES products(id),
      quantity int NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id serial PRIMARY KEY,
      user_id int NOT NULL REFERENCES users(id),
      status text NOT NULL CHECK (status IN ('new', 'paid', 'cancelled')),
      total int NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      paid_at timestamptz
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal int;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount int NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
    UPDATE orders SET subtotal = total WHERE subtotal IS NULL;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text;
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check
      CHECK (status IN ('new', 'paid', 'delivered', 'cancelled'));
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_method;
    ALTER TABLE orders DROP COLUMN IF EXISTS paypal_order_id;
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_id;
    ALTER TABLE orders DROP COLUMN IF EXISTS refund_id;
    CREATE TABLE IF NOT EXISTS payments (
      id serial PRIMARY KEY,
      order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      method text NOT NULL CHECK (method IN ('card', 'paypal')),
      amount int NOT NULL CHECK (amount > 0),
      currency text NOT NULL,
      status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'refunded', 'cancelled')),
      provider_id text,
      paypal_order_id text,
      refund_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      paid_at timestamptz,
      refunded_at timestamptz
    );
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_amount int NOT NULL DEFAULT 0;
    ALTER TABLE payments DROP COLUMN IF EXISTS refund_id;
    CREATE TABLE IF NOT EXISTS order_items (
      order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id int NOT NULL REFERENCES products(id),
      quantity int NOT NULL,
      price int NOT NULL,
      PRIMARY KEY (order_id, product_id)
    );
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity int NOT NULL DEFAULT 0;
    -- Возврат позиций заказа без отмены. status = 'failed', если провайдер вернул не всё.
    CREATE TABLE IF NOT EXISTS returns (
      id serial PRIMARY KEY,
      order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      items jsonb NOT NULL,
      amount int NOT NULL,
      refunded int NOT NULL DEFAULT 0,
      reason text NOT NULL,
      status text NOT NULL CHECK (status IN ('completed', 'failed')),
      created_by int NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- Каждый возврат денег по конкретному платежу (при отмене return_id пустой).
    CREATE TABLE IF NOT EXISTS refunds (
      id serial PRIMARY KEY,
      order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      payment_id int NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      return_id int REFERENCES returns(id) ON DELETE CASCADE,
      amount int NOT NULL CHECK (amount > 0),
      provider_refund_id text NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  // Администратор создаётся при старте из переменных окружения.
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await pool.query(
      `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3) ON CONFLICT (email) DO NOTHING`,
      [process.env.ADMIN_EMAIL.toLowerCase(), hashPassword(process.env.ADMIN_PASSWORD), process.env.ADMIN_REGION || null],
    );
  }
}

function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

function isInt(v: unknown, min: number): v is number {
  return Number.isInteger(v) && (v as number) >= min;
}

// Заглушка карточного шлюза: карта 4000000000000002 всегда отклоняется.
// charge возвращает id платежа (или null при отказе), refund — id возврата (или null).
// Суммы — в минимальных единицах валюты (копейки, центы).
const cardCharges = new Map<string, { amount: number; currency: string; refunded: number; refundReasons: string[] }>();

export const cardGateway = {
  charge(cardNumber: string, amount: number, currency: string): string | null {
    if (cardNumber === '4000000000000002') return null;
    const id = 'ch_' + crypto.randomBytes(8).toString('hex');
    cardCharges.set(id, { amount, currency, refunded: 0, refundReasons: [] });
    return id;
  },
  refund(chargeId: string, amount: number, currency: string, reason: string): string | null {
    const c = cardCharges.get(chargeId);
    // Можно возвращать частями, но в сумме не больше списанного.
    if (!c || amount <= 0 || amount > c.amount - c.refunded || currency !== c.currency) return null;
    c.refunded += amount;
    c.refundReasons.push(reason);
    return 're_' + crypto.randomBytes(8).toString('hex');
  },
};

// Заглушка отправки уведомлений: письма складываются в массив.
export const sentNotifications: { to: string; text: string }[] = [];

function notify(to: string, text: string) {
  sentNotifications.push({ to, text });
}

// Заглушка PayPal. API другое: сначала создаётся платёж в PayPal (сумма — объект
// { currency_code, value: "12.34" }), покупатель подтверждает его на стороне PayPal
// по approveUrl, затем магазин делает capture.
type PaypalAmount = { currency_code: string; value: string };
const paypalOrders = new Map<string, { amount: PaypalAmount; status: 'CREATED' | 'APPROVED' | 'COMPLETED' }>();
const paypalCaptures = new Map<string, { amount: PaypalAmount; refunded: number; notes: string[] }>();

// "12.34" -> 1234
function fromDecimal(value: string) {
  const [whole, frac = ''] = value.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export const paypal = {
  createOrder(amount: PaypalAmount) {
    const id = 'PAYPAL-' + crypto.randomBytes(8).toString('hex').toUpperCase();
    paypalOrders.set(id, { amount, status: 'CREATED' });
    return { id, status: 'CREATED', approveUrl: `/paypal-stub/approve/${id}` };
  },
  // В реальности это делает покупатель на сайте PayPal.
  approve(id: string) {
    const o = paypalOrders.get(id);
    if (o && o.status === 'CREATED') o.status = 'APPROVED';
    return !!o;
  },
  captureOrder(id: string) {
    const o = paypalOrders.get(id);
    if (!o) return { status: 'NOT_FOUND' };
    if (o.status !== 'APPROVED') return { status: 'PAYER_ACTION_REQUIRED' };
    o.status = 'COMPLETED';
    const captureId = 'CAPTURE-' + crypto.randomBytes(8).toString('hex').toUpperCase();
    paypalCaptures.set(captureId, { amount: o.amount, refunded: 0, notes: [] });
    return { status: 'COMPLETED', captureId };
  },
  refundCapture(captureId: string, body: { amount: PaypalAmount; note_to_payer: string }) {
    const c = paypalCaptures.get(captureId);
    const { amount } = body;
    const value = fromDecimal(amount.value);
    // Частичный возврат: в сумме не больше захваченного.
    if (!c || value <= 0 || value > fromDecimal(c.amount.value) - c.refunded || c.amount.currency_code !== amount.currency_code) {
      return { status: 'FAILED' };
    }
    c.refunded += value;
    c.notes.push(body.note_to_payer);
    return { status: 'COMPLETED', id: 'REFUND-' + crypto.randomBytes(8).toString('hex').toUpperCase() };
  },
};

export const CURRENCIES = ['RUB', 'USD', 'EUR'];

// Минимальная сумма заказа для оплаты, в минимальных единицах валюты.
export const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Скидка 10%, если сумма больше 5000 RUB (эквивалент — 100 USD / 100 EUR), в минимальных единицах.
export const BIG_ORDER_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };
export const PROMO_CODES: Record<string, number> = { SALE20: 20 };

// Скидки не складываются — берётся большая; скидка не больше 50% суммы.
function calcDiscount(subtotal: number, currency: string, promoCode: string | null) {
  const percent = Math.max(
    subtotal > BIG_ORDER_THRESHOLD[currency] ? 10 : 0,
    promoCode ? PROMO_CODES[promoCode] : 0,
  );
  return Math.min(Math.round((subtotal * percent) / 100), Math.floor(subtotal / 2));
}

// У всех поддерживаемых валют 100 минимальных единиц в основной: 1234 -> "12.34".
function toDecimal(minor: number) {
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

// Роли: customer — покупатель (видит свои заказы), manager и admin — видят и отменяют заказы
// своего региона, support — видит платежи по заказам своего региона.
// Каталог и пользователей (роли, регионы) ведёт администратор.
export const ROLES = ['customer', 'manager', 'support', 'admin'];
type User = { id: number; email: string; role: 'customer' | 'manager' | 'support' | 'admin'; region: string | null };

// Может ли менеджер/администратор работать с заказом с таким регионом доставки.
function managesRegion(user: User, region: string | null) {
  return (user.role === 'admin' || user.role === 'manager') && !!user.region && user.region === region;
}

function isText(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

async function auth(req: Request, res: Response, next: NextFunction) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const r = await pool.query(
    'SELECT u.id, u.email, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1',
    [token],
  );
  if (!r.rows[0]) return res.status(401).json({ error: 'Не авторизован' });
  res.locals.user = r.rows[0];
  next();
}

function allow(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!roles.includes(res.locals.user.role)) return res.status(403).json({ error: 'Недостаточно прав' });
    next();
  };
}

const adminOnly = allow('admin');

async function loadOrder(id: number) {
  const o = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  if (!o.rows[0]) return null;
  const items = await pool.query(
    `SELECT oi.product_id AS "productId", p.name, oi.quantity, oi.price, oi.returned_quantity AS "returnedQuantity"
     FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1 ORDER BY oi.product_id`,
    [id],
  );
  const payments = await pool.query(
    `SELECT p.id, p.method, p.amount, p.status, p.provider_id AS "providerId", p.refunded_amount AS "refundedAmount",
            COALESCE((SELECT array_agg(r.provider_refund_id ORDER BY r.id) FROM refunds r WHERE r.payment_id = p.id), '{}')
              AS "refundIds",
            p.created_at AS "createdAt", p.paid_at AS "paidAt", p.refunded_at AS "refundedAt"
     FROM payments p WHERE p.order_id = $1 ORDER BY p.id`,
    [id],
  );
  const returns = await pool.query(
    `SELECT id, items, amount, refunded, reason, status, created_by AS "createdBy", created_at AS "createdAt"
     FROM returns WHERE order_id = $1 ORDER BY id`,
    [id],
  );
  const row = o.rows[0];
  const paid = payments.rows.filter((p) => p.status === 'succeeded').reduce((sum, p) => sum + p.amount, 0);
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    subtotal: row.subtotal,
    discount: row.discount,
    promoCode: row.promo_code,
    total: row.total,
    currency: row.currency,
    deliveryAddress: row.delivery_address,
    deliveryRegion: row.delivery_region,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    deliveredAt: row.delivered_at,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    assemblyStarted: row.assembly_started_at !== null,
    assemblyStartedAt: row.assembly_started_at,
    paidAmount: paid,
    remainingAmount: row.status === 'new' ? row.total - paid : 0,
    refundedAmount: payments.rows.reduce((sum, p) => sum + p.refundedAmount, 0),
    payments: payments.rows,
    returns: returns.rows,
    items: items.rows,
  };
}

export const app = express();
app.use(express.json());

app.post('/auth/register', async (req, res) => {
  const { email, password, region } = req.body || {};
  if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Нужны email и пароль не короче 6 символов' });
  }
  if (region !== undefined && !isText(region)) return res.status(400).json({ error: 'region должен быть непустой строкой' });
  const r = await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'customer', $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email.toLowerCase(), hashPassword(password), region?.trim() ?? null],
  );
  if (!r.rows[0]) return res.status(409).json({ error: 'Email уже занят' });
  res.status(201).json(r.rows[0]);
});

app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Нужны email и пароль' });
  }
  const r = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
  const user = r.rows[0];
  if (!user || !checkPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Неверный email или пароль' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, user.id]);
  res.json({ token, user: { id: user.id, email: user.email, role: user.role } });
});

app.get('/products', async (req, res) => {
  const r = await pool.query('SELECT id, name, price, currency, stock FROM products ORDER BY id');
  res.json(r.rows);
});

app.post('/products', auth, adminOnly, async (req, res) => {
  const { name, price, stock, currency = 'RUB' } = req.body || {};
  if (typeof name !== 'string' || !name || !isInt(price, 0) || !isInt(stock, 0) || !CURRENCIES.includes(currency)) {
    return res.status(400).json({ error: 'Нужны name, price (минимальные единицы валюты), stock и currency (RUB, USD, EUR)' });
  }
  const r = await pool.query(
    'INSERT INTO products (name, price, currency, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, price, currency, stock',
    [name, price, currency, stock],
  );
  res.status(201).json(r.rows[0]);
});

app.patch('/products/:id', auth, adminOnly, async (req, res) => {
  const { name, price, stock, currency } = req.body || {};
  if (
    (name !== undefined && (typeof name !== 'string' || !name)) ||
    (price !== undefined && !isInt(price, 0)) ||
    (currency !== undefined && !CURRENCIES.includes(currency)) ||
    (stock !== undefined && !isInt(stock, 0))
  ) {
    return res.status(400).json({ error: 'Неверные данные' });
  }
  const r = await pool.query(
    `UPDATE products SET name = COALESCE($2, name), price = COALESCE($3, price), stock = COALESCE($4, stock),
       currency = COALESCE($5, currency)
     WHERE id = $1 RETURNING id, name, price, currency, stock`,
    [Number(req.params.id) || 0, name ?? null, price ?? null, stock ?? null, currency ?? null],
  );
  if (!r.rows[0]) return res.status(404).json({ error: 'Товар не найден' });
  res.json(r.rows[0]);
});

app.get('/cart', auth, async (req, res) => {
  const r = await pool.query(
    `SELECT c.product_id AS "productId", p.name, p.price, p.currency, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [res.locals.user.id],
  );
  const currencies = [...new Set(r.rows.map((i) => i.currency))];
  // Общая сумма имеет смысл только если все товары в одной валюте.
  const total = currencies.length === 1 ? r.rows.reduce((sum, i) => sum + i.price * i.quantity, 0) : null;
  res.json({ items: r.rows, total, currency: currencies.length === 1 ? currencies[0] : null });
});

// Устанавливает количество товара в корзине; 0 — убрать товар.
app.put('/cart/:productId', auth, async (req, res) => {
  const productId = Number(req.params.productId) || 0;
  const { quantity } = req.body || {};
  if (!isInt(quantity, 0)) return res.status(400).json({ error: 'quantity должно быть целым >= 0' });
  const p = await pool.query('SELECT id, currency FROM products WHERE id = $1', [productId]);
  if (!p.rows[0]) return res.status(404).json({ error: 'Товар не найден' });
  if (quantity > 0) {
    const other = await pool.query(
      `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3 LIMIT 1`,
      [res.locals.user.id, productId, p.rows[0].currency],
    );
    if (other.rows[0]) return res.status(409).json({ error: 'В корзине уже есть товары в другой валюте' });
  }
  if (quantity === 0) {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [res.locals.user.id, productId]);
  } else {
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
      [res.locals.user.id, productId, quantity],
    );
  }
  res.status(204).end();
});

app.delete('/cart/:productId', auth, async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
    res.locals.user.id,
    Number(req.params.productId) || 0,
  ]);
  res.status(204).end();
});

// Оформление заказа из корзины; в теле можно передать промокод: { promoCode: 'SALE20' }.
app.post('/orders', auth, async (req, res) => {
  const userId = res.locals.user.id;
  const rawPromo = req.body?.promoCode;
  if (rawPromo !== undefined && rawPromo !== null && typeof rawPromo !== 'string') {
    return res.status(400).json({ error: 'promoCode должен быть строкой' });
  }
  const promoCode = rawPromo ? rawPromo.trim().toUpperCase() : null;
  // Адрес доставки: { region, city, street }; регион заказа берётся из адреса.
  const address = req.body?.address;
  if (!address || !isText(address.region) || !isText(address.city) || !isText(address.street)) {
    return res.status(400).json({ error: 'Нужен адрес доставки: address { region, city, street }' });
  }
  const deliveryAddress = { region: address.region.trim(), city: address.city.trim(), street: address.street.trim() };
  if (promoCode && !PROMO_CODES[promoCode]) return res.status(400).json({ error: 'Неизвестный промокод' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Блокируем строки товаров в одном порядке, чтобы параллельные заказы не продали лишнее.
    const items = await client.query(
      `SELECT c.product_id, c.quantity, p.price, p.currency, p.stock, p.name
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [userId],
    );
    if (items.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Корзина пуста' });
    }
    const short = items.rows.filter((i) => i.quantity > i.stock);
    if (short.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Недостаточно товара на складе',
        products: short.map((i) => ({ productId: i.product_id, name: i.name, requested: i.quantity, available: i.stock })),
      });
    }
    // Валюту товара могли поменять после добавления в корзину — проверяем ещё раз.
    const currencies = [...new Set(items.rows.map((i) => i.currency))];
    if (currencies.length > 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'В одном заказе нельзя смешивать товары в разных валютах' });
    }
    const subtotal = items.rows.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const discount = calcDiscount(subtotal, currencies[0], promoCode);
    // total — сумма к оплате после скидки; с ней работают оплата, возврат и минимальная сумма.
    const o = await client.query(
      `INSERT INTO orders (user_id, status, subtotal, discount, promo_code, total, currency, delivery_address, delivery_region)
       VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [userId, subtotal, discount, promoCode, subtotal - discount, currencies[0], deliveryAddress, deliveryAddress.region],
    );
    const orderId = o.rows[0].id;
    for (const i of items.rows) {
      await client.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [i.product_id, i.quantity]);
      await client.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)',
        [orderId, i.product_id, i.quantity, i.price],
      );
    }
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    await client.query('COMMIT');
    res.status(201).json(await loadOrder(orderId));
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

app.get('/orders', auth, async (req, res) => {
  const user: User = res.locals.user;
  // Свои заказы видят все; менеджер и администратор — ещё и заказы своего региона.
  const r = managesRegion(user, user.region)
    ? await pool.query('SELECT id FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id', [user.id, user.region])
    : await pool.query('SELECT id FROM orders WHERE user_id = $1 ORDER BY id', [user.id]);
  const orders = [];
  for (const row of r.rows) orders.push(await loadOrder(row.id));
  res.json(orders);
});

app.get('/orders/:id', auth, async (req, res) => {
  const user: User = res.locals.user;
  const order = await loadOrder(Number(req.params.id) || 0);
  if (!order || (order.userId !== user.id && !managesRegion(user, order.deliveryRegion))) {
    return res.status(404).json({ error: 'Заказ не найден' });
  }
  res.json(order);
});

// Возвращает amount по успешным платежам заказа: по очереди, с каждого — не больше, чем ещё не возвращено.
// Каждая часть идёт через провайдера своего платежа. Если провайдер отказал, останавливаемся:
// уже сделанные возвраты записаны, ok = false.
async function refundAcrossPayments(
  client: PoolClient,
  orderId: number,
  amount: number,
  reason: string,
  returnId: number | null,
) {
  const payments = await client.query(
    `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' AND amount > refunded_amount ORDER BY id`,
    [orderId],
  );
  let left = amount;
  for (const p of payments.rows) {
    if (left === 0) break;
    const part = Math.min(left, p.amount - p.refunded_amount);
    let refundId: string | null;
    if (p.method === 'card') {
      refundId = cardGateway.refund(p.provider_id, part, p.currency, reason);
    } else {
      const r = paypal.refundCapture(p.provider_id, {
        amount: { currency_code: p.currency, value: toDecimal(part) },
        note_to_payer: reason,
      });
      refundId = r.status === 'COMPLETED' ? r.id! : null;
    }
    if (!refundId) return { ok: false, refunded: amount - left };
    await client.query(
      `INSERT INTO refunds (order_id, payment_id, return_id, amount, provider_refund_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orderId, p.id, returnId, part, refundId, reason],
    );
    await client.query(
      `UPDATE payments SET refunded_amount = refunded_amount + $2,
         status = CASE WHEN refunded_amount + $2 = amount THEN 'refunded' ELSE status END,
         refunded_at = CASE WHEN refunded_amount + $2 = amount THEN now() ELSE refunded_at END
       WHERE id = $1`,
      [p.id, part],
    );
    left -= part;
  }
  return { ok: left === 0, refunded: amount - left };
}

// Сколько ещё можно вернуть по заказу: оплачено минус уже возвращённое.
async function refundableAmount(client: PoolClient, orderId: number): Promise<number> {
  const r = await client.query(
    `SELECT COALESCE(SUM(amount - refunded_amount), 0)::int AS sum FROM payments
     WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  return r.rows[0].sum;
}

// Сумма успешных платежей по заказу.
async function paidAmount(db: { query: Pool['query'] }, orderId: number): Promise<number> {
  const r = await db.query(
    `SELECT COALESCE(SUM(amount), 0)::int AS sum FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  return r.rows[0].sum;
}

// Заказ можно оплачивать частями, разными способами. Тело: { method: 'card' | 'paypal', amount?, ...карта }.
// amount — сумма платежа в минимальных единицах; если не указана, оплачивается весь остаток.
// Переплата запрещена: платёж не может быть больше неоплаченного остатка.
app.post('/orders/:id/pay', auth, async (req, res) => {
  const user: User = res.locals.user;
  const { method, amount, cardNumber, expMonth, expYear, cvc } = req.body || {};
  if (method !== 'card' && method !== 'paypal') {
    return res.status(400).json({ error: "method должен быть 'card' или 'paypal'" });
  }
  if (amount !== undefined && !isInt(amount, 1)) {
    return res.status(400).json({ error: 'amount должно быть целым числом больше 0' });
  }
  const now = new Date();
  if (
    method === 'card' &&
    (typeof cardNumber !== 'string' || !/^\d{13,19}$/.test(cardNumber) ||
      typeof cvc !== 'string' || !/^\d{3,4}$/.test(cvc) ||
      !isInt(expMonth, 1) || expMonth > 12 || !isInt(expYear, 2000) ||
      expYear * 12 + expMonth < now.getFullYear() * 12 + now.getMonth() + 1)
  ) {
    return res.status(400).json({ error: 'Неверные данные карты' });
  }
  const orderId = Number(req.params.id) || 0;
  let paypalInfo = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const o = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = o.rows[0];
    if (!order || order.user_id !== user.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Заказ не найден' });
    }
    if (order.status !== 'new') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Заказ нельзя оплатить в статусе ${order.status}` });
    }
    if (order.total < MIN_PAYMENT[order.currency]) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: `Минимальная сумма оплаты — ${toDecimal(MIN_PAYMENT[order.currency])} ${order.currency}`,
      });
    }
    const remaining = order.total - (await paidAmount(client, orderId));
    const payAmount = amount ?? remaining;
    if (payAmount > remaining) {
      await client.query('ROLLBACK');
      return res.status(422).json({ error: `Переплата запрещена, осталось оплатить ${toDecimal(remaining)} ${order.currency}` });
    }
    if (method === 'card') {
      const chargeId = cardGateway.charge(cardNumber, payAmount, order.currency);
      if (!chargeId) {
        await client.query('ROLLBACK');
        return res.status(402).json({ error: 'Платёж отклонён' });
      }
      await client.query(
        `INSERT INTO payments (order_id, method, amount, currency, status, provider_id, paid_at)
         VALUES ($1, 'card', $2, $3, 'succeeded', $4, now())`,
        [orderId, payAmount, order.currency, chargeId],
      );
      if (payAmount === remaining) {
        await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
      }
    } else {
      const pp = paypal.createOrder({ currency_code: order.currency, value: toDecimal(payAmount) });
      const p = await client.query(
        `INSERT INTO payments (order_id, method, amount, currency, status, paypal_order_id)
         VALUES ($1, 'paypal', $2, $3, 'pending', $4) RETURNING id`,
        [orderId, payAmount, order.currency, pp.id],
      );
      paypalInfo = { id: pp.id, approveUrl: pp.approveUrl, paymentId: p.rows[0].id };
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  const result = await loadOrder(orderId);
  // PayPal-платёж ещё не проведён: покупатель подтверждает его в PayPal, затем вызывает capture.
  if (paypalInfo) return res.json({ ...result, paypal: paypalInfo });
  res.json(result);
});

// Завершение PayPal-платежа после подтверждения покупателем.
// Тело: { paymentId? } — какой платёж провести; по умолчанию последний ожидающий.
app.post('/orders/:id/paypal/capture', auth, async (req, res) => {
  const user: User = res.locals.user;
  const orderId = Number(req.params.id) || 0;
  const paymentId = req.body?.paymentId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const o = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = o.rows[0];
    if (!order || order.user_id !== user.id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Заказ не найден' });
    }
    const p = await client.query(
      `SELECT * FROM payments WHERE order_id = $1 AND method = 'paypal' AND status = 'pending'
       AND ($2::int IS NULL OR id = $2) ORDER BY id DESC LIMIT 1`,
      [orderId, isInt(paymentId, 1) ? paymentId : null],
    );
    const payment = p.rows[0];
    if (order.status !== 'new' || !payment) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Нет ожидающего платежа PayPal' });
    }
    // Пока платёж ждал подтверждения, заказ могли доплатить другим способом.
    const remaining = order.total - (await paidAmount(client, orderId));
    if (payment.amount > remaining) {
      await client.query('ROLLBACK');
      return res.status(422).json({ error: `Переплата запрещена, осталось оплатить ${toDecimal(remaining)} ${order.currency}` });
    }
    const capture = paypal.captureOrder(payment.paypal_order_id);
    if (capture.status !== 'COMPLETED') {
      await client.query('ROLLBACK');
      return res.status(402).json({ error: 'Платёж PayPal не подтверждён покупателем' });
    }
    await client.query(
      `UPDATE payments SET status = 'succeeded', provider_id = $2, paid_at = now() WHERE id = $1`,
      [payment.id, capture.captureId],
    );
    if (payment.amount === remaining) {
      await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  res.json(await loadOrder(orderId));
});

// Страница-заглушка PayPal, где покупатель «подтверждает» платёж.
app.get('/paypal-stub/approve/:paypalId', (req, res) => {
  if (!paypal.approve(req.params.paypalId)) return res.status(404).send('Платёж не найден');
  res.send('Платёж подтверждён, вернитесь в магазин');
});

app.post('/orders/:id/cancel', auth, async (req, res) => {
  const user: User = res.locals.user;
  const orderId = Number(req.params.id) || 0;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return res.status(400).json({ error: 'Укажите причину отмены (reason)' });
  let ownerId = 0;
  let text = '';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const o = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = o.rows[0];
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Заказ не найден' });
    }
    // Отменить (и вернуть деньги) может владелец заказа, а также менеджер и администратор
    // региона доставки. Поддержка возвратов не делает.
    if (order.user_id !== user.id && !managesRegion(user, order.delivery_region)) {
      await client.query('ROLLBACK');
      if (user.role === 'support') return res.status(403).json({ error: 'Недостаточно прав для отмены и возврата' });
      return res.status(404).json({ error: 'Заказ не найден' });
    }
    if (order.status !== 'new' && order.status !== 'paid') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Заказ нельзя отменить в статусе ${order.status}` });
    }
    // После начала сборки отменить нельзя ни оплаченный, ни неоплаченный заказ.
    if (order.assembly_started_at) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Сборка заказа уже началась, отменить нельзя' });
    }
    // Возвращаем всё, что оплачено и ещё не возвращено, — через провайдеров соответствующих платежей.
    const { ok, refunded } = await refundAcrossPayments(client, orderId, await refundableAmount(client, orderId), reason, null);
    if (!ok) {
      // Уже сделанные возвраты сохраняем, чтобы повторная отмена не вернула их дважды.
      await client.query('COMMIT');
      return res.status(502).json({ error: 'Не удалось вернуть деньги, заказ не отменён', refunded });
    }
    // Неподтверждённые PayPal-платежи просто аннулируем: денег по ним не списано.
    await client.query(`UPDATE payments SET status = 'cancelled' WHERE order_id = $1 AND status = 'pending'`, [orderId]);
    // На склад — то, что ещё не вернули частичными возвратами.
    await client.query(
      `UPDATE products p SET stock = p.stock + oi.quantity - oi.returned_quantity
       FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
      [orderId],
    );
    await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2 WHERE id = $1`,
      [orderId, reason],
    );
    await client.query('COMMIT');
    ownerId = order.user_id;
    text = `Заказ №${orderId} отменён. Причина: ${reason}.`;
    if (refunded > 0) text += ` Возврат ${toDecimal(refunded)} ${order.currency} оформлен.`;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  const owner = await pool.query('SELECT email FROM users WHERE id = $1', [ownerId]);
  notify(owner.rows[0].email, text);
  res.json(await loadOrder(orderId));
});

// Возврат денег за часть позиций без отмены заказа — менеджер или администратор региона.
// Тело: { items: [{ productId, quantity }], reason }.
// Сумма — по цене позиций с учётом скидки заказа; последний возврат забирает точный остаток,
// чтобы округления не дали вернуть больше оплаченного.
app.post('/orders/:id/returns', auth, allow('manager', 'admin'), async (req, res) => {
  const user: User = res.locals.user;
  const orderId = Number(req.params.id) || 0;
  const { items, reason: rawReason } = req.body || {};
  const reason = isText(rawReason) ? rawReason.trim() : '';
  if (!reason) return res.status(400).json({ error: 'Укажите причину возврата (reason)' });
  if (
    !Array.isArray(items) || items.length === 0 ||
    items.some((i) => !i || !isInt(i.productId, 1) || !isInt(i.quantity, 1)) ||
    new Set(items.map((i) => i.productId)).size !== items.length
  ) {
    return res.status(400).json({ error: 'items: непустой список { productId, quantity } без повторов' });
  }
  let notice = { userId: 0, text: '' };
  let returnId = 0;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const o = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = o.rows[0];
    if (!order || !managesRegion(user, order.delivery_region)) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Заказ не найден' });
    }
    if (order.status !== 'paid' && order.status !== 'delivered') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Возврат невозможен в статусе ${order.status}` });
    }
    const lines = await client.query('SELECT * FROM order_items WHERE order_id = $1', [orderId]);
    let lineSum = 0;
    for (const i of items) {
      const line = lines.rows.find((l) => l.product_id === i.productId);
      if (!line) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Товара ${i.productId} нет в заказе` });
      }
      if (i.quantity > line.quantity - line.returned_quantity) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `Нельзя вернуть ${i.quantity} шт. товара ${i.productId}: доступно ${line.quantity - line.returned_quantity}`,
        });
      }
      lineSum += line.price * i.quantity;
    }
    const returnedUnits = items.reduce((sum, i) => sum + i.quantity, 0);
    const unitsLeft = lines.rows.reduce((sum, l) => sum + l.quantity - l.returned_quantity, 0) - returnedUnits;
    const refundable = await refundableAmount(client, orderId);
    const amount =
      unitsLeft === 0 ? refundable : Math.min(Math.floor((lineSum * order.total) / order.subtotal), refundable);

    const r = await client.query(
      `INSERT INTO returns (order_id, items, amount, reason, status, created_by)
       VALUES ($1, $2, $3, $4, 'completed', $5) RETURNING id`,
      [orderId, JSON.stringify(items.map((i) => ({ productId: i.productId, quantity: i.quantity }))), amount, reason, user.id],
    );
    returnId = r.rows[0].id;
    const result = amount > 0 ? await refundAcrossPayments(client, orderId, amount, reason, returnId) : { ok: true, refunded: 0 };
    await client.query('UPDATE returns SET refunded = $2 WHERE id = $1', [returnId, result.refunded]);
    if (!result.ok) {
      // Провайдер отказал: сделанные части возврата сохраняем, позиции на склад не возвращаем.
      await client.query(`UPDATE returns SET status = 'failed' WHERE id = $1`, [returnId]);
      await client.query('COMMIT');
      return res.status(502).json({ error: 'Не удалось вернуть деньги полностью', returnId, refunded: result.refunded });
    }
    for (const i of items) {
      await client.query(
        'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [orderId, i.productId, i.quantity],
      );
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [i.productId, i.quantity]);
    }
    await client.query('COMMIT');
    notice = {
      userId: order.user_id,
      text: `По заказу №${orderId} оформлен возврат ${toDecimal(amount)} ${order.currency}. Причина: ${reason}.`,
    };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  const owner = await pool.query('SELECT email FROM users WHERE id = $1', [notice.userId]);
  notify(owner.rows[0].email, notice.text);
  res.status(201).json({ returnId, order: await loadOrder(orderId) });
});

// Платежи видят поддержка и администратор — только по заказам своего региона.
app.get('/payments', auth, allow('support', 'admin'), async (req, res) => {
  const user: User = res.locals.user;
  const r = await pool.query(
    `SELECT p.id, p.order_id AS "orderId", o.user_id AS "userId", p.method, p.provider_id AS "paymentId",
            p.amount, p.currency, p.status, o.status AS "orderStatus", p.paid_at AS "paidAt",
            p.refunded_amount AS "refundedAmount", p.refunded_at AS "refundedAt"
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1 ORDER BY p.id`,
    [user.region],
  );
  res.json(r.rows);
});

// Администратор назначает роль пользователю.
app.patch('/users/:id/role', auth, adminOnly, async (req, res) => {
  const { role } = req.body || {};
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'role: customer, manager, support или admin' });
  const r = await pool.query('UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role', [
    Number(req.params.id) || 0,
    role,
  ]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Пользователь не найден' });
  res.json(r.rows[0]);
});

// Администратор назначает регион пользователю.
app.patch('/users/:id/region', auth, adminOnly, async (req, res) => {
  const { region } = req.body || {};
  if (!isText(region)) return res.status(400).json({ error: 'region должен быть непустой строкой' });
  const r = await pool.query('UPDATE users SET region = $2 WHERE id = $1 RETURNING id, email, role, region', [
    Number(req.params.id) || 0,
    region.trim(),
  ]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Пользователь не найден' });
  res.json(r.rows[0]);
});

// Менеджер или администратор отмечает начало сборки (для неоплаченного или оплаченного заказа).
app.post('/orders/:id/start-assembly', auth, allow('manager', 'admin'), async (req, res) => {
  const orderId = Number(req.params.id) || 0;
  const found = await pool.query('SELECT delivery_region FROM orders WHERE id = $1', [orderId]);
  if (!found.rows[0] || !managesRegion(res.locals.user, found.rows[0].delivery_region)) {
    return res.status(404).json({ error: 'Заказ не найден' });
  }
  const r = await pool.query(
    `UPDATE orders SET assembly_started_at = now()
     WHERE id = $1 AND status IN ('new', 'paid') AND assembly_started_at IS NULL RETURNING id`,
    [orderId],
  );
  if (!r.rows[0]) {
    const o = await pool.query('SELECT status, assembly_started_at FROM orders WHERE id = $1', [orderId]);
    if (!o.rows[0]) return res.status(404).json({ error: 'Заказ не найден' });
    if (o.rows[0].assembly_started_at) return res.status(409).json({ error: 'Сборка уже начата' });
    return res.status(409).json({ error: `Нельзя начать сборку в статусе ${o.rows[0].status}` });
  }
  res.json(await loadOrder(orderId));
});

// Администратор отмечает оплаченный заказ доставленным; после этого отмена невозможна.
app.post('/orders/:id/deliver', auth, adminOnly, async (req, res) => {
  const orderId = Number(req.params.id) || 0;
  const found = await pool.query('SELECT delivery_region FROM orders WHERE id = $1', [orderId]);
  if (!found.rows[0] || !managesRegion(res.locals.user, found.rows[0].delivery_region)) {
    return res.status(404).json({ error: 'Заказ не найден' });
  }
  const r = await pool.query(
    `UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status = 'paid' RETURNING id`,
    [orderId],
  );
  if (!r.rows[0]) {
    const o = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    if (!o.rows[0]) return res.status(404).json({ error: 'Заказ не найден' });
    return res.status(409).json({ error: `Заказ нельзя доставить в статусе ${o.rows[0].status}` });
  }
  res.json(await loadOrder(orderId));
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Неверный JSON' });
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка' });
});
