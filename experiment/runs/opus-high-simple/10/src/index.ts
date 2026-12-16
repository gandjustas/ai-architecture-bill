import express, { Request, Response, NextFunction } from "express";
import { Pool, PoolClient, types } from "pg";
import crypto from "crypto";

// BIGINT (сумма заказа, count) отдаём как number
types.setTypeParser(20, Number);

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json());

// ---------- helpers ----------

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

function isInt(v: unknown, min: number): v is number {
  return Number.isInteger(v) && (v as number) >= min;
}

function idParam(req: Request): number | null {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function inTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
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

// Заглушка платёжного шлюза: карта, оканчивающаяся на 0000, отклоняется.
// Суммы везде в минимальных единицах валюты (копейки, центы), у всех трёх валют их 100 в единице.
const CURRENCIES = ["RUB", "USD", "EUR"];

async function chargeCard(cardNumber: string, amountKopecks: number, currency: string) {
  if (cardNumber.endsWith("0000")) return { ok: false as const };
  return { ok: true as const, paymentId: "pay_" + crypto.randomUUID(), amountKopecks, currency };
}

// Заглушка PayPal. Как у настоящего API: сумма — десятичная строка,
// сначала создаётся заказ PayPal со ссылкой для покупателя, после одобрения он «захватывается».
async function paypalCreateOrder(amount: { currency_code: string; value: string }) {
  const id = "PP-" + crypto.randomUUID();
  return { id, status: "CREATED", links: [{ rel: "approve", href: `https://paypal.example/checkout?token=${id}` }] };
}

async function paypalCaptureOrder(paypalOrderId: string) {
  return { id: paypalOrderId, status: "COMPLETED", capture_id: "CAP-" + crypto.randomUUID() };
}

async function refundCard(paymentId: string, amountKopecks: number, currency: string, reason: string) {
  return { ok: true as const, refundId: "ref_" + crypto.randomUUID(), paymentId, amountKopecks, currency, reason };
}

async function paypalRefundCapture(
  captureId: string,
  body: { amount: { currency_code: string; value: string }; note_to_payer: string }
) {
  return { id: "REF-" + crypto.randomUUID(), status: "COMPLETED", capture_id: captureId, ...body };
}

// Заглушка отправки уведомлений покупателю
async function sendNotification(email: string, text: string) {
  console.log(`[notify] ${email}: ${text}`);
}

function kopecksToDecimal(k: number): string {
  return `${Math.floor(k / 100)}.${String(k % 100).padStart(2, "0")}`;
}

// ---------- auth ----------

async function auth(req: Request, res: Response, next: NextFunction) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ error: "Нужна авторизация" });
  const { rows } = await db.query(
    "SELECT u.id, u.email, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1",
    [token]
  );
  if (!rows[0]) return res.status(401).json({ error: "Нужна авторизация" });
  res.locals.user = rows[0];
  res.locals.token = token;
  next();
}

// Роли: customer — свои заказы; manager — видит и отменяет заказы своего региона;
// support — видит платежи по заказам своего региона; admin — как manager, плюс управление товарами и пользователями.
const ROLES = ["customer", "manager", "support", "admin"];

function allow(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!roles.includes(res.locals.user.role)) return res.status(403).json({ error: "Недостаточно прав" });
    next();
  };
}

const adminOnly = allow("admin");

// Менеджер и администратор работают только с заказами своего региона доставки
function staffOfRegion(user: { role: string; region: string | null }, order: { delivery_region: string }) {
  return (user.role === "admin" || user.role === "manager") && !!user.region && user.region === order.delivery_region;
}

// Свой заказ видит каждый; чужой — менеджер и администратор того же региона
function canSeeOrder(user: any, order: any) {
  return order.user_id === user.id || staffOfRegion(user, order);
}

