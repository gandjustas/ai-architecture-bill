import express, { Request, Response, NextFunction } from "express";
import { Pool, PoolClient } from "pg";
import crypto from "crypto";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'buyer'
    );
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('buyer', 'manager', 'support', 'admin'));
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      price INT NOT NULL CHECK (price >= 0),
      stock INT NOT NULL CHECK (stock >= 0)
    );
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
    CREATE TABLE IF NOT EXISTS cart_items (
      user_id INT NOT NULL REFERENCES users(id),
      product_id INT NOT NULL REFERENCES products(id),
      quantity INT NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL,
      total INT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE orders DROP COLUMN IF EXISTS card_last4;
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_method;
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_id;
    ALTER TABLE orders DROP COLUMN IF EXISTS refund_id;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal INT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount INT NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
    UPDATE orders SET subtotal = total WHERE subtotal IS NULL;
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check
      CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));
    CREATE TABLE IF NOT EXISTS order_items (
      order_id INT NOT NULL REFERENCES orders(id),
      product_id INT NOT NULL REFERENCES products(id),
      quantity INT NOT NULL,
      price INT NOT NULL,
      PRIMARY KEY (order_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL REFERENCES orders(id),
      method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
      amount INT NOT NULL CHECK (amount > 0),
      currency TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'refunded')),
      provider_id TEXT NOT NULL,
      card_last4 TEXT,
      refund_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await pool.query(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin'`,
      [process.env.ADMIN_EMAIL, hashPassword(process.env.ADMIN_PASSWORD)]
    );
  }
}

function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + crypto.scryptSync(password, salt, 32).toString("hex");
}

function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const actual = crypto.scryptSync(password, salt, 32);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

const CURRENCIES = ["RUB", "USD", "EUR"];

// Минимальная сумма заказа для оплаты, в минимальных единицах валюты.
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Скидка 10% для заказов дороже 5000 рублей (или эквивалента: 100 USD, 100 EUR).
const BIG_ORDER_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };
const PROMO_CODES: Record<string, number> = { SALE20: 20 };

// Скидки не складываются: берётся большая, но не больше 50% суммы.
function calcDiscount(subtotal: number, currency: string, promoCode: string | null) {
  let percent = 0;
  if (subtotal > BIG_ORDER_THRESHOLD[currency]) percent = 10;
  if (promoCode) percent = Math.max(percent, PROMO_CODES[promoCode]);
  return Math.min(Math.round((subtotal * percent) / 100), Math.floor(subtotal / 2));
}

// Суммы хранятся в минимальных единицах (копейки, центы); у всех валют 2 знака.
function formatAmount(minor: number) {
  return (minor / 100).toFixed(2);
}

// Журнал вызовов платёжных заглушек (для проверки в тестах).
export const gatewayCalls: { call: string; amount: number | string; currency: string; reason?: string }[] = [];

// Заглушка платёжного шлюза: карта 4000000000000002 всегда отклоняется.
function chargeCard(cardNumber: string, amount: number, currency: string) {
  gatewayCalls.push({ call: "card.charge", amount, currency });
  if (cardNumber === "4000000000000002") return { ok: false };
  return { ok: true, transactionId: crypto.randomUUID(), amount, currency };
}

// Заглушка PayPal: свой API — сумма строкой в основных единицах валюты, ответ со статусом.
// Плательщик declined@paypal.test всегда получает отказ.
function paypalCreatePayment(request: { payerEmail: string; amount: { currency: string; value: string } }) {
  gatewayCalls.push({ call: "paypal.create", amount: request.amount.value, currency: request.amount.currency });
  if (request.payerEmail === "declined@paypal.test") return { id: null, status: "DECLINED" };
  return { id: "PAYID-" + crypto.randomUUID(), status: "COMPLETED" };
}

function refundCard(transactionId: string, amount: number, currency: string, reason: string) {
  gatewayCalls.push({ call: "card.refund", amount, currency, reason });
  return { ok: true, refundId: "card-refund-" + crypto.randomUUID(), transactionId, amount, currency };
}

function paypalRefundPayment(request: {
  paymentId: string;
  amount: { currency: string; value: string };
  noteToPayer: string;
}) {
  gatewayCalls.push({
    call: "paypal.refund",
    amount: request.amount.value,
    currency: request.amount.currency,
    reason: request.noteToPayer,
  });
  return { id: "REFUND-" + crypto.randomUUID(), status: "COMPLETED", paymentId: request.paymentId };
}

