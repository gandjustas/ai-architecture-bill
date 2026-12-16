import express, { NextFunction, Request, Response } from "express";
import { Pool, PoolClient } from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

const app = express();
app.use(express.json());

// ---------- вспомогательное ----------

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// чтобы ошибки из async-обработчиков попадали в обработчик ошибок
const h =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

// выполняет f в транзакции
async function tx<T>(f: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await f(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

function posInt(v: unknown, name: string): number {
  if (!Number.isInteger(v) || (v as number) <= 0) throw new HttpError(400, `${name}: нужно положительное целое число`);
  return v as number;
}

function nonNegInt(v: unknown, name: string): number {
  if (!Number.isInteger(v) || (v as number) < 0) throw new HttpError(400, `${name}: нужно целое число >= 0`);
  return v as number;
}

function idParam(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "неверный id");
  return id;
}

const CURRENCIES = ["RUB", "USD", "EUR"];

// минимальная сумма заказа для оплаты, в минорных единицах: 100 руб., 2 USD, 2 EUR
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

function currencyParam(v: unknown): string {
  if (typeof v !== "string" || !CURRENCIES.includes(v)) throw new HttpError(400, `currency: одна из ${CURRENCIES.join(", ")}`);
  return v;
}

// минорные единицы (копейки, центы) -> строка "12.34"; у всех трёх валют 2 знака
const toDecimal = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

// сумма заказа, выше которой действует скидка 10%, в минорных единицах: 5000 руб.
// (для USD и EUR — 100, по тому же курсу 50:1, что и в минимальной сумме оплаты)
const BIG_ORDER_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

function parsePromoCode(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.trim().toUpperCase() !== "SALE20") throw new HttpError(400, "неизвестный промокод");
  return "SALE20";
}

// скидка в минорных единицах: 10% за большой заказ или 20% по промокоду SALE20 —
// не суммируются, берётся большая; не больше 50% суммы
function calcDiscount(subtotal: number, currency: string, promoCode: string | null): number {
  let percent = 0;
  if (subtotal > BIG_ORDER_THRESHOLD[currency]) percent = 10;
  if (promoCode === "SALE20") percent = Math.max(percent, 20);
  percent = Math.min(percent, 50);
  return Math.floor((subtotal * percent) / 100);
}

// заглушка платёжного шлюза: карта, заканчивающаяся на 0002, отклоняется
async function chargeCard(cardNumber: string, amountMinor: number, currency: string): Promise<string> {
  const digits = cardNumber.replace(/\s/g, "");
  if (!/^\d{16}$/.test(digits)) throw new HttpError(400, "неверный номер карты");
  const request = { card: digits, amount: amountMinor, currency };
  if (request.amount <= 0 || digits.endsWith("0002")) throw new HttpError(402, "платёж отклонён");
  return randomUUID();
}

// заглушка PayPal: у него свой API — сумма строкой, сначала создаётся
// заказ PayPal, потом он подтверждается (capture); аккаунт declined@... отклоняется
async function payWithPayPal(payerEmail: string, amountMinor: number, currency: string): Promise<string> {
  if (!payerEmail.includes("@")) throw new HttpError(400, "неверный email PayPal");
  const created = { id: "PP-" + randomUUID(), status: "CREATED", amount: { currency_code: currency, value: toDecimal(amountMinor) } };
  if (payerEmail.startsWith("declined@")) throw new HttpError(402, "платёж PayPal отклонён");
  const captured = { ...created, status: "COMPLETED" };
  return captured.id;
}

// возвраты через того же провайдера и в той же валюте, что и платёж (заглушки)
async function refundCard(paymentId: string, amountMinor: number, currency: string, reason: string): Promise<string> {
  const request = { payment: paymentId, amount: amountMinor, currency, reason };
  if (request.amount <= 0) throw new HttpError(400, "нечего возвращать");
  return "refund-" + randomUUID();
}

async function refundPayPal(captureId: string, amountMinor: number, currency: string, reason: string): Promise<string> {
  const refund = {
    id: "RF-" + randomUUID(),
    status: "COMPLETED",
    capture_id: captureId,
    note_to_payer: reason,
    amount: { currency_code: currency, value: toDecimal(amountMinor) },
  };
  return refund.id;
}