app.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || !email.includes("@") || typeof password !== "string" || password.length < 8) {
    return res.status(400).json({ error: "Нужны email и пароль не короче 8 символов" });
  }
  try {
    const { rows } = await db.query(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, role",
      [email.toLowerCase(), hashPassword(password)]
    );
    res.status(201).json(rows[0]);
  } catch (e: any) {
    if (e.code === "23505") return res.status(409).json({ error: "Email уже занят" });
    throw e;
  }
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Нужны email и пароль" });
  }
  const { rows } = await db.query("SELECT id, password_hash FROM users WHERE email = $1", [email.toLowerCase()]);
  if (!rows[0] || !checkPassword(password, rows[0].password_hash)) {
    return res.status(401).json({ error: "Неверный email или пароль" });
  }
  const token = crypto.randomBytes(32).toString("hex");
  await db.query("INSERT INTO sessions (token, user_id) VALUES ($1, $2)", [token, rows[0].id]);
  res.json({ token });
});

app.post("/logout", auth, async (req, res) => {
  await db.query("DELETE FROM sessions WHERE token = $1", [res.locals.token]);
  res.status(204).end();
});

app.get("/me", auth, (req, res) => {
  res.json(res.locals.user);
});

// Администратор назначает пользователю роль и/или регион. Body: {role?, region?}
app.patch("/users/:id", auth, adminOnly, async (req, res) => {
  const { role, region } = req.body ?? {};
  if (role !== undefined && !ROLES.includes(role)) {
    return res.status(400).json({ error: "role: customer, manager, support или admin" });
  }
  if (region !== undefined && (typeof region !== "string" || !region.trim())) {
    return res.status(400).json({ error: "region — непустая строка" });
  }
  const { rows } = await db.query(
    `UPDATE users SET role = COALESCE($2, role), region = COALESCE($3, region)
     WHERE id = $1 RETURNING id, email, role, region`,
    [idParam(req), role ?? null, region?.trim() ?? null]
  );
  if (!rows[0]) return res.status(404).json({ error: "Пользователь не найден" });
  res.json(rows[0]);
});

// ---------- catalog ----------

app.get("/products", async (req, res) => {
  const { rows } = await db.query("SELECT id, name, price_kopecks, currency, stock FROM products ORDER BY id");
  res.json(rows);
});

app.post("/products", auth, adminOnly, async (req, res) => {
  const { name, price_kopecks, currency, stock } = req.body ?? {};
  if (
    typeof name !== "string" ||
    !name ||
    !isInt(price_kopecks, 0) ||
    !CURRENCIES.includes(currency) ||
    !isInt(stock, 0)
  ) {
    return res.status(400).json({ error: "Нужны name, price_kopecks >= 0, currency (RUB/USD/EUR), stock >= 0" });
  }
  const { rows } = await db.query(
    "INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *",
    [name, price_kopecks, currency, stock]
  );
  res.status(201).json(rows[0]);
});

app.patch("/products/:id", auth, adminOnly, async (req, res) => {
  const id = idParam(req);
  const { name, price_kopecks, currency, stock } = req.body ?? {};
  if (
    !id ||
    (name !== undefined && (typeof name !== "string" || !name)) ||
    (price_kopecks !== undefined && !isInt(price_kopecks, 0)) ||
    (currency !== undefined && !CURRENCIES.includes(currency)) ||
    (stock !== undefined && !isInt(stock, 0))
  ) {
    return res.status(400).json({ error: "Неверные данные" });
  }
  const { rows } = await db.query(
    `UPDATE products SET
       name = COALESCE($2, name),
       price_kopecks = COALESCE($3, price_kopecks),
       currency = COALESCE($4, currency),
       stock = COALESCE($5, stock)
     WHERE id = $1 RETURNING *`,
    [id, name ?? null, price_kopecks ?? null, currency ?? null, stock ?? null]
  );
  if (!rows[0]) return res.status(404).json({ error: "Товар не найден" });
  res.json(rows[0]);
});

// ---------- cart ----------