// Заглушка отправки уведомлений: сообщения складываются в массив.
export const sentNotifications: { to: string; text: string }[] = [];

function sendNotification(to: string, text: string) {
  sentNotifications.push({ to, text });
}

function isNonNegativeInt(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0;
}

async function inTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const ROLES = ["buyer", "manager", "support", "admin"];
type User = { id: number; email: string; role: "buyer" | "manager" | "support" | "admin"; region: string | null };

// Менеджер и администратор работают только с заказами своего региона доставки.
function canManageOrder(user: User, order: { delivery_region: string }) {
  return (user.role === "admin" || user.role === "manager") && !!user.region && order.delivery_region === user.region;
}

// Покупатель видит свои заказы; менеджер и администратор — ещё и заказы своего региона.
function canSeeOrder(user: User, order: { user_id: number; delivery_region: string }) {
  return order.user_id === user.id || canManageOrder(user, order);
}
type AuthRequest = Request & { user: User };

async function auth(req: Request, res: Response, next: NextFunction) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1`,
    [token]
  );
  if (!rows[0]) return res.status(401).json({ error: "unauthorized" });
  (req as AuthRequest).user = rows[0];
  next();
}

function adminOnly(req: Request, res: Response, next: NextFunction) {
  if ((req as AuthRequest).user.role !== "admin") return res.status(403).json({ error: "forbidden" });
  next();
}

async function getOrder(id: number) {
  const { rows } = await pool.query(`SELECT * FROM orders WHERE id = $1`, [id]);
  if (!rows[0]) return null;
  const items = await pool.query(
    `SELECT product_id, quantity, price FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [id]
  );
  const payments = await pool.query(
    `SELECT id, method, amount, currency, status, provider_id, card_last4, refund_id, created_at
     FROM payments WHERE order_id = $1 ORDER BY id`,
    [id]
  );
  const paidAmount = payments.rows.filter((p) => p.status === "succeeded").reduce((s, p) => s + p.amount, 0);
  return { ...rows[0], items: items.rows, payments: payments.rows, paid_amount: paidAmount };
}

export const app = express();
app.use(express.json());

// --- Пользователи ---