// уведомление покупателю (заглушка — просто пишет в лог)
async function notifyBuyer(userId: number, text: string) {
  const r = await pool.query("SELECT email FROM users WHERE id = $1", [userId]);
  console.log(`уведомление для ${r.rows[0].email}: ${text}`);
}

// ---------- авторизация ----------

const ROLES = ["buyer", "manager", "support", "admin"];

type User = { id: number; role: string; region: string | null };

// без аргументов пускает любого вошедшего, иначе только перечисленные роли.
// Роль берётся из БД, чтобы смена роли действовала сразу, а не после выхода и входа.
function auth(...allowedRoles: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = (req.headers.authorization || "").replace(/^Bearer /, "");
      let userId: number;
      try {
        userId = (jwt.verify(token, JWT_SECRET) as { id: number }).id;
      } catch {
        throw new HttpError(401, "нужна авторизация");
      }
      const r = await pool.query("SELECT id, role, region FROM users WHERE id = $1", [userId]);
      if (r.rowCount === 0) throw new HttpError(401, "нужна авторизация");
      res.locals.user = r.rows[0] as User;
      if (allowedRoles.length > 0 && !allowedRoles.includes(r.rows[0].role)) throw new HttpError(403, "недостаточно прав");
      next();
    } catch (e) {
      next(e);
    }
  };
}

const me = (res: Response) => res.locals.user as User;

function makeToken(user: { id: number }) {
  return jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: "7d" });
}

const sameRegion = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

// менеджер и администратор работают только с заказами своего региона (регион доставки заказа)
const isStaffOfRegion = (user: User, order: { delivery_region: string }) =>
  (user.role === "manager" || user.role === "admin") && sameRegion(user.region, order.delivery_region);

// видит заказ: его покупатель или менеджер/администратор региона доставки
const canSeeOrder = (user: User, order: { user_id: number; delivery_region: string }) =>
  order.user_id === user.id || isStaffOfRegion(user, order);

app.post("/auth/register", h(async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || !email.includes("@")) throw new HttpError(400, "неверный email");
  if (typeof password !== "string" || password.length < 6) throw new HttpError(400, "пароль минимум 6 символов");

  const hash = await bcrypt.hash(password, 10);
  const r = await pool.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, role",
    [email.toLowerCase(), hash]
  );
  if (r.rowCount === 0) throw new HttpError(409, "email уже занят");
  res.status(201).json({ token: makeToken(r.rows[0]) });
}));

app.post("/auth/login", h(async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || typeof password !== "string") throw new HttpError(400, "нужны email и пароль");

  const r = await pool.query("SELECT id, role, password_hash FROM users WHERE email = $1", [email.toLowerCase()]);
  const user = r.rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) throw new HttpError(401, "неверный email или пароль");
  res.json({ token: makeToken(user) });
}));

// ---------- каталог ----------

app.get("/products", h(async (_req, res) => {
  const r = await pool.query("SELECT id, name, price_kopecks, currency, stock FROM products ORDER BY id");
  res.json(r.rows);
}));

app.get("/products/:id", h(async (req, res) => {
  const r = await pool.query("SELECT id, name, price_kopecks, currency, stock FROM products WHERE id = $1", [idParam(req)]);
  if (r.rowCount === 0) throw new HttpError(404, "товар не найден");
  res.json(r.rows[0]);
}));

app.post("/products", auth("admin"), h(async (req, res) => {
  const { name, priceKopecks, currency, stock } = req.body;
  if (typeof name !== "string" || !name.trim()) throw new HttpError(400, "нужно название");
  const r = await pool.query(
    `INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4)
     RETURNING id, name, price_kopecks, currency, stock`,
    [name.trim(), nonNegInt(priceKopecks, "priceKopecks"), currencyParam(currency), nonNegInt(stock, "stock")]
  );
  res.status(201).json(r.rows[0]);
}));

