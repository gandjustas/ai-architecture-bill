import express, { NextFunction, Request, Response } from "express";
import { Pool } from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const SECRET = process.env.JWT_SECRET || "dev-secret";

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0),
      stock INTEGER NOT NULL CHECK (stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      user_id INTEGER NOT NULL REFERENCES users(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('new', 'paid', 'delivered', 'cancelled')),
      total INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_id INTEGER NOT NULL REFERENCES orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      price INTEGER NOT NULL,
      PRIMARY KEY (order_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      method TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      currency TEXT NOT NULL,
      ref TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal INTEGER;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payment_id INTEGER;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('new', 'paid', 'delivered', 'cancelled'));
    CREATE TABLE IF NOT EXISTS refunds (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      provider TEXT NOT NULL,
      amount INTEGER NOT NULL,
      ref TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      message TEXT NOT NULL
    );
  `);
}

// Платёжный шлюз-заглушка: карта, оканчивающаяся на 0000, отклоняется.
function chargeCard(cardNumber: string, amount: number, currency: string): boolean {
  return /^\d{16}$/.test(cardNumber) && !cardNumber.endsWith("0000") && amount >= 0 && !!currency;
}

// Шлюз PayPal-заглушка: свой API (аккаунт и сумма в формате "рубли.копейки"), аккаунт decline@... отклоняется.
function paypalCapture(account: string, value: string, currencyCode: string): { status: string; id: string } {
  const ok = /^\S+@\S+$/.test(account) && !account.startsWith("decline@") && Number(value) >= 0 && !!currencyCode;
  return { status: ok ? "COMPLETED" : "DECLINED", id: "PAYPAL-" + Date.now() };
}

// Возвраты в заглушках шлюзов: у карты и PayPal разные вызовы.
function refundCard(paymentRef: string, kopecks: number, currency: string, reason: string): string {
  return `CARD-REFUND-${paymentRef}-${kopecks}-${currency}`;
}
function paypalRefund(captureId: string, value: string, currencyCode: string, note: string): { status: string; id: string } {
  return { status: "COMPLETED", id: `PAYPAL-REFUND-${captureId}-${value}-${currencyCode}` };
}

// Отправка уведомления - заглушка: только сохраняем его в таблицу.
async function notify(client: { query: Pool["query"] }, userId: number, message: string) {
  await client.query("INSERT INTO notifications (user_id, message) VALUES ($1, $2)", [userId, message]);
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type User = { id: number; role: string; region: string | null };
type AuthRequest = Request & { user: User };

function auth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  try {
    (req as AuthRequest).user = jwt.verify(header.replace("Bearer ", ""), SECRET) as User;
    next();
  } catch {
    next(new HttpError(401, "Требуется авторизация"));
  }
}

function adminOnly(req: Request, _res: Response, next: NextFunction) {
  if ((req as AuthRequest).user.role !== "admin") return next(new HttpError(403, "Только для администратора"));
  next();
}

const CURRENCIES = ["RUB", "USD", "EUR"];
// Минимальная сумма оплаты в минимальных единицах валюты: 100 руб., 2 USD, 2 EUR
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };
// Порог скидки 10%: 5000 руб. (или 100 USD/EUR) в минимальных единицах
const BIG_ORDER_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

// Скидка в минимальных единицах: берём большую из скидок (не складываем), но не больше 50% суммы
function calcDiscount(subtotal: number, currency: string, promoCode: string | null): number {
  let percent = 0;
  if (subtotal > BIG_ORDER_THRESHOLD[currency]) percent = 10;
  if (promoCode === "SALE20") percent = 20;
  percent = Math.min(percent, 50);
  return Math.floor((subtotal * percent) / 100);
}

// Добавляет к заказу его успешные платежи и оплаченную сумму
async function withPayments(order: any) {
  const payments = (await pool.query("SELECT id, method, amount, currency, ref FROM payments WHERE order_id = $1 ORDER BY id", [order.id])).rows;
  const refunded = (await pool.query("SELECT COALESCE(SUM(amount), 0) AS s FROM refunds WHERE order_id = $1", [order.id])).rows[0].s;
  return { ...order, payments, paid_amount: payments.reduce((sum, p) => sum + p.amount, 0), refunded_amount: Number(refunded) };
}

// Платежи заказа с суммой, которую по ним ещё можно вернуть
async function refundablePayments(client: { query: Pool["query"] }, orderId: number) {
  const r = await client.query(
    `SELECT p.*, p.amount - COALESCE((SELECT SUM(f.amount) FROM refunds f WHERE f.payment_id = p.id), 0) AS refundable
     FROM payments p WHERE p.order_id = $1 ORDER BY p.id`,
    [orderId]
  );
  return r.rows.map((p) => ({ ...p, refundable: Number(p.refundable) }));
}

// Возвращает деньги по платежу тем же провайдером, которым платили
async function refundPayment(client: { query: Pool["query"] }, orderId: number, pay: any, amount: number, reason: string | null) {
  const ref = pay.method === "paypal"
    ? paypalRefund(pay.ref, (amount / 100).toFixed(2), pay.currency, reason ?? "").id
    : refundCard(pay.ref, amount, pay.currency, reason ?? "");
  await client.query(
    "INSERT INTO refunds (order_id, payment_id, provider, amount, currency, ref, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [orderId, pay.id, pay.method, amount, pay.currency, ref, reason]
  );
}

const ROLES = ["customer", "manager", "support", "admin"];
// Заказ видит его владелец, а также менеджер и администратор того же региона, что и регион доставки.
// Покупатель и поддержка чужих заказов не видят.
function canSeeOrder(u: User, order: { user_id: number; delivery_region: string | null }) {
  if (order.user_id === u.id) return true;
  return (u.role === "manager" || u.role === "admin") && !!u.region && u.region === order.delivery_region;
}
const user = (req: Request) => (req as AuthRequest).user;
const isInt = (n: unknown, min: number): n is number => Number.isInteger(n) && (n as number) >= min;

// Оборачивает async-обработчик, чтобы ошибки попадали в обработчик ошибок
const h = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch(next);

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.body ??= {}; // запросы без тела
    next();
  });

  app.post("/register", h(async (req, res) => {
    const { email, password } = req.body;
    const region = typeof req.body.region === "string" && req.body.region.trim() ? req.body.region.trim() : null;
    if (typeof email !== "string" || !email.includes("@") || typeof password !== "string" || password.length < 6) {
      throw new HttpError(400, "Нужны email и пароль (от 6 символов)");
    }
    const role = process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL ? "admin" : "customer";
    try {
      const r = await pool.query(
        "INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, email, role, region",
        [email, await bcrypt.hash(password, 8), role, region]
      );
      res.status(201).json(r.rows[0]);
    } catch (e: any) {
      if (e.code === "23505") throw new HttpError(409, "Email уже занят");
      throw e;
    }
  }));

  app.post("/login", h(async (req, res) => {
    const { email, password } = req.body;
    const r = await pool.query("SELECT * FROM users WHERE email = $1", [email]);
    const u = r.rows[0];
    if (!u || typeof password !== "string" || !(await bcrypt.compare(password, u.password_hash))) {
      throw new HttpError(401, "Неверный email или пароль");
    }
    res.json({ token: jwt.sign({ id: u.id, role: u.role, region: u.region }, SECRET, { expiresIn: "1d" }) });
  }));

  // Каталог
  app.get("/products", h(async (_req, res) => {
    res.json((await pool.query("SELECT * FROM products ORDER BY id")).rows);
  }));

  app.post("/products", auth, adminOnly, h(async (req, res) => {
    const { name, price, stock, currency } = req.body;
    if (typeof name !== "string" || !name || !isInt(price, 0) || !isInt(stock, 0)) {
      throw new HttpError(400, "Нужны name, price (копейки) и stock");
    }
    if (currency !== undefined && !CURRENCIES.includes(currency)) throw new HttpError(400, "currency: RUB, USD или EUR");
    const r = await pool.query("INSERT INTO products (name, price, stock, currency) VALUES ($1, $2, $3, COALESCE($4, 'RUB')) RETURNING *", [name, price, stock, currency]);
    res.status(201).json(r.rows[0]);
  }));

  app.put("/products/:id", auth, adminOnly, h(async (req, res) => {
    const { name, price, stock, currency } = req.body;
    if (typeof name !== "string" || !name || !isInt(price, 0) || !isInt(stock, 0)) {
      throw new HttpError(400, "Нужны name, price (копейки) и stock");
    }
    if (currency !== undefined && !CURRENCIES.includes(currency)) throw new HttpError(400, "currency: RUB, USD или EUR");
    const r = await pool.query("UPDATE products SET name=$1, price=$2, stock=$3, currency=COALESCE($5, currency) WHERE id=$4 RETURNING *", [name, price, stock, req.params.id, currency]);
    if (!r.rows[0]) throw new HttpError(404, "Товар не найден");
    res.json(r.rows[0]);
  }));

  // Корзина
  app.get("/cart", auth, h(async (req, res) => {
    const r = await pool.query(
      `SELECT p.id AS product_id, p.name, p.price, p.currency, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id`,
      [user(req).id]
    );
    const total = r.rows.reduce((s, i) => s + i.price * i.quantity, 0);
    res.json({ items: r.rows, total, currency: r.rows[0]?.currency ?? null });
  }));

  // Задаёт количество товара в корзине (0 - удалить)
  app.put("/cart/items/:productId", auth, h(async (req, res) => {
    const { quantity } = req.body;
    if (!isInt(quantity, 0)) throw new HttpError(400, "quantity должен быть целым числом >= 0");
    if (quantity === 0) {
      await pool.query("DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2", [user(req).id, req.params.productId]);
      return res.status(204).end();
    }
    const p = await pool.query("SELECT currency FROM products WHERE id = $1", [req.params.productId]);
    if (!p.rows[0]) throw new HttpError(404, "Товар не найден");
    const other = await pool.query(
      `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 AND p.currency <> $2 LIMIT 1`,
      [user(req).id, p.rows[0].currency]
    );
    if (other.rows[0]) throw new HttpError(409, "В корзине уже есть товары в другой валюте");
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
      [user(req).id, req.params.productId, quantity]
    );
    res.json({ product_id: Number(req.params.productId), quantity });
  }));

  // Оформление заказа из корзины
  app.post("/orders", auth, h(async (req, res) => {
    // адрес доставки обязателен, регион заказа берётся из него
    const address = req.body.address;
    if (!address || typeof address.region !== "string" || !address.region.trim() || typeof address.line !== "string" || !address.line.trim()) {
      throw new HttpError(400, "Нужен адрес доставки: address.region и address.line");
    }
    const deliveryRegion = address.region.trim();
    // промокод вводится при оформлении; без него обычная цена
    let promoCode: string | null = null;
    if (req.body.promoCode !== undefined && req.body.promoCode !== null && req.body.promoCode !== "") {
      promoCode = typeof req.body.promoCode === "string" ? req.body.promoCode.trim().toUpperCase() : "";
      if (promoCode !== "SALE20") throw new HttpError(400, "Неизвестный промокод");
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const items = (await client.query(
        `SELECT c.product_id, c.quantity, p.price, p.currency
         FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1 ORDER BY c.product_id`,
        [user(req).id]
      )).rows;
      if (items.length === 0) throw new HttpError(400, "Корзина пуста");
      const currency = items[0].currency;
      if (items.some((i) => i.currency !== currency)) throw new HttpError(409, "Нельзя смешивать валюты в одном заказе");
      for (const i of items) {
        const r = await client.query("UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1", [i.quantity, i.product_id]);
        if (r.rowCount === 0) throw new HttpError(409, `Недостаточно товара на складе: ${i.product_id}`);
      }
      const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
      const discount = calcDiscount(subtotal, currency, promoCode);
      const order = (await client.query(
        "INSERT INTO orders (user_id, status, subtotal, discount, promo_code, total, currency, delivery_region, delivery_address) VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8) RETURNING *",
        [user(req).id, subtotal, discount, promoCode, subtotal - discount, currency, deliveryRegion, address.line.trim()]
      )).rows[0];
      for (const i of items) {
        await client.query("INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)", [order.id, i.product_id, i.quantity, i.price]);
      }
      await client.query("DELETE FROM cart_items WHERE user_id = $1", [user(req).id]);
      await client.query("COMMIT");
      res.status(201).json({ ...order, items });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }));

  app.get("/orders", auth, h(async (req, res) => {
    const u = user(req);
    const staff = u.role === "manager" || u.role === "admin";
    const r = staff && u.region
      ? await pool.query("SELECT * FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id", [u.id, u.region])
      : await pool.query("SELECT * FROM orders WHERE user_id = $1 ORDER BY id", [u.id]);
    res.json(r.rows);
  }));

  app.get("/orders/:id", auth, h(async (req, res) => {
    const id = Number(req.params.id);
    const o = Number.isInteger(id) ? (await pool.query("SELECT * FROM orders WHERE id = $1", [id])).rows[0] : null;
    // чужой заказ покупателю отдаём как несуществующий
    if (!o || !canSeeOrder(user(req), o)) throw new HttpError(404, "Заказ не найден");
    o.items = (await pool.query("SELECT product_id, quantity, price FROM order_items WHERE order_id = $1 ORDER BY product_id", [id])).rows;
    res.json(await withPayments(o));
  }));

  // Находит заказ в транзакции с блокировкой; менять может владелец или администратор региона заказа
  async function withLockedOrder(req: Request, fn: (client: any, order: any) => Promise<unknown>, managerAllowed = false) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const id = Number(req.params.id);
      const o = Number.isInteger(id) ? (await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id])).rows[0] : null;
      const u = user(req);
      if (!o || !canSeeOrder(u, o)) throw new HttpError(404, "Заказ не найден");
      // менеджер видит заказ своего региона, но менять его не может: только владелец или администратор своего региона
      if (u.role !== "admin" && o.user_id !== u.id && !managerAllowed) throw new HttpError(403, "Нет прав на этот заказ");
      const result = await fn(client, o);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }

  // Оплата заказа (целиком или частью). Успешные платежи хранятся в таблице payments.
  app.post("/orders/:id/pay", auth, h(async (req, res) => {
    const { method = "card", cardNumber, paypalAccount } = req.body;
    if (method !== "card" && method !== "paypal") throw new HttpError(400, "method: card или paypal");
    const order = await withLockedOrder(req, async (client, o) => {
      if (o.status !== "new") throw new HttpError(409, "Заказ нельзя оплатить в статусе " + o.status);
      if (o.total < MIN_PAYMENT[o.currency]) throw new HttpError(400, "Сумма заказа меньше минимальной для оплаты");
      const paidBefore = Number((await client.query("SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE order_id = $1", [o.id])).rows[0].s);
      const remaining = o.total - paidBefore;
      // сумма по умолчанию - весь остаток; переплата запрещена
      const amount = req.body.amount === undefined ? remaining : req.body.amount;
      if (!isInt(amount, 1)) throw new HttpError(400, "amount должен быть целым числом > 0 (в минимальных единицах валюты)");
      if (amount > remaining) throw new HttpError(400, "Переплата запрещена, осталось оплатить " + remaining);

      let ref: string;
      if (method === "card") {
        if (typeof cardNumber !== "string" || !chargeCard(cardNumber, amount, o.currency)) throw new HttpError(402, "Оплата отклонена");
        ref = "CARD-" + randomUUID();
      } else {
        const value = (amount / 100).toFixed(2);
        const capture = typeof paypalAccount === "string" ? paypalCapture(paypalAccount, value, o.currency) : null;
        if (!capture || capture.status !== "COMPLETED") throw new HttpError(402, "Оплата отклонена");
        ref = capture.id;
      }
      await client.query("INSERT INTO payments (order_id, method, amount, currency, ref) VALUES ($1, $2, $3, $4, $5)", [o.id, method, amount, o.currency, ref]);
      const status = paidBefore + amount >= o.total ? "paid" : "new";
      return (await client.query("UPDATE orders SET status = $2 WHERE id = $1 RETURNING *", [o.id, status])).rows[0];
    });
    res.json(await withPayments(order));
  }));

  app.post("/orders/:id/cancel", auth, h(async (req, res) => {
    const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
    if (!reason) throw new HttpError(400, "Нужна причина отмены (reason)");
    const order = await withLockedOrder(req, async (client, o) => {
      if (o.status !== "new" && o.status !== "paid") throw new HttpError(409, "Заказ в статусе " + o.status + " отменить нельзя");
      if (o.assembly_started) throw new HttpError(409, "Сборка заказа уже начата, отменить нельзя");
      await client.query(
        `UPDATE products p SET stock = p.stock + i.quantity - i.returned_quantity
         FROM order_items i WHERE i.order_id = $1 AND i.product_id = p.id`,
        [o.id]
      );
      // возвращаем каждый успешный платёж тем же провайдером, которым платили
      // (то, что уже вернули частичными возвратами, второй раз не возвращаем)
      const payments = (await refundablePayments(client, o.id)).filter((p) => p.refundable > 0);
      let refunded = 0;
      for (const pay of payments) {
        await refundPayment(client, o.id, pay, pay.refundable, reason);
        refunded += pay.refundable;
      }
      let message = `Заказ ${o.id} отменён. Причина: ${reason}`;
      if (refunded > 0) message += `, возврат ${refunded} коп. ${o.currency} выполнен (платежей: ${payments.length})`;
      await notify(client, o.user_id, message);
      return (await client.query("UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1 RETURNING *", [o.id, reason])).rows[0];
    });
    res.json(await withPayments(order));
  }));

  // Частичный возврат по позициям без отмены заказа: менеджер или администратор региона заказа
  app.post("/orders/:id/refund", auth, h(async (req, res) => {
    const u = user(req);
    if (u.role !== "manager" && u.role !== "admin") throw new HttpError(403, "Возврат доступен менеджеру и администратору");
    const reason = typeof req.body.reason === "string" && req.body.reason.trim() ? req.body.reason.trim() : null;
    const wanted = req.body.items;
    if (!Array.isArray(wanted) || wanted.length === 0) throw new HttpError(400, "Нужен непустой список items: [{ productId, quantity }]");
    const ids = new Set();
    for (const w of wanted) {
      if (!w || !isInt(w.productId, 1) || !isInt(w.quantity, 1) || ids.has(w.productId)) {
        throw new HttpError(400, "Каждая позиция: уникальный productId и quantity > 0");
      }
      ids.add(w.productId);
    }

    const result = (await withLockedOrder(req, async (client, o) => {
      if (o.status !== "paid" && o.status !== "delivered") throw new HttpError(409, "Вернуть деньги можно только за оплаченный заказ");
      const items: any[] = (await client.query("SELECT * FROM order_items WHERE order_id = $1", [o.id])).rows;
      let lines = 0; // стоимость возвращаемых позиций без скидки
      for (const w of wanted) {
        const item = items.find((i) => i.product_id === w.productId);
        if (!item) throw new HttpError(400, "Товара " + w.productId + " нет в заказе");
        if (w.quantity > item.quantity - item.returned_quantity) throw new HttpError(409, "Нельзя вернуть больше, чем куплено: товар " + w.productId);
        lines += item.price * w.quantity;
      }
      const alreadyRefunded = Number((await client.query("SELECT COALESCE(SUM(amount), 0) AS s FROM refunds WHERE order_id = $1", [o.id])).rows[0].s);
      // скидка заказа распределяется пропорционально стоимости позиций
      let amount = Math.floor((lines * o.total) / o.subtotal);
      // если вернули всё, последний возврат забирает остаток, чтобы не потерять копейки округления
      const allReturned = items.every((i) => {
        const w = wanted.find((x) => x.productId === i.product_id);
        return i.returned_quantity + (w ? w.quantity : 0) === i.quantity;
      });
      if (allReturned) amount = o.total - alreadyRefunded;
      if (amount > o.total - alreadyRefunded) throw new HttpError(409, "Сумма возвратов не может превышать оплаченное");

      for (const w of wanted) {
        await client.query("UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2", [o.id, w.productId, w.quantity]);
        await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [w.productId, w.quantity]);
      }
      // распределяем сумму по платежам: сначала по ранним
      let left = amount;
      for (const pay of await refundablePayments(client, o.id)) {
        const part = Math.min(left, pay.refundable);
        if (part <= 0) continue;
        await refundPayment(client, o.id, pay, part, reason);
        left -= part;
      }
      if (left > 0) throw new HttpError(409, "Сумма возвратов не может превышать оплаченное");
      await notify(client, o.user_id, `Заказ ${o.id}: возврат ${amount} коп. ${o.currency} за часть позиций` + (reason ? `. Причина: ${reason}` : ""));
      return { order: o, amount };
    }, true)) as { order: any; amount: number };
    res.json({ refund_amount: result.amount, ...(await withPayments(result.order)) });
  }));

  // Администратор отмечает, что сборка заказа начата
  app.post("/orders/:id/start-assembly", auth, adminOnly, h(async (req, res) => {
    const order = await withLockedOrder(req, async (client, o) => {
      if (o.status !== "new" && o.status !== "paid") throw new HttpError(409, "Заказ в статусе " + o.status + ", сборку начать нельзя");
      if (o.assembly_started) throw new HttpError(409, "Сборка уже начата");
      return (await client.query("UPDATE orders SET assembly_started = true WHERE id = $1 RETURNING *", [o.id])).rows[0];
    });
    res.json(order);
  }));

  // Платежи и возвраты: видят администратор и поддержка (только чтение)
  app.get("/payments", auth, h(async (req, res) => {
    if (user(req).role !== "admin" && user(req).role !== "support") throw new HttpError(403, "Нет доступа к платежам");
    const u = user(req);
    // поддержка видит платежи только по заказам своего региона, администратор - все
    const support = u.role === "support";
    const regionFilter = support ? "WHERE o.delivery_region = $1" : "";
    const r = await pool.query(
      `SELECT p.id, p.order_id, p.method, p.ref, p.amount, p.currency, 'succeeded' AS status, o.status AS order_status,
              EXISTS (SELECT 1 FROM refunds f WHERE f.payment_id = p.id) AS refunded
       FROM payments p JOIN orders o ON o.id = p.order_id ${regionFilter} ORDER BY p.id`,
      support ? [u.region] : []
    );
    res.json(r.rows);
  }));

  // Администратор назначает роль пользователю
  app.put("/users/:id/role", auth, adminOnly, h(async (req, res) => {
    if (!ROLES.includes(req.body.role)) throw new HttpError(400, "role: " + ROLES.join(", "));
    const r = await pool.query("UPDATE users SET role = $1 WHERE id = $2 RETURNING id, email, role", [req.body.role, req.params.id]);
    if (!r.rows[0]) throw new HttpError(404, "Пользователь не найден");
    res.json(r.rows[0]);
  }));

  // Администратор назначает регион пользователю
  app.put("/users/:id/region", auth, adminOnly, h(async (req, res) => {
    const region = typeof req.body.region === "string" ? req.body.region.trim() : "";
    if (!region) throw new HttpError(400, "Нужен region");
    const r = await pool.query("UPDATE users SET region = $1 WHERE id = $2 RETURNING id, email, role, region", [region, req.params.id]);
    if (!r.rows[0]) throw new HttpError(404, "Пользователь не найден");
    res.json(r.rows[0]);
  }));

  // Администратор отмечает оплаченный заказ доставленным
  app.post("/orders/:id/deliver", auth, adminOnly, h(async (req, res) => {
    const order = await withLockedOrder(req, async (client, o) => {
      if (o.status !== "paid") throw new HttpError(409, "Доставить можно только оплаченный заказ");
      return (await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1 RETURNING *", [o.id])).rows[0];
    });
    res.json(order);
  }));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Некорректный JSON" });
    console.error(err);
    res.status(500).json({ error: "Внутренняя ошибка" });
  });

  return app;
}