app.post("/register", async (req, res) => {
  const { email, password, region = null } = req.body || {};
  if (typeof email !== "string" || !email.includes("@") || typeof password !== "string" || password.length < 6) {
    return res.status(400).json({ error: "email and password (min 6 chars) required" });
  }
  if (region !== null && (typeof region !== "string" || !region.trim())) {
    return res.status(400).json({ error: "invalid region" });
  }
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING
     RETURNING id, email, role, region`,
    [email, hashPassword(password), region]
  );
  if (!rows[0]) return res.status(409).json({ error: "email already registered" });
  res.status(201).json(rows[0]);
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await pool.query(`SELECT * FROM users WHERE email = $1`, [email]);
  if (!rows[0] || typeof password !== "string" || !checkPassword(password, rows[0].password_hash)) {
    return res.status(401).json({ error: "invalid credentials" });
  }
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query(`INSERT INTO sessions (token, user_id) VALUES ($1, $2)`, [token, rows[0].id]);
  res.json({ token, user: { id: rows[0].id, email: rows[0].email, role: rows[0].role, region: rows[0].region } });
});

// Администратор назначает регион пользователя.
app.put("/users/:id/region", auth, adminOnly, async (req, res) => {
  const { region } = req.body || {};
  if (typeof region !== "string" || !region.trim()) return res.status(400).json({ error: "region required" });
  const { rows } = await pool.query(`UPDATE users SET region = $2 WHERE id = $1 RETURNING id, email, role, region`, [
    Number(req.params.id),
    region,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "user not found" });
  res.json(rows[0]);
});

// Администратор назначает роли.
app.put("/users/:id/role", auth, adminOnly, async (req, res) => {
  const { role } = req.body || {};
  if (!ROLES.includes(role)) return res.status(400).json({ error: "role must be buyer, manager, support or admin" });
  const { rows } = await pool.query(`UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, region`, [
    Number(req.params.id),
    role,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "user not found" });
  res.json(rows[0]);
});

// --- Каталог ---

app.get("/products", async (req, res) => {
  const { rows } = await pool.query(`SELECT * FROM products ORDER BY id`);
  res.json(rows);
});

app.get("/products/:id", async (req, res) => {
  const { rows } = await pool.query(`SELECT * FROM products WHERE id = $1`, [Number(req.params.id)]);
  if (!rows[0]) return res.status(404).json({ error: "product not found" });
  res.json(rows[0]);
});

app.post("/products", auth, adminOnly, async (req, res) => {
  const { name, price, stock, currency = "RUB" } = req.body || {};
  if (
    typeof name !== "string" ||
    !name ||
    !isNonNegativeInt(price) ||
    !isNonNegativeInt(stock) ||
    !CURRENCIES.includes(currency)
  ) {
    return res.status(400).json({ error: "name, price (minor units), stock and currency (RUB, USD, EUR) required" });
  }
  const { rows } = await pool.query(
    `INSERT INTO products (name, price, stock, currency) VALUES ($1, $2, $3, $4) RETURNING *`,
    [name, price, stock, currency]
  );
  res.status(201).json(rows[0]);
});

app.patch("/products/:id", auth, adminOnly, async (req, res) => {
  const { name, price, stock, currency } = req.body || {};
  if (
    (name !== undefined && (typeof name !== "string" || !name)) ||
    (price !== undefined && !isNonNegativeInt(price)) ||
    (stock !== undefined && !isNonNegativeInt(stock)) ||
    (currency !== undefined && !CURRENCIES.includes(currency))
  ) {
    return res.status(400).json({ error: "invalid product data" });
  }
  const { rows } = await pool.query(
    `UPDATE products SET name = COALESCE($2, name), price = COALESCE($3, price), stock = COALESCE($4, stock),
       currency = COALESCE($5, currency)
     WHERE id = $1 RETURNING *`,
    [Number(req.params.id), name ?? null, price ?? null, stock ?? null, currency ?? null]
  );
  if (!rows[0]) return res.status(404).json({ error: "product not found" });
  res.json(rows[0]);
});

// --- Корзина ---

app.get("/cart", auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.product_id, p.name, p.price, p.currency, c.quantity FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [(req as AuthRequest).user.id]
  );
  const total = rows.reduce((sum, r) => sum + r.price * r.quantity, 0);
  res.json({ items: rows, total, currency: rows[0]?.currency ?? null });
});

// Устанавливает количество товара в корзине; quantity = 0 удаляет позицию.
app.put("/cart/:productId", auth, async (req, res) => {
  const userId = (req as AuthRequest).user.id;
  const productId = Number(req.params.productId);
  const { quantity } = req.body || {};
  if (!isNonNegativeInt(quantity)) return res.status(400).json({ error: "quantity must be a non-negative integer" });
  if (quantity === 0) {
    await pool.query(`DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2`, [userId, productId]);
    return res.status(204).end();
  }
  const product = await pool.query(`SELECT stock, currency FROM products WHERE id = $1`, [productId]);
  if (!product.rows[0]) return res.status(404).json({ error: "product not found" });
  if (product.rows[0].stock < quantity) return res.status(409).json({ error: "not enough stock" });
  const other = await pool.query(
    `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3 LIMIT 1`,
    [userId, productId, product.rows[0].currency]
  );
  if (other.rows[0]) return res.status(409).json({ error: "cart contains products in another currency" });
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
    [userId, productId, quantity]
  );
  res.status(204).end();
});

app.delete("/cart/:productId", auth, async (req, res) => {
  await pool.query(`DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2`, [
    (req as AuthRequest).user.id,
    Number(req.params.productId),
  ]);
  res.status(204).end();
});

// --- Заказы ---

app.post("/orders", auth, async (req, res) => {
  const userId = (req as AuthRequest).user.id;
  const promoCode = (req.body || {}).promoCode ?? null;
  if (promoCode !== null && (typeof promoCode !== "string" || !Object.hasOwn(PROMO_CODES, promoCode))) {
    return res.status(400).json({ error: "unknown promo code" });
  }
  const address = (req.body || {}).deliveryAddress;
  if (
    !address ||
    typeof address.region !== "string" ||
    !address.region.trim() ||
    typeof address.address !== "string" ||
    !address.address.trim()
  ) {
    return res.status(400).json({ error: "deliveryAddress with region and address required" });
  }
  const orderId = await inTransaction(async (c) => {
    const cart = await c.query(
      `DELETE FROM cart_items WHERE user_id = $1 RETURNING product_id, quantity`,
      [userId]
    );
    if (cart.rows.length === 0) throw new HttpError(400, "cart is empty");
    const items = cart.rows.sort((a, b) => a.product_id - b.product_id);
    let subtotal = 0;
    const priced = [];
    for (const item of items) {
      const p = await c.query(
        `UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING price, currency`,
        [item.product_id, item.quantity]
      );
      if (!p.rows[0]) throw new HttpError(409, `not enough stock for product ${item.product_id}`);
      subtotal += p.rows[0].price * item.quantity;
      priced.push({ ...item, price: p.rows[0].price, currency: p.rows[0].currency });
    }
    const currency = priced[0].currency;
    if (priced.some((i) => i.currency !== currency)) {
      throw new HttpError(409, "cannot mix products in different currencies in one order");
    }
    const discount = calcDiscount(subtotal, currency, promoCode);
    const order = await c.query(
      `INSERT INTO orders (user_id, status, subtotal, discount, total, currency, promo_code, delivery_region, delivery_address)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [userId, subtotal, discount, subtotal - discount, currency, promoCode, address.region, address.address]
    );
    for (const item of priced) {
      await c.query(
        `INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)`,
        [order.rows[0].id, item.product_id, item.quantity, item.price]
      );
    }
    return order.rows[0].id;
  });
  res.status(201).json(await getOrder(orderId));
});