app.put("/products/:id", auth("admin"), h(async (req, res) => {
  const { name, priceKopecks, currency, stock } = req.body;
  if (typeof name !== "string" || !name.trim()) throw new HttpError(400, "нужно название");
  const r = await pool.query(
    `UPDATE products SET name = $2, price_kopecks = $3, currency = $4, stock = $5 WHERE id = $1
     RETURNING id, name, price_kopecks, currency, stock`,
    [idParam(req), name.trim(), nonNegInt(priceKopecks, "priceKopecks"), currencyParam(currency), nonNegInt(stock, "stock")]
  );
  if (r.rowCount === 0) throw new HttpError(404, "товар не найден");
  res.json(r.rows[0]);
}));

// ---------- корзина ----------

async function getCart(userId: number) {
  const r = await pool.query(
    `SELECT p.id AS product_id, p.name, p.price_kopecks, p.currency, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`,
    [userId]
  );
  const total = r.rows.reduce((sum, i) => sum + i.price_kopecks * i.quantity, 0);
  // товары в корзине всегда в одной валюте
  return { items: r.rows, currency: r.rows[0]?.currency ?? null, total_kopecks: total };
}

app.get("/cart", auth(), h(async (_req, res) => {
  res.json(await getCart(me(res).id));
}));

// задаёт количество товара в корзине; 0 — убрать товар
app.put("/cart/items", auth(), h(async (req, res) => {
  const productId = posInt(req.body.productId, "productId");
  const quantity = nonNegInt(req.body.quantity, "quantity");

  if (quantity === 0) {
    await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [me(res).id, productId]);
  } else {
    const p = await pool.query("SELECT stock, currency FROM products WHERE id = $1", [productId]);
    if (p.rowCount === 0) throw new HttpError(404, "товар не найден");
    if (p.rows[0].stock < quantity) throw new HttpError(409, "на складе недостаточно товара");
    const other = await pool.query(
      `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3 LIMIT 1`,
      [me(res).id, productId, p.rows[0].currency]
    );
    if (other.rowCount! > 0) throw new HttpError(409, "в корзине уже есть товары в другой валюте");
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
      [me(res).id, productId, quantity]
    );
  }
  res.json(await getCart(me(res).id));
}));

app.delete("/cart", auth(), h(async (_req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1", [me(res).id]);
  res.status(204).end();
}));

// ---------- заказы ----------

// сколько по заказу оплачено и сколько уже возвращено
async function paymentSums(db: PoolClient, orderId: number) {
  const r = await db.query(
    `SELECT COALESCE(SUM(amount_kopecks), 0)::int AS paid, COALESCE(SUM(refunded_kopecks), 0)::int AS refunded
     FROM payments WHERE order_id = $1`,
    [orderId]
  );
  return r.rows[0] as { paid: number; refunded: number };
}

// возвращает `amount` по платежам заказа: сначала по ранним, каждому — не больше, чем по нему ещё не возвращено;
// возврат делается через того же провайдера, которым платили
async function refundOrderPayments(db: PoolClient, orderId: number, currency: string, amount: number, reason: string) {
  const payments = await db.query(
    `SELECT id, method, provider_payment_id, amount_kopecks, refunded_kopecks
     FROM payments WHERE order_id = $1 ORDER BY id`,
    [orderId]
  );
  let left = amount;
  for (const p of payments.rows) {
    const part = Math.min(left, p.amount_kopecks - p.refunded_kopecks);
    if (part <= 0) continue;

    const providerRefundId =
      p.method === "card"
        ? await refundCard(p.provider_payment_id, part, currency, reason)
        : await refundPayPal(p.provider_payment_id, part, currency, reason);
    await db.query(
      "INSERT INTO refunds (order_id, payment_id, amount_kopecks, provider_refund_id, reason) VALUES ($1, $2, $3, $4, $5)",
      [orderId, p.id, part, providerRefundId, reason]
    );
    const refunded = p.refunded_kopecks + part;
    await db.query("UPDATE payments SET refunded_kopecks = $2, status = $3 WHERE id = $1", [
      p.id,
      refunded,
      refunded === p.amount_kopecks ? "refunded" : "succeeded",
    ]);
    left -= part;
    if (left === 0) break;
  }
  if (left > 0) throw new HttpError(409, "сумма возврата больше оплаченного");
}