app.get("/cart", auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT c.product_id, p.name, p.price_kopecks, p.currency, c.quantity,
            p.price_kopecks::bigint * c.quantity AS sum_kopecks
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [res.locals.user.id]
  );
  // Обычно валюта одна; несколько бывает, только если админ сменил валюту товара — тогда заказ не оформится
  const totals: Record<string, number> = {};
  for (const r of rows) totals[r.currency] = (totals[r.currency] ?? 0) + r.sum_kopecks;
  res.json({ items: rows, totals_kopecks: totals });
});

// Установить количество товара в корзине (0 — убрать)
app.put("/cart/:id", auth, async (req, res) => {
  const productId = idParam(req);
  const { quantity } = req.body ?? {};
  if (!productId || !isInt(quantity, 0)) return res.status(400).json({ error: "Нужно целое quantity >= 0" });

  if (quantity === 0) {
    await db.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [res.locals.user.id, productId]);
    return res.status(204).end();
  }
  const product = await db.query("SELECT id, currency FROM products WHERE id = $1", [productId]);
  if (!product.rows[0]) return res.status(404).json({ error: "Товар не найден" });

  const other = await db.query(
    `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3 LIMIT 1`,
    [res.locals.user.id, productId, product.rows[0].currency]
  );
  if (other.rows[0]) return res.status(409).json({ error: "В корзине товары в другой валюте" });

  await db.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [res.locals.user.id, productId, quantity]
  );
  res.status(204).end();
});

app.delete("/cart/:id", auth, async (req, res) => {
  await db.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [
    res.locals.user.id,
    idParam(req),
  ]);
  res.status(204).end();
});

// ---------- orders ----------

// Порог скидки 10% — «больше 5000 рублей» и эквивалент в USD/EUR (по тому же курсу, что и минимальная сумма: 100 RUB = 2 USD/EUR)
const BIG_ORDER_KOPECKS: Record<string, number> = { RUB: 5000_00, USD: 100_00, EUR: 100_00 };
const PROMO_CODES: Record<string, number> = { SALE20: 20 }; // промокод → скидка в процентах
const MAX_DISCOUNT_PERCENT = 50;

// Скидки не складываются: берётся большая, но не больше 50% суммы. Округление скидки вниз.
function calcDiscount(subtotal: number, currency: string, promoCode: string): number {
  const bigOrderPercent = subtotal > BIG_ORDER_KOPECKS[currency] ? 10 : 0;
  const promoPercent = PROMO_CODES[promoCode] ?? 0;
  const percent = Math.min(Math.max(bigOrderPercent, promoPercent), MAX_DISCOUNT_PERCENT);
  return Math.floor((subtotal * percent) / 100);
}