app.get("/orders", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const { rows } =
    user.role === "admin" || user.role === "manager"
      ? await pool.query(`SELECT id FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id`, [
          user.id,
          user.region,
        ])
      : await pool.query(`SELECT id FROM orders WHERE user_id = $1 ORDER BY id`, [user.id]);
  const orders = [];
  for (const r of rows) orders.push(await getOrder(r.id));
  res.json(orders);
});

app.get("/orders/:id", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const order = await getOrder(Number(req.params.id));
  if (!order || !canSeeOrder(user, order)) {
    return res.status(404).json({ error: "order not found" });
  }
  res.json(order);
});

// Платежи видят поддержка и администратор — только по заказам своего региона.
app.get("/payments", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  if (user.role !== "support" && user.role !== "admin") return res.status(403).json({ error: "forbidden" });
  const { rows } = await pool.query(
    `SELECT p.id, p.order_id, o.user_id, o.delivery_region, p.method, p.amount, p.currency, p.status, p.provider_id,
       p.card_last4, p.refund_id, p.created_at
     FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.delivery_region = $1 ORDER BY p.id`,
    [user.region]
  );
  res.json(rows);
});

app.post("/orders/:id/pay", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const { method, paypalEmail } = req.body || {};
  const cardNumber = String((req.body || {}).cardNumber || "").replace(/\s/g, "");
  if (method === "card") {
    if (!/^\d{12,19}$/.test(cardNumber)) return res.status(400).json({ error: "invalid card number" });
  } else if (method === "paypal") {
    if (typeof paypalEmail !== "string" || !paypalEmail.includes("@")) {
      return res.status(400).json({ error: "invalid paypal email" });
    }
  } else {
    return res.status(400).json({ error: "method must be card or paypal" });
  }
  // Сумма платежа необязательна: по умолчанию оплачивается весь остаток.
  const requested = (req.body || {}).amount;
  if (requested !== undefined && !(Number.isInteger(requested) && requested > 0)) {
    return res.status(400).json({ error: "amount must be a positive integer (minor units)" });
  }
  const orderId = Number(req.params.id);
  await inTransaction(async (c) => {
    const { rows } = await c.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = rows[0];
    if (!order || order.user_id !== user.id) throw new HttpError(404, "order not found");
    if (order.status !== "pending") throw new HttpError(409, `order is ${order.status}`);
    if (order.total < MIN_PAYMENT[order.currency]) {
      throw new HttpError(
        422,
        `order total must be at least ${formatAmount(MIN_PAYMENT[order.currency])} ${order.currency}`
      );
    }
    const paid = await c.query(
      `SELECT COALESCE(SUM(amount), 0)::int AS sum FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
      [orderId]
    );
    const remaining = order.total - paid.rows[0].sum;
    const amount = requested ?? remaining;
    if (amount > remaining) {
      throw new HttpError(422, `overpayment: remaining amount is ${formatAmount(remaining)} ${order.currency}`);
    }
    let providerId;
    if (method === "card") {
      const payment = chargeCard(cardNumber, amount, order.currency);
      if (!payment.ok) throw new HttpError(402, "payment declined");
      providerId = payment.transactionId;
    } else {
      const payment = paypalCreatePayment({
        payerEmail: paypalEmail,
        amount: { currency: order.currency, value: formatAmount(amount) },
      });
      if (payment.status !== "COMPLETED") throw new HttpError(402, "payment declined");
      providerId = payment.id;
    }
    await c.query(
      `INSERT INTO payments (order_id, method, amount, currency, status, provider_id, card_last4)
       VALUES ($1, $2, $3, $4, 'succeeded', $5, $6)`,
      [orderId, method, amount, order.currency, providerId, method === "card" ? cardNumber.slice(-4) : null]
    );
    if (amount === remaining) await c.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [orderId]);
  });
  res.json(await getOrder(orderId));
});

app.post("/orders/:id/cancel", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const orderId = Number(req.params.id);
  const reason = (req.body || {}).reason;
  if (typeof reason !== "string" || !reason.trim()) return res.status(400).json({ error: "reason is required" });
  const result = await inTransaction(async (c) => {
    const { rows } = await c.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = rows[0];
    // Покупатель отменяет свои заказы, менеджер и администратор — заказы своего региона.
    if (!order || !canSeeOrder(user, order)) throw new HttpError(404, "order not found");
    if (order.status !== "pending" && order.status !== "paid") {
      throw new HttpError(409, `order is ${order.status}`);
    }
    if (order.assembly_started_at) throw new HttpError(409, "order assembly has already started");
    // Возвращаем все успешные платежи (заказ мог быть оплачен частично) через их провайдеров.
    const payments = await c.query(`SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id`, [
      orderId,
    ]);
    let refunded = 0;
    for (const payment of payments.rows) {
      let refundId;
      if (payment.method === "card") {
        const refund = refundCard(payment.provider_id, payment.amount, payment.currency, reason);
        if (!refund.ok) throw new HttpError(502, "refund failed");
        refundId = refund.refundId;
      } else {
        const refund = paypalRefundPayment({
          paymentId: payment.provider_id,
          amount: { currency: payment.currency, value: formatAmount(payment.amount) },
          noteToPayer: reason,
        });
        if (refund.status !== "COMPLETED") throw new HttpError(502, "refund failed");
        refundId = refund.id;
      }
      await c.query(`UPDATE payments SET status = 'refunded', refund_id = $2 WHERE id = $1`, [payment.id, refundId]);
      refunded += payment.amount;
    }
    await c.query(
      `UPDATE products p SET stock = p.stock + oi.quantity FROM order_items oi
       WHERE oi.order_id = $1 AND oi.product_id = p.id`,
      [orderId]
    );
    await c.query(`UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`, [orderId, reason]);
    const owner = await c.query(`SELECT email FROM users WHERE id = $1`, [order.user_id]);
    return { email: owner.rows[0].email, refunded, currency: order.currency };
  });
  sendNotification(
    result.email,
    `Заказ №${orderId} отменён. Причина: ${reason}.` +
      (result.refunded > 0 ? ` Возвращено ${formatAmount(result.refunded)} ${result.currency}.` : "")
  );
  res.json(await getOrder(orderId));
});

// Начало сборки: выставляют менеджер или администратор своего региона. После этого заказ нельзя отменить.
app.post("/orders/:id/start-assembly", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  if (user.role !== "manager" && user.role !== "admin") return res.status(403).json({ error: "forbidden" });
  const orderId = Number(req.params.id);
  await inTransaction(async (c) => {
    const { rows } = await c.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = rows[0];
    if (!order || !canManageOrder(user, order)) throw new HttpError(404, "order not found");
    if (order.assembly_started_at) throw new HttpError(409, "assembly already started");
    if (order.status !== "pending" && order.status !== "paid") throw new HttpError(409, `order is ${order.status}`);
    await c.query(`UPDATE orders SET assembly_started_at = now() WHERE id = $1`, [orderId]);
  });
  res.json(await getOrder(orderId));
});

app.post("/orders/:id/deliver", auth, adminOnly, async (req, res) => {
  const user = (req as AuthRequest).user;
  const orderId = Number(req.params.id);
  await inTransaction(async (c) => {
    const { rows } = await c.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = rows[0];
    if (!order || !canManageOrder(user, order)) throw new HttpError(404, "order not found");
    if (order.status !== "paid") throw new HttpError(409, `order is ${order.status}`);
    await c.query(`UPDATE orders SET status = 'delivered' WHERE id = $1`, [orderId]);
  });
  res.json(await getOrder(orderId));
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "invalid json" });
  console.error(err);
  res.status(500).json({ error: "internal error" });
});