async function getOrders(where: string, params: unknown[]) {
  const orders = await pool.query(
    `SELECT id, user_id, status, assembly_started, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency,
            delivery_region, delivery_address, cancel_reason, created_at FROM orders ${where} ORDER BY id DESC`,
    params
  );
  const ids = orders.rows.map((o) => o.id);
  const items = await pool.query(
    `SELECT order_id, product_id, name, price_kopecks, quantity, refunded_quantity FROM order_items
     WHERE order_id = ANY($1) ORDER BY product_id`,
    [ids]
  );
  const payments = await pool.query(
    `SELECT id, order_id, method, provider_payment_id, amount_kopecks, refunded_kopecks, status, created_at
     FROM payments WHERE order_id = ANY($1) ORDER BY id`,
    [ids]
  );
  const refunds = await pool.query(
    `SELECT id, order_id, payment_id, amount_kopecks, provider_refund_id, reason, created_at
     FROM refunds WHERE order_id = ANY($1) ORDER BY id`,
    [ids]
  );
  return orders.rows.map((o) => {
    const orderPayments = payments.rows.filter((p) => p.order_id === o.id);
    return {
      ...o,
      paid_kopecks: orderPayments.reduce((sum, p) => sum + p.amount_kopecks, 0),
      refunded_kopecks: orderPayments.reduce((sum, p) => sum + p.refunded_kopecks, 0),
      items: items.rows.filter((i) => i.order_id === o.id),
      payments: orderPayments,
      refunds: refunds.rows.filter((f) => f.order_id === o.id),
    };
  });
}