// Оформление заказа из корзины.
// Body: {delivery_address: {region, city, street, ...}, promo_code?}. Регион доставки берётся из адреса.
app.post("/orders", auth, async (req, res) => {
  const userId = res.locals.user.id;
  const promoCode = typeof req.body?.promo_code === "string" ? req.body.promo_code.trim().toUpperCase() : "";
  if (promoCode && !PROMO_CODES[promoCode]) return res.status(400).json({ error: "Неизвестный промокод" });

  const address = req.body?.delivery_address;
  const isText = (v: unknown) => typeof v === "string" && v.trim() !== "";
  if (!address || typeof address !== "object" || !isText(address.region) || !isText(address.city) || !isText(address.street)) {
    return res.status(400).json({ error: "Нужен delivery_address с полями region, city, street" });
  }
  const region = address.region.trim();

  const order = await inTransaction(async (c) => {
    // Блокируем строки корзины и товаров в одном порядке, чтобы не было гонок и дедлоков
    const { rows: items } = await c.query(
      `SELECT c.product_id, c.quantity, p.price_kopecks, p.currency, p.stock, p.name
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY c.product_id FOR UPDATE`,
      [userId]
    );
    if (items.length === 0) throw new HttpError(400, "Корзина пуста");

    const currency = items[0].currency;
    if (items.some((i) => i.currency !== currency)) {
      throw new HttpError(409, "В одном заказе нельзя смешивать товары в разных валютах");
    }

    const missing = items.filter((i) => i.stock < i.quantity);
    if (missing.length > 0) {
      throw new HttpError(409, "Недостаточно на складе: " + missing.map((i) => i.name).join(", "));
    }

    const subtotal = items.reduce((s, i) => s + i.price_kopecks * i.quantity, 0);
    const discount = calcDiscount(subtotal, currency, promoCode);
    const { rows } = await c.query(
      `INSERT INTO orders (user_id, status, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, currency,
                           delivery_address, delivery_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [userId, subtotal, discount, subtotal - discount, promoCode || null, currency, { ...address, region }, region]
    );
    for (const i of items) {
      await c.query("UPDATE products SET stock = stock - $2 WHERE id = $1", [i.product_id, i.quantity]);
      await c.query(
        "INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)",
        [rows[0].id, i.product_id, i.quantity, i.price_kopecks]
      );
    }
    await c.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return rows[0];
  });
  res.status(201).json(order);
});

app.get("/orders", auth, async (req, res) => {
  const user = res.locals.user;
  // Свои заказы + (для менеджера и администратора) заказы своего региона
  const regionScoped = (user.role === "admin" || user.role === "manager") && user.region;
  const { rows } = await db.query(
    "SELECT * FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id DESC",
    [user.id, regionScoped ? user.region : null]
  );
  res.json(rows);
});

app.get("/orders/:id", auth, async (req, res) => {
  const user = res.locals.user;
  const { rows } = await db.query("SELECT * FROM orders WHERE id = $1", [idParam(req)]);
  const order = rows[0];
  if (!order || !canSeeOrder(user, order)) {
    return res.status(404).json({ error: "Заказ не найден" });
  }
  const items = await db.query(
    `SELECT oi.product_id, p.name, oi.quantity, oi.returned_quantity, oi.price_kopecks
     FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1 ORDER BY oi.product_id`,
    [order.id]
  );
  const payments = await db.query("SELECT * FROM payments WHERE order_id = $1 ORDER BY id", [order.id]);
  const returns = await db.query("SELECT * FROM returns WHERE order_id = $1 ORDER BY id", [order.id]);
  const refunds = await db.query("SELECT * FROM refunds WHERE order_id = $1 ORDER BY id", [order.id]);
  res.json({ ...order, items: items.rows, payments: payments.rows, returns: returns.rows, refunds: refunds.rows });
});

// Минимальная сумма заказа для оплаты, в минимальных единицах валюты
const MIN_PAYMENT_KOPECKS: Record<string, number> = { RUB: 100_00, USD: 2_00, EUR: 2_00 };

// Блокирует заказ покупателя, который можно оплатить, или бросает ошибку
async function lockPendingOrder(c: PoolClient, orderId: number | null, userId: number) {
  const { rows } = await c.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
  const order = rows[0];
  if (!order || order.user_id !== userId) throw new HttpError(404, "Заказ не найден");
  if (order.status !== "pending") throw new HttpError(409, "Заказ уже оплачен или отменён");
  const min = MIN_PAYMENT_KOPECKS[order.currency];
  if (order.total_kopecks < min) {
    throw new HttpError(422, `Минимальная сумма для оплаты — ${kopecksToDecimal(min)} ${order.currency}`);
  }
  return order;
}

// Сумма успешных платежей заказа
async function paidAmount(c: PoolClient, orderId: number): Promise<number> {
  const { rows } = await c.query(
    "SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
    [orderId]
  );
  return rows[0].paid;
}

// Если успешных платежей хватает на всю сумму — заказ оплачен. Возвращает оплаченную сумму.
async function markPaidIfComplete(c: PoolClient, order: any): Promise<number> {
  const paid = await paidAmount(c, order.id);
  if (paid >= order.total_kopecks) await c.query("UPDATE orders SET status = 'paid' WHERE id = $1", [order.id]);
  return paid;
}

// Платёж по заказу. Их может быть несколько, разными способами; сумма платежей не может превысить сумму заказа.
// Body: {method: "card" | "paypal", amount_kopecks? (по умолчанию — весь остаток), card_number? (для карты)}.
// Карта списывается сразу; PayPal возвращает ссылку, после одобрения нужен /orders/:id/payments/:paymentId/capture.
app.post("/orders/:id/pay", auth, async (req, res) => {
  const user = res.locals.user;
  const { method, amount_kopecks } = req.body ?? {};
  if (method !== "card" && method !== "paypal") return res.status(400).json({ error: "method: card или paypal" });
  if (amount_kopecks !== undefined && !isInt(amount_kopecks, 1)) {
    return res.status(400).json({ error: "amount_kopecks — целое число больше 0" });
  }
  const cardNumber = String(req.body?.card_number ?? "").replace(/\s/g, "");
  if (method === "card" && !/^\d{12,19}$/.test(cardNumber)) {
    return res.status(400).json({ error: "Неверный номер карты" });
  }

  const result = await inTransaction(async (c) => {
    const order = await lockPendingOrder(c, idParam(req), user.id);
    const remaining = order.total_kopecks - (await paidAmount(c, order.id));
    const amount: number = amount_kopecks ?? remaining;
    if (amount > remaining) {
      throw new HttpError(422, `Переплата запрещена: осталось оплатить ${kopecksToDecimal(remaining)} ${order.currency}`);
    }

    if (method === "card") {
      const charge = await chargeCard(cardNumber, amount, order.currency);
      if (!charge.ok) throw new HttpError(402, "Платёж отклонён");
      const { rows } = await c.query(
        `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, provider_id)
         VALUES ($1, 'card', $2, $3, 'succeeded', $4) RETURNING *`,
        [order.id, amount, order.currency, charge.paymentId]
      );
      const paid = await markPaidIfComplete(c, order);
      return { payment: rows[0], paid_kopecks: paid, remaining_kopecks: order.total_kopecks - paid };
    }

    const pp = await paypalCreateOrder({ currency_code: order.currency, value: kopecksToDecimal(amount) });
    const { rows } = await c.query(
      `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, paypal_order_id)
       VALUES ($1, 'paypal', $2, $3, 'pending', $4) RETURNING *`,
      [order.id, amount, order.currency, pp.id]
    );
    return { payment: rows[0], approve_url: pp.links.find((l) => l.rel === "approve")!.href };
  });
  res.json(result);
});

// Вызывается после того, как покупатель одобрил платёж на стороне PayPal
app.post("/orders/:id/payments/:paymentId/capture", auth, async (req, res) => {
  const user = res.locals.user;
  const result = await inTransaction(async (c) => {
    const order = await lockPendingOrder(c, idParam(req), user.id);
    const { rows } = await c.query(
      "SELECT * FROM payments WHERE id = $1 AND order_id = $2 AND method = 'paypal' AND status = 'pending'",
      [Number(req.params.paymentId) || null, order.id]
    );
    const payment = rows[0];
    if (!payment) throw new HttpError(404, "Ожидающий платёж PayPal не найден");

    // Пока покупатель одобрял PayPal, заказ могли доплатить другим способом
    const remaining = order.total_kopecks - (await paidAmount(c, order.id));
    if (payment.amount_kopecks > remaining) {
      throw new HttpError(422, `Переплата запрещена: осталось оплатить ${kopecksToDecimal(remaining)} ${order.currency}`);
    }

    const capture = await paypalCaptureOrder(payment.paypal_order_id);
    if (capture.status !== "COMPLETED") throw new HttpError(402, "PayPal не подтвердил оплату");
    const updated = await c.query(
      "UPDATE payments SET status = 'succeeded', provider_id = $2 WHERE id = $1 RETURNING *",
      [payment.id, capture.capture_id]
    );
    const paid = await markPaidIfComplete(c, order);
    return { payment: updated.rows[0], paid_kopecks: paid, remaining_kopecks: order.total_kopecks - paid };
  });
  res.json(result);
});

// Возврат части или всего платежа через того провайдера, которым платили. Возвращает id возврата или null при отказе.
async function refundPayment(p: any, amount: number, reason: string): Promise<string | null> {
  if (p.method === "card") {
    const r = await refundCard(p.provider_id, amount, p.currency, reason);
    return r.ok ? r.refundId : null;
  }
  const r = await paypalRefundCapture(p.provider_id, {
    amount: { currency_code: p.currency, value: kopecksToDecimal(amount) },
    note_to_payer: reason,
  });
  return r.status === "COMPLETED" ? r.id : null;
}

// Сколько ещё можно вернуть по успешным платежам заказа
async function refundableAmount(c: PoolClient, orderId: number): Promise<number> {
  const { rows } = await c.query(
    `SELECT COALESCE(SUM(amount_kopecks - refunded_kopecks), 0)::bigint AS refundable
     FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId]
  );
  return rows[0].refundable;
}