// оформление заказа из корзины со списанием остатков
app.post("/orders", auth(), h(async (req, res) => {
  const userId = me(res).id;
  const promoCode = parsePromoCode(req.body?.promoCode);

  // адрес доставки: регион (по нему определяется, какие менеджеры видят заказ) и сам адрес
  const { region, address } = req.body?.deliveryAddress ?? {};
  if (typeof region !== "string" || !region.trim()) throw new HttpError(400, "нужен deliveryAddress.region");
  if (typeof address !== "string" || !address.trim()) throw new HttpError(400, "нужен deliveryAddress.address");

  const order = await tx(async (db) => {
    const cart = await db.query("SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id", [userId]);
    if (cart.rowCount === 0) throw new HttpError(400, "корзина пуста");

    const items = [];
    for (const c of cart.rows) {
      // списываем только если остатка хватает
      const p = await db.query(
        "UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING name, price_kopecks, currency",
        [c.product_id, c.quantity]
      );
      if (p.rowCount === 0) throw new HttpError(409, `товара ${c.product_id} недостаточно на складе`);
      items.push({
        productId: c.product_id,
        quantity: c.quantity,
        name: p.rows[0].name,
        price: p.rows[0].price_kopecks,
        currency: p.rows[0].currency,
      });
    }

    // валюта могла измениться у товара уже после добавления в корзину
    const currency = items[0].currency;
    if (items.some((i) => i.currency !== currency)) throw new HttpError(409, "в заказе нельзя смешивать валюты");

    const subtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const discount = calcDiscount(subtotal, currency, promoCode);
    const o = await db.query(
      `INSERT INTO orders (user_id, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency,
                           delivery_region, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [userId, subtotal, discount, promoCode, subtotal - discount, currency, region.trim(), address.trim()]
    );
    for (const i of items) {
      await db.query(
        "INSERT INTO order_items (order_id, product_id, name, price_kopecks, quantity) VALUES ($1, $2, $3, $4, $5)",        [o.rows[0].id, i.productId, i.name, i.price, i.quantity]
      );
    }
    await db.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return o.rows[0];
  });

  const [created] = await getOrders("WHERE id = $1", [order.id]);
  res.status(201).json(created);
}));

// покупатель видит свои заказы; менеджер и администратор — ещё и заказы своего региона
app.get("/orders", auth(), h(async (_req, res) => {
  const user = me(res);
  const staff = user.role === "manager" || user.role === "admin";
  res.json(
    staff
      ? await getOrders("WHERE user_id = $1 OR lower(delivery_region) = lower($2)", [user.id, user.region ?? ""])
      : await getOrders("WHERE user_id = $1", [user.id])
  );
}));

app.get("/orders/:id", auth(), h(async (req, res) => {
  const user = me(res);
  const [order] = await getOrders("WHERE id = $1", [idParam(req)]);
  if (!order || !canSeeOrder(user, order)) throw new HttpError(404, "заказ не найден");
  res.json(order);
}));

// Оплата картой или через PayPal, способ выбирает покупатель (только владелец заказа).
// Заказ можно оплачивать частями: каждый вызов — отдельный платёж на `amount` (по умолчанию — весь остаток),
// способы можно менять. Переплата запрещена. Когда сумма платежей достигает суммы заказа, он становится paid.
app.post("/orders/:id/pay", auth(), h(async (req, res) => {
  const { method, cardNumber, paypalEmail } = req.body;
  if (method !== "card" && method !== "paypal") throw new HttpError(400, "method: card или paypal");
  if (method === "card" && typeof cardNumber !== "string") throw new HttpError(400, "нужен cardNumber");
  if (method === "paypal" && typeof paypalEmail !== "string") throw new HttpError(400, "нужен paypalEmail");
  const amountParam = req.body.amount === undefined ? null : posInt(req.body.amount, "amount");
  const orderId = idParam(req);
  const userId = me(res).id;

  await tx(async (db) => {
    const r = await db.query(
      "SELECT user_id, status, total_kopecks, currency FROM orders WHERE id = $1 FOR UPDATE",
      [orderId]
    );
    const order = r.rows[0];
    if (!order || order.user_id !== userId) throw new HttpError(404, "заказ не найден");
    if (order.status !== "new") throw new HttpError(409, `заказ в статусе ${order.status}, оплатить нельзя`);
    if (order.total_kopecks < MIN_PAYMENT[order.currency]) {
      throw new HttpError(422, `сумма заказа меньше минимальной для оплаты: ${toDecimal(MIN_PAYMENT[order.currency])} ${order.currency}`);
    }

    const sum = await db.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0)::int AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
      [orderId]
    );
    const paid: number = sum.rows[0].paid;
    const remaining = order.total_kopecks - paid;
    const amount = amountParam ?? remaining;
    if (amount > remaining) throw new HttpError(422, `переплата запрещена: осталось оплатить ${toDecimal(remaining)} ${order.currency}`);

    const providerPaymentId =
      method === "card"
        ? await chargeCard(cardNumber, amount, order.currency)
        : await payWithPayPal(paypalEmail, amount, order.currency);
    await db.query(
      "INSERT INTO payments (order_id, method, provider_payment_id, amount_kopecks) VALUES ($1, $2, $3, $4)",
      [orderId, method, providerPaymentId, amount]
    );
    if (paid + amount >= order.total_kopecks) {
      await db.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
    }
  });

  const [order] = await getOrders("WHERE id = $1", [orderId]);
  res.json(order);
}));

// сборку заказа начинает менеджер или администратор его региона; после этого заказ отменить нельзя
app.post("/orders/:id/start-assembly", auth("manager", "admin"), h(async (req, res) => {
  const orderId = idParam(req);
  const r = await pool.query(
    `UPDATE orders SET assembly_started = true
     WHERE id = $1 AND status IN ('new', 'paid') AND lower(delivery_region) = lower($2) RETURNING id`,
    [orderId, me(res).region ?? ""]
  );
  if (r.rowCount === 0) throw new HttpError(409, "заказ не найден, из другого региона или уже отменён/доставлен");
  const [order] = await getOrders("WHERE id = $1", [orderId]);
  res.json(order);
}));

// отмена заказа (владелец, а также менеджер или администратор региона доставки), причину передаёт отменяющий.
// Пока сборка не начата. Возвращается всё оплаченное и ещё не возвращённое, каждый платёж — тем же провайдером;
// остатки возвращаются на склад. Поддержка возврат делать не может.
app.post("/orders/:id/cancel", auth(), h(async (req, res) => {
  const orderId = idParam(req);
  const user = me(res);
  const { reason } = req.body;
  if (typeof reason !== "string" || !reason.trim()) throw new HttpError(400, "нужна причина отмены (reason)");

  const { buyerId, refunded } = await tx(async (db) => {
    const r = await db.query(
      "SELECT user_id, status, assembly_started, currency, delivery_region FROM orders WHERE id = $1 FOR UPDATE",
      [orderId]
    );
    const order = r.rows[0];
    if (!order || !canSeeOrder(user, order)) throw new HttpError(404, "заказ не найден");
    if (order.status !== "new" && order.status !== "paid") {
      throw new HttpError(409, `заказ в статусе ${order.status}, отменить нельзя`);
    }
    if (order.assembly_started) throw new HttpError(409, "сборка заказа уже начата, отменить нельзя");

    // возвращается всё, что оплачено и ещё не возвращено (часть могла быть возвращена по позициям раньше)
    const sums = await paymentSums(db, orderId);
    const toRefund = sums.paid - sums.refunded;
    if (toRefund > 0 && user.role === "support") throw new HttpError(403, "поддержка не может делать возврат");
    if (toRefund > 0) await refundOrderPayments(db, orderId, order.currency, toRefund, reason);

    // на склад возвращаются позиции, которые ещё не были возвращены
    await db.query(
      `UPDATE products p SET stock = p.stock + (i.quantity - i.refunded_quantity)
       FROM order_items i WHERE i.order_id = $1 AND i.product_id = p.id`,
      [orderId]
    );
    await db.query("UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1", [orderId, reason]);
    return { buyerId: order.user_id as number, refunded: toRefund > 0 };
  });

  const [order] = await getOrders("WHERE id = $1", [orderId]);
  await notifyBuyer(buyerId, `заказ ${orderId} отменён${refunded ? ", деньги возвращены" : ""}. Причина: ${reason}`);
  res.json(order);
}));

// Возврат денег за часть позиций без отмены заказа (менеджер или администратор региона заказа).
// Сумма = стоимость возвращаемых позиций с учётом скидки заказа; когда возвращены все позиции,
// возвращается весь остаток (чтобы не терять копейки на округлении). Позиции возвращаются на склад,
// деньги — по платежам заказа тем же провайдерам.
app.post("/orders/:id/refund", auth("manager", "admin"), h(async (req, res) => {
  const orderId = idParam(req);
  const user = me(res);
  const { items, reason } = req.body;
  if (typeof reason !== "string" || !reason.trim()) throw new HttpError(400, "нужна причина возврата (reason)");
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, "нужен непустой список items");

  // сколько штук каждого товара возвращаем
  const wanted = new Map<number, number>();
  for (const it of items) {
    const productId = posInt(it?.productId, "productId");
    wanted.set(productId, (wanted.get(productId) ?? 0) + posInt(it?.quantity, "quantity"));
  }

  const { buyerId, amount, currency } = await tx(async (db) => {
    const r = await db.query(
      "SELECT user_id, status, currency, subtotal_kopecks, total_kopecks, delivery_region FROM orders WHERE id = $1 FOR UPDATE",
      [orderId]
    );
    const order = r.rows[0];
    if (!order || !isStaffOfRegion(user, order)) throw new HttpError(404, "заказ не найден");
    if (order.status !== "paid" && order.status !== "delivered") {
      throw new HttpError(409, `заказ в статусе ${order.status}, вернуть позиции нельзя`);
    }

    const orderItems = (
      await db.query("SELECT product_id, price_kopecks, quantity, refunded_quantity FROM order_items WHERE order_id = $1", [orderId])
    ).rows;
    let gross = 0;
    for (const [productId, quantity] of wanted) {
      const item = orderItems.find((i) => i.product_id === productId);
      if (!item) throw new HttpError(400, `товара ${productId} нет в заказе`);
      if (quantity > item.quantity - item.refunded_quantity) {
        throw new HttpError(409, `товара ${productId} можно вернуть не больше ${item.quantity - item.refunded_quantity} шт.`);
      }
      gross += item.price_kopecks * quantity;
    }

    const sums = await paymentSums(db, orderId);
    const allReturned = orderItems.every((i) => i.refunded_quantity + (wanted.get(i.product_id) ?? 0) === i.quantity);
    // доля скидки сохраняется: gross * total / subtotal (BigInt — чтобы не потерять точность на больших суммах)
    const amount = allReturned
      ? order.total_kopecks - sums.refunded
      : Number((BigInt(gross) * BigInt(order.total_kopecks)) / BigInt(order.subtotal_kopecks));
    if (amount <= 0) throw new HttpError(422, "сумма возврата равна нулю");
    if (amount > sums.paid - sums.refunded) throw new HttpError(409, "сумма возврата больше оплаченного");

    await refundOrderPayments(db, orderId, order.currency, amount, reason);
    for (const [productId, quantity] of wanted) {
      await db.query("UPDATE order_items SET refunded_quantity = refunded_quantity + $3 WHERE order_id = $1 AND product_id = $2", [
        orderId,
        productId,
        quantity,
      ]);
      await db.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [productId, quantity]);
    }
    return { buyerId: order.user_id as number, amount, currency: order.currency as string };
  });

  const [order] = await getOrders("WHERE id = $1", [orderId]);
  await notifyBuyer(buyerId, `по заказу ${orderId} возвращено ${toDecimal(amount)} ${currency}. Причина: ${reason}`);
  res.json(order);
}));

// администратор отмечает оплаченный заказ своего региона доставленным
app.post("/orders/:id/deliver", auth("admin"), h(async (req, res) => {
  const orderId = idParam(req);
  const r = await pool.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' AND lower(delivery_region) = lower($2) RETURNING id",
    [orderId, me(res).region ?? ""]
  );
  if (r.rowCount === 0) throw new HttpError(409, "заказ не найден, из другого региона или не в статусе paid");
  const [order] = await getOrders("WHERE id = $1", [orderId]);
  res.json(order);
}));

// ---------- платежи и пользователи ----------

// платежи (и возвраты) по заказам своего региона видят поддержка, менеджер и администратор; менять они ничего не могут
app.get("/payments", auth("support", "manager", "admin"), h(async (_req, res) => {
  const region = me(res).region ?? "";
  const r = await pool.query(
    `SELECT p.id, p.order_id, o.user_id, o.status AS order_status, o.delivery_region, p.method, p.provider_payment_id,
            p.amount_kopecks, p.refunded_kopecks, o.currency, p.status, p.created_at
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE lower(o.delivery_region) = lower($1) ORDER BY p.id DESC`,
    [region]
  );
  res.json(r.rows);
}));

// администратор назначает роль пользователю
app.put("/users/:id/role", auth("admin"), h(async (req, res) => {
  const { role } = req.body;
  if (typeof role !== "string" || !ROLES.includes(role)) throw new HttpError(400, `role: одна из ${ROLES.join(", ")}`);
  const r = await pool.query("UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role", [idParam(req), role]);
  if (r.rowCount === 0) throw new HttpError(404, "пользователь не найден");
  res.json(r.rows[0]);
}));

// администратор назначает регион пользователю (по нему менеджер, администратор и поддержка видят заказы и платежи)
app.put("/users/:id/region", auth("admin"), h(async (req, res) => {
  const { region } = req.body;
  if (typeof region !== "string" || !region.trim()) throw new HttpError(400, "нужен region");
  const r = await pool.query("UPDATE users SET region = $2 WHERE id = $1 RETURNING id, email, role, region", [
    idParam(req),
    region.trim(),
  ]);
  if (r.rowCount === 0) throw new HttpError(404, "пользователь не найден");
  res.json(r.rows[0]);
}));

// ---------- ошибки и запуск ----------

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "внутренняя ошибка" });
});

// администратор создаётся при старте из переменных окружения
async function createAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_REGION } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  await pool.query(
    "INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3) ON CONFLICT (email) DO NOTHING",
    [ADMIN_EMAIL.toLowerCase(), hash, ADMIN_REGION || null]
  );
}

const port = Number(process.env.PORT) || 3000;
createAdmin().then(() => app.listen(port, () => console.log(`слушаю порт ${port}`)));