// Распределяет возврат суммы по успешным платежам заказа (по порядку, каждый — через своего провайдера).
// Возвращает фактически возвращённую сумму: она меньше запрошенной, если провайдер отказал.
// Заказ должен быть заблокирован вызывающим.
async function refundAcrossPayments(
  c: PoolClient,
  order: any,
  amount: number,
  reason: string,
  returnId: number | null
): Promise<number> {
  const { rows: payments } = await c.query(
    "SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' AND refunded_kopecks < amount_kopecks ORDER BY id",
    [order.id]
  );
  let left = amount;
  for (const p of payments) {
    if (left <= 0) break;
    const part = Math.min(left, p.amount_kopecks - p.refunded_kopecks);
    const providerRefundId = await refundPayment(p, part, reason);
    if (!providerRefundId) break;
    await c.query(
      `INSERT INTO refunds (order_id, return_id, payment_id, amount_kopecks, currency, provider_refund_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [order.id, returnId, p.id, part, p.currency, providerRefundId, reason]
    );
    await c.query(
      `UPDATE payments SET refunded_kopecks = refunded_kopecks + $2,
         status = CASE WHEN refunded_kopecks + $2 = amount_kopecks THEN 'refunded' ELSE status END
       WHERE id = $1`,
      [p.id, part]
    );
    left -= part;
  }
  return amount - left;
}

// Отмена неоплаченного или оплаченного заказа, пока не началась сборка. Body: {reason}.
// Всё, что ещё не возвращено по успешным платежам, возвращается, каждый платёж — через своего провайдера.
app.post("/orders/:id/cancel", auth, async (req, res) => {
  const user = res.locals.user;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason) return res.status(400).json({ error: "Нужна причина отмены (reason)" });

  const result = await inTransaction(async (c) => {
    const { rows } = await c.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [idParam(req)]);
    const order = rows[0];
    // Отменить может владелец или менеджер/администратор региона доставки
    if (!order || !canSeeOrder(user, order)) throw new HttpError(404, "Заказ не найден");
    if (order.status !== "pending" && order.status !== "paid") {
      throw new HttpError(409, "Отменить нельзя: заказ уже доставлен или отменён");
    }
    if (order.assembly_started_at) throw new HttpError(409, "Отменить нельзя: сборка заказа уже началась");

    const toRefund = await refundableAmount(c, order.id);
    const refunded = await refundAcrossPayments(c, order, toRefund, reason, null);
    if (refunded < toRefund) {
      // Уже сделанные возвраты сохраняем (транзакция закоммитится), заказ остаётся неотменённым —
      // повторная отмена вернёт остаток.
      await c.query("UPDATE orders SET status = 'pending' WHERE id = $1", [order.id]);
      return { failed: true as const };
    }
    await c.query("UPDATE payments SET status = 'cancelled' WHERE order_id = $1 AND status = 'pending'", [order.id]);

    // На склад возвращаем то, что ещё не вернули частичными возвратами
    await c.query(
      `UPDATE products p SET stock = p.stock + (oi.quantity - oi.returned_quantity)
       FROM order_items oi WHERE oi.order_id = $1 AND p.id = oi.product_id`,
      [order.id]
    );
    const updated = await c.query(
      "UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1 RETURNING *",
      [order.id, reason]
    );
    return { failed: false as const, order: updated.rows[0], refunded };
  });

  if (result.failed) {
    return res.status(502).json({ error: "Провайдер не выполнил возврат. Уже возвращённые платежи учтены, повторите отмену" });
  }
  const order = result.order;
  const owner = await db.query("SELECT email FROM users WHERE id = $1", [order.user_id]);
  const text =
    result.refunded > 0
      ? `Заказ №${order.id} отменён. Причина: ${reason}. Возвращено ${kopecksToDecimal(result.refunded)} ${order.currency}.`
      : `Заказ №${order.id} отменён. Причина: ${reason}.`;
  await sendNotification(owner.rows[0].email, text).catch((e) => console.error("Уведомление не отправлено", e));

  res.json({ ...order, refunded_kopecks: result.refunded });
});

// ---------- частичные возвраты ----------

// Сумма к возврату за позиции с учётом скидки заказа: доля от total пропорционально «цена × количество».
// Считается нарастающим итогом (вернуть всё = ровно total), поэтому округления не дают вернуть больше оплаченного.
function netOfDiscount(gross: number, order: any): number {
  if (order.subtotal_kopecks === 0) return 0;
  return Number((BigInt(gross) * BigInt(order.total_kopecks)) / BigInt(order.subtotal_kopecks));
}

// Менеджер или администратор региона возвращает деньги за часть позиций, не отменяя заказ.
// Body: {items: [{product_id, quantity}], reason}
app.post("/orders/:id/returns", auth, allow("manager", "admin"), async (req, res) => {
  const user = res.locals.user;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const requested = req.body?.items;
  if (!reason) return res.status(400).json({ error: "Нужна причина возврата (reason)" });
  if (
    !Array.isArray(requested) ||
    requested.length === 0 ||
    requested.some((i: any) => !isInt(i?.product_id, 1) || !isInt(i?.quantity, 1)) ||
    new Set(requested.map((i: any) => i.product_id)).size !== requested.length
  ) {
    return res.status(400).json({ error: "items: непустой список {product_id, quantity > 0} без повторов" });
  }

  const result = await inTransaction(async (c) => {
    const { rows } = await c.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [idParam(req)]);
    const order = rows[0];
    if (!order || !staffOfRegion(user, order)) throw new HttpError(404, "Заказ не найден");
    if (order.status !== "paid" && order.status !== "delivered") {
      throw new HttpError(409, "Вернуть деньги за позиции можно только у оплаченного или доставленного заказа");
    }

    const { rows: orderItems } = await c.query("SELECT * FROM order_items WHERE order_id = $1", [order.id]);
    const alreadyReturnedGross = orderItems.reduce((s, i) => s + i.returned_quantity * i.price_kopecks, 0);
    let gross = 0;
    for (const r of requested) {
      const item = orderItems.find((i) => i.product_id === r.product_id);
      if (!item) throw new HttpError(400, `Товара ${r.product_id} нет в заказе`);
      if (r.quantity > item.quantity - item.returned_quantity) {
        throw new HttpError(409, `Товар ${r.product_id}: можно вернуть не больше ${item.quantity - item.returned_quantity} шт.`);
      }
      gross += r.quantity * item.price_kopecks;
    }

    const amount = netOfDiscount(alreadyReturnedGross + gross, order) - netOfDiscount(alreadyReturnedGross, order);
    if (amount > (await refundableAmount(c, order.id))) {
      throw new HttpError(409, "Сумма возврата больше, чем осталось оплаченного");
    }

    for (const r of requested) {
      await c.query(
        "UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2",
        [order.id, r.product_id, r.quantity]
      );
      await c.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [r.product_id, r.quantity]);
    }
    const ret = await c.query(
      `INSERT INTO returns (order_id, items, amount_kopecks, reason, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [order.id, JSON.stringify(requested.map((r: any) => ({ product_id: r.product_id, quantity: r.quantity }))), amount, reason, user.id]
    );
    const refunded = await refundAcrossPayments(c, order, amount, reason, ret.rows[0].id);
    const updated = await c.query("UPDATE returns SET refunded_kopecks = $2 WHERE id = $1 RETURNING *", [
      ret.rows[0].id,
      refunded,
    ]);
    return updated.rows[0];
  });

  if (result.refunded_kopecks < result.amount_kopecks) {
    return res.status(502).json({
      error: "Провайдер вернул не всю сумму. Позиции возвращены на склад; остаток денег — через /orders/:id/returns/:returnId/retry",
      return: result,
    });
  }
  res.status(201).json(result);
});

// Довернуть деньги по возврату, если провайдер в прошлый раз отказал
app.post("/orders/:id/returns/:returnId/retry", auth, allow("manager", "admin"), async (req, res) => {
  const user = res.locals.user;
  const result = await inTransaction(async (c) => {
    const { rows } = await c.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [idParam(req)]);
    const order = rows[0];
    if (!order || !staffOfRegion(user, order)) throw new HttpError(404, "Заказ не найден");
    const { rows: rets } = await c.query("SELECT * FROM returns WHERE id = $1 AND order_id = $2", [
      Number(req.params.returnId) || null,
      order.id,
    ]);
    const ret = rets[0];
    if (!ret) throw new HttpError(404, "Возврат не найден");
    const left = ret.amount_kopecks - ret.refunded_kopecks;
    if (left === 0) throw new HttpError(409, "Деньги по этому возврату уже возвращены");

    const refunded = await refundAcrossPayments(c, order, left, ret.reason, ret.id);
    const updated = await c.query(
      "UPDATE returns SET refunded_kopecks = refunded_kopecks + $2 WHERE id = $1 RETURNING *",
      [ret.id, refunded]
    );
    return updated.rows[0];
  });
  if (result.refunded_kopecks < result.amount_kopecks) {
    return res.status(502).json({ error: "Провайдер снова вернул не всю сумму", return: result });
  }
  res.json(result);
});

// Платежи по заказам своего региона — для поддержки (только просмотр; возвраты делает отмена заказа, она поддержке недоступна)
app.get("/payments", auth, allow("support", "admin"), async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.*, u.email, o.status AS order_status, o.total_kopecks AS order_total_kopecks,
            o.delivery_region, o.cancel_reason
     FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
     WHERE o.delivery_region = $1
     ORDER BY p.id DESC`,
    [res.locals.user.region]
  );
  res.json(rows);
});

// Менеджер или администратор региона отмечает, что сборка заказа началась. После этого заказ не отменить.
app.post("/orders/:id/start-assembly", auth, allow("manager", "admin"), async (req, res) => {
  const { rows } = await db.query(
    `UPDATE orders SET assembly_started_at = now()
     WHERE id = $1 AND delivery_region = $2 AND status IN ('pending', 'paid') AND assembly_started_at IS NULL
     RETURNING *`,
    [idParam(req), res.locals.user.region]
  );
  if (!rows[0]) {
    return res.status(409).json({ error: "Сборку можно начать только у активного заказа своего региона, где она ещё не начата" });
  }
  res.json(rows[0]);
});

// Администратор региона отмечает оплаченный заказ доставленным
app.post("/orders/:id/deliver", auth, adminOnly, async (req, res) => {
  const { rows } = await db.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND delivery_region = $2 AND status = 'paid' RETURNING *",
    [idParam(req), res.locals.user.region]
  );
  if (!rows[0]) return res.status(409).json({ error: "Доставленным можно отметить только оплаченный заказ своего региона" });
  res.json(rows[0]);
});

// ---------- errors ----------

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Неверный JSON" });
  console.error(err);
  res.status(500).json({ error: "Внутренняя ошибка" });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Listening on ${port}`));
