import express, { NextFunction, Request, Response } from "express";
import crypto from "node:crypto";
import { PoolClient } from "pg";
import { pool, inTransaction } from "./db";

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Role = "buyer" | "manager" | "support" | "admin";
const ROLES = ["buyer", "manager", "support", "admin"];
type User = { id: number; email: string; role: Role; region: string | null };
type AuthRequest = Request & { user: User };

export const app = express();
app.use(express.json());

// ---------- helpers ----------

function hashPassword(password: string, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const actual = Buffer.from(hashPassword(password, salt).split(":")[1], "hex");
  return crypto.timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

function isInt(value: unknown, min: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= 2147483647;
}

// Id из адреса; всё, что не id, считаем "не найдено".
function parseId(value: string | string[]): number {
  const id = Number(value);
  if (!isInt(id, 1)) throw new HttpError(404, "not found");
  return id;
}

const CURRENCIES = ["RUB", "USD", "EUR"];

// Минимальная сумма заказа для оплаты в минимальных единицах валюты: 100 руб, 2 USD, 2 EUR.
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Порог скидки 10%: 5000 руб; для USD и EUR - эквивалент 100 (курс как в минимальной сумме оплаты, 50 руб = 1).
const DISCOUNT_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

// Скидка в минимальных единицах валюты: 10% за сумму больше порога, 20% по промокоду SALE20.
// Скидки не складываются (берётся большая), потолок - 50% суммы. Дробная часть скидки отбрасывается.
function calcDiscount(subtotal: number, currency: string, promoCode: string | null): number {
  let percent = 0;
  if (subtotal > DISCOUNT_THRESHOLD[currency]) percent = 10;
  if (promoCode === "SALE20") percent = Math.max(percent, 20);
  percent = Math.min(percent, 50);
  return Math.floor((subtotal * percent) / 100);
}

// Платёжный шлюз-заглушка: карта, оканчивающаяся на 0002, отклоняется.
// Сумма в минимальных единицах валюты (копейки, центы).
function chargeCard(cardNumber: unknown, amount: number, currency: string): boolean {
  if (typeof cardNumber !== "string" || !/^\d{16}$/.test(cardNumber)) {
    throw new HttpError(400, "cardNumber must be 16 digits");
  }
  return !cardNumber.endsWith("0002") && amount >= 0 && CURRENCIES.includes(currency);
}

// PayPal-заглушка: другой API, сумма объектом {value: "10.50", currency_code}, ответ со статусом.
// Плательщик с email "denied@..." получает отказ.
function paypalCapture(payerEmail: unknown, amountMinor: number, currency: string): { state: "approved" | "failed" } {
  if (typeof payerEmail !== "string" || !payerEmail.includes("@")) {
    throw new HttpError(400, "paypalEmail is required");
  }
  const amount = { value: (amountMinor / 100).toFixed(2), currency_code: currency };
  const ok = !payerEmail.startsWith("denied@") && Number(amount.value) >= 0 && CURRENCIES.includes(amount.currency_code);
  return { state: ok ? "approved" : "failed" };
}

// Возврат на карту (заглушка): карта, оканчивающаяся на 0003, возврат не принимает.
function refundCard(cardLast4: string, amount: number, currency: string): boolean {
  return cardLast4 !== "0003" && amount >= 0 && CURRENCIES.includes(currency);
}

// Возврат через PayPal (заглушка): свой формат ответа; плательщик "norefund@..." получает отказ.
function paypalRefund(payerEmail: string, amountMinor: number, currency: string): { state: "completed" | "failed" } {
  const amount = { value: (amountMinor / 100).toFixed(2), currency_code: currency };
  const ok = !payerEmail.startsWith("norefund@") && Number(amount.value) >= 0 && CURRENCIES.includes(amount.currency_code);
  return { state: ok ? "completed" : "failed" };
}

// Возврат части платежа тем же способом, которым платили; отказ шлюза отменяет всю операцию.
async function refundPayment(db: PoolClient, orderId: number, payment: any, amount: number, reason: string | null) {
  const refunded =
    payment.method === "card"
      ? refundCard(payment.ref, amount, payment.currency)
      : paypalRefund(payment.ref, amount, payment.currency).state === "completed";
  if (!refunded) throw new HttpError(502, "refund failed");
  await db.query(
    `INSERT INTO refunds (order_id, payment_id, amount, currency, method, reason) VALUES ($1, $2, $3, $4, $5, $6)`,
    [orderId, payment.id, amount, payment.currency, payment.method, reason]
  );
  const fully = payment.refunded_amount + amount === payment.amount;
  await db.query(`UPDATE payments SET refunded_amount = refunded_amount + $2, status = $3 WHERE id = $1`, [
    payment.id, amount, fully ? "refunded" : "succeeded",
  ]);
}

// Уведомление покупателю (заглушка отправки): просто записываем его в таблицу.
async function sendNotification(userId: number, text: string) {
  await pool.query(`INSERT INTO notifications (user_id, text) VALUES ($1, $2)`, [userId, text]);
}

async function auth(req: Request, _res: Response, next: NextFunction) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1`,
    [token]
  );
  if (rows.length === 0) throw new HttpError(401, "unauthorized");
  (req as AuthRequest).user = rows[0];
  next();
}

// Заказ виден владельцу, а также менеджеру и администратору того региона, куда он доставляется.
function canSee(user: User, order: { user_id: number; delivery_region: string | null }) {
  const isStaff = user.role === "admin" || user.role === "manager";
  return order.user_id === user.id || (isStaff && user.region !== null && order.delivery_region === user.region);
}

async function findVisibleOrder(id: number, user: User) {
  const { rows } = await pool.query(`SELECT * FROM orders WHERE id = $1`, [id]);
  if (!rows[0] || !canSee(user, rows[0])) throw new HttpError(404, "order not found");
  return rows[0];
}

function adminOnly(req: Request, _res: Response, next: NextFunction) {
  if ((req as AuthRequest).user.role !== "admin") throw new HttpError(403, "admin only");
  next();
}

async function loadOrder(id: number, user: User) {
  const order = await findVisibleOrder(id, user);
  const items = await pool.query(
    `SELECT product_id, quantity, price, returned_quantity FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [id]
  );
  const payments = await pool.query(
    `SELECT id, amount, refunded_amount, currency, method, status FROM payments WHERE order_id = $1 ORDER BY id`,
    [id]
  );
  const refunds = await pool.query(
    `SELECT payment_id, amount, currency, method, reason FROM refunds WHERE order_id = $1 ORDER BY id`,
    [id]
  );
  // paid_amount - сколько сейчас оплачено (за вычетом возвратов), refunded_amount - сколько возвращено.
  const refundedAmount = payments.rows.reduce((sum, p) => sum + p.refunded_amount, 0);
  const paidAmount = payments.rows.reduce((sum, p) => sum + p.amount, 0) - refundedAmount;
  return {
    ...order,
    items: items.rows,
    payments: payments.rows,
    paid_amount: paidAmount,
    refunded_amount: refundedAmount,
    refunds: refunds.rows,
  };
}

// ---------- users ----------

app.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || !email.includes("@")) throw new HttpError(400, "invalid email");
  if (typeof password !== "string" || password.length < 6) throw new HttpError(400, "password too short");
  // Администратором становится пользователь с email из ADMIN_EMAIL, остальные - покупатели.
  const role = email === process.env.ADMIN_EMAIL ? "admin" : "buyer";
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role`,
      [email, hashPassword(password), role]
    );
    res.status(201).json(rows[0]);
  } catch (e: any) {
    if (e.code === "23505") throw new HttpError(409, "email already registered");
    throw e;
  }
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") throw new HttpError(400, "email and password required");
  const { rows } = await pool.query(`SELECT * FROM users WHERE email = $1`, [email]);
  if (rows.length === 0 || !checkPassword(password, rows[0].password_hash)) {
    throw new HttpError(401, "wrong email or password");
  }
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query(`INSERT INTO sessions (token, user_id) VALUES ($1, $2)`, [token, rows[0].id]);
  res.json({ token, role: rows[0].role });
});

// Администратор назначает роль и регион пользователя (первый администратор задаётся через ADMIN_EMAIL,
// регион у него и у остальных пустой, пока его не назначат; без региона заказы чужих людей не видны).
app.patch("/users/:id", auth, adminOnly, async (req, res) => {
  const id = parseId(req.params.id);
  const { role, region } = req.body ?? {};
  if (role === undefined && region === undefined) throw new HttpError(400, "role or region is required");
  if (role !== undefined && !ROLES.includes(role)) throw new HttpError(400, "role must be buyer, manager, support or admin");
  if (role !== undefined && id === (req as AuthRequest).user.id) throw new HttpError(400, "cannot change own role");
  if (region !== undefined && (typeof region !== "string" || !region.trim())) throw new HttpError(400, "invalid region");
  const { rows } = await pool.query(
    `UPDATE users SET role = COALESCE($2, role), region = COALESCE($3, region)
     WHERE id = $1 RETURNING id, email, role, region`,
    [id, role ?? null, region?.trim() ?? null]
  );
  if (rows.length === 0) throw new HttpError(404, "user not found");
  res.json(rows[0]);
});

// ---------- catalog ----------

app.get("/products", async (_req, res) => {
  const { rows } = await pool.query(`SELECT id, name, price, currency, stock FROM products ORDER BY id`);
  res.json(rows);
});

app.post("/products", auth, adminOnly, async (req, res) => {
  const { name, price, stock, currency = "RUB" } = req.body ?? {};
  if (typeof name !== "string" || !name) throw new HttpError(400, "invalid name");
  if (!CURRENCIES.includes(currency)) throw new HttpError(400, "currency must be RUB, USD or EUR");
  if (!isInt(price, 0)) throw new HttpError(400, "price must be an integer number of kopecks");
  if (!isInt(stock, 0)) throw new HttpError(400, "invalid stock");
  const { rows } = await pool.query(
    `INSERT INTO products (name, price, currency, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, price, currency, stock`,
    [name, price, currency, stock]
  );
  res.status(201).json(rows[0]);
});

app.patch("/products/:id", auth, adminOnly, async (req, res) => {
  const id = parseId(req.params.id);
  const { name, price, stock, currency } = req.body ?? {};
  if (currency !== undefined && !CURRENCIES.includes(currency)) throw new HttpError(400, "invalid currency");
  if (name !== undefined && (typeof name !== "string" || !name)) throw new HttpError(400, "invalid name");
  if (price !== undefined && !isInt(price, 0)) throw new HttpError(400, "invalid price");
  if (stock !== undefined && !isInt(stock, 0)) throw new HttpError(400, "invalid stock");
  const { rows } = await pool.query(
    `UPDATE products SET name = COALESCE($2, name), price = COALESCE($3, price), stock = COALESCE($4, stock),
       currency = COALESCE($5, currency)
     WHERE id = $1 RETURNING id, name, price, currency, stock`,
    [id, name ?? null, price ?? null, stock ?? null, currency ?? null]
  );
  if (rows.length === 0) throw new HttpError(404, "product not found");
  res.json(rows[0]);
});

// ---------- cart ----------

async function getCart(userId: number) {
  const { rows } = await pool.query(
    `SELECT c.product_id, p.name, p.price, p.currency, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [userId]
  );
  const total = rows.reduce((sum, r) => sum + r.price * r.quantity, 0);
  return { currency: rows[0]?.currency ?? null, items: rows, total };
}

app.get("/cart", auth, async (req, res) => {
  res.json(await getCart((req as AuthRequest).user.id));
});

// Задаёт количество товара в корзине; 0 - убрать товар.
app.put("/cart/items/:productId", auth, async (req, res) => {
  const userId = (req as AuthRequest).user.id;
  const productId = parseId(req.params.productId);
  const { quantity } = req.body ?? {};
  if (!isInt(quantity, 0)) throw new HttpError(400, "invalid quantity");
  if (quantity === 0) {
    await pool.query(`DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2`, [userId, productId]);
  } else {
    const product = await pool.query(`SELECT currency FROM products WHERE id = $1`, [productId]);
    if (product.rows.length === 0) throw new HttpError(404, "product not found");
    // В одной корзине (и заказе) - товары только в одной валюте.
    const cart = await getCart(userId);
    const others = cart.items.filter((i) => i.product_id !== productId);
    if (others.length > 0 && others[0].currency !== product.rows[0].currency) {
      throw new HttpError(409, `cart already has products in ${others[0].currency}`);
    }
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
      [userId, productId, quantity]
    );
  }
  res.json(await getCart(userId));
});

app.delete("/cart", auth, async (req, res) => {
  await pool.query(`DELETE FROM cart_items WHERE user_id = $1`, [(req as AuthRequest).user.id]);
  res.status(204).end();
});

// ---------- orders ----------

// Оформление заказа из корзины: списывает остатки и очищает корзину.
app.post("/orders", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const promoCode = req.body?.promoCode ?? null;
  if (promoCode !== null && promoCode !== "SALE20") throw new HttpError(400, "unknown promo code");
  // Адрес доставки: регион заказа берётся из address.region.
  const address: Record<string, string> = {};
  for (const field of ["region", "city", "street"]) {
    const value = req.body?.address?.[field];
    if (typeof value !== "string" || !value.trim() || value.length > 200) {
      throw new HttpError(400, `address.${field} is required`);
    }
    address[field] = value.trim();
  }
  const orderId = await inTransaction(async (db) => {
    const { rows: items } = await db.query(
      `SELECT c.product_id, c.quantity, p.price, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY c.product_id
       FOR UPDATE OF p`,
      [user.id]
    );
    if (items.length === 0) throw new HttpError(400, "cart is empty");
    // Валюта товара могла измениться после добавления в корзину.
    if (items.some((i) => i.currency !== items[0].currency)) {
      throw new HttpError(409, "cannot mix currencies in one order");
    }
    for (const item of items) {
      if (item.stock < item.quantity) {
        throw new HttpError(409, `not enough stock for product ${item.product_id}`);
      }
    }
    const subtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const discount = calcDiscount(subtotal, items[0].currency, promoCode);
    // total - сумма после скидки: именно она оплачивается и возвращается.
    const { rows } = await db.query(
      `INSERT INTO orders (user_id, status, subtotal, discount, promo_code, total, currency, delivery_region, delivery_address)
       VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [user.id, subtotal, discount, promoCode, subtotal - discount, items[0].currency, address.region, address]
    );
    for (const item of items) {
      await db.query(`INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)`, [
        rows[0].id, item.product_id, item.quantity, item.price,
      ]);
      await db.query(`UPDATE products SET stock = stock - $2 WHERE id = $1`, [item.product_id, item.quantity]);
    }
    await db.query(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);
    return rows[0].id;
  });
  res.status(201).json(await loadOrder(orderId, user));
});

app.get("/orders", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const isStaff = user.role === "admin" || user.role === "manager";
  const { rows } = isStaff
    ? await pool.query(`SELECT * FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id`, [user.id, user.region])
    : await pool.query(`SELECT * FROM orders WHERE user_id = $1 ORDER BY id`, [user.id]);
  res.json(rows);
});

app.get("/orders/:id", auth, async (req, res) => {
  res.json(await loadOrder(parseId(req.params.id), (req as AuthRequest).user));
});

// Оплата заказа (целиком или частью): платить может только владелец заказа.
// Тело: method ("card" - по умолчанию, "paypal"), данные способа и amount - сумма этого платежа
// (по умолчанию весь остаток). Заказ становится оплаченным, когда сумма платежей достигает суммы заказа.
app.post("/orders/:id/pay", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const id = parseId(req.params.id);
  await inTransaction(async (db) => {
    const { rows } = await db.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [id]);
    const order = rows[0];
    if (!order || order.user_id !== user.id) throw new HttpError(404, "order not found");
    if (order.status !== "new") throw new HttpError(409, `order is ${order.status}`);
    if (order.total < MIN_PAYMENT[order.currency]) {
      throw new HttpError(422, `order total is below the minimum for payment (${MIN_PAYMENT[order.currency]})`);
    }
    const { rows: sums } = await db.query(
      `SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
      [id]
    );
    const remaining = order.total - sums[0].paid;
    const amount = req.body?.amount ?? remaining;
    if (!isInt(amount, 1)) throw new HttpError(400, "amount must be a positive integer");
    if (amount > remaining) throw new HttpError(422, `overpayment: remaining amount is ${remaining}`);

    // Способ оплаты выбирает покупатель: "card" (по умолчанию) или "paypal".
    const method = req.body?.method ?? "card";
    let approved: boolean;
    let paymentRef: string; // последние 4 цифры карты или email PayPal - нужны для возврата
    if (method === "card") {
      approved = chargeCard(req.body?.cardNumber, amount, order.currency);
      paymentRef = req.body.cardNumber.slice(-4);
    } else if (method === "paypal") {
      approved = paypalCapture(req.body?.paypalEmail, amount, order.currency).state === "approved";
      paymentRef = req.body.paypalEmail;
    } else {
      throw new HttpError(400, "method must be card or paypal");
    }
    if (!approved) throw new HttpError(402, "payment declined");
    await db.query(
      `INSERT INTO payments (order_id, amount, currency, method, ref, status) VALUES ($1, $2, $3, $4, $5, 'succeeded')`,
      [id, amount, order.currency, method, paymentRef]
    );
    if (amount === remaining) await db.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [id]);
  });
  res.json(await loadOrder(id, user));
});

// Администратор отмечает оплаченный заказ как доставленный.
app.post("/orders/:id/deliver", auth, adminOnly, async (req, res) => {
  const id = parseId(req.params.id);
  await findVisibleOrder(id, (req as AuthRequest).user);
  const { rows } = await pool.query(
    `UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' RETURNING id`,
    [id]
  );
  if (rows.length === 0) {
    const order = await pool.query(`SELECT status FROM orders WHERE id = $1`, [id]);
    if (order.rows.length === 0) throw new HttpError(404, "order not found");
    throw new HttpError(409, `order is ${order.rows[0].status}`);
  }
  res.json(await loadOrder(id, (req as AuthRequest).user));
});

// Администратор отмечает, что сборка заказа начата (оплаченного или ещё нет).
app.post("/orders/:id/start-assembly", auth, adminOnly, async (req, res) => {
  const id = parseId(req.params.id);
  await findVisibleOrder(id, (req as AuthRequest).user);
  const { rows } = await pool.query(
    `UPDATE orders SET assembly_started = true
     WHERE id = $1 AND status IN ('new', 'paid') AND NOT assembly_started RETURNING id`,
    [id]
  );
  if (rows.length === 0) {
    const order = await pool.query(`SELECT status FROM orders WHERE id = $1`, [id]);
    if (order.rows.length === 0) throw new HttpError(404, "order not found");
    throw new HttpError(409, order.rows[0].status === "new" || order.rows[0].status === "paid"
      ? "assembly already started" : `order is ${order.rows[0].status}`);
  }
  res.json(await loadOrder(id, (req as AuthRequest).user));
});

// Отмена заказа, пока не началась сборка: остатки возвращаются на склад,
// оплаченный заказ возвращает деньги тем же способом, которым платили.
// Причину отмены указывает тот, кто отменяет; она попадает в возврат и в уведомление.
app.post("/orders/:id/cancel", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const id = parseId(req.params.id);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.length > 500) throw new HttpError(400, "reason is required (up to 500 characters)");
  const ownerId = await inTransaction(async (db) => {
    const { rows } = await db.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [id]);
    const order = rows[0];
    if (!order || !canSee(user, order)) throw new HttpError(404, "order not found");
    // Отменять (а значит и делать возврат) могут владелец заказа и администратор (заказы своего региона).
    // Менеджер заказ видит, но не отменяет; поддержка не отменяет вообще.
    if (user.role === "support" || (order.user_id !== user.id && user.role !== "admin")) {
      throw new HttpError(403, "not allowed to cancel this order");
    }
    if (order.status !== "new" && order.status !== "paid") throw new HttpError(409, `order is ${order.status}`);
    if (order.assembly_started) throw new HttpError(409, "assembly already started");
    // Возвращаем всё, что ещё не возвращено по каждому платежу. Если шлюз отказал
    // хотя бы в одном возврате, отмена не выполняется целиком.
    const { rows: payments } = await db.query(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id`,
      [id]
    );
    for (const payment of payments) {
      await refundPayment(db, id, payment, payment.amount - payment.refunded_amount, reason);
    }
    // На склад возвращаются позиции, которые не были возвращены ранее частичными возвратами.
    await db.query(
      `UPDATE products p SET stock = p.stock + (i.quantity - i.returned_quantity) FROM order_items i
       WHERE i.order_id = $1 AND i.product_id = p.id`,
      [id]
    );
    await db.query(`UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`, [id, reason]);
    return order.user_id as number;
  });
  await sendNotification(ownerId, `Заказ ${id} отменён. Причина: ${reason}`);
  res.json(await loadOrder(id, user));
});

// Возврат денег за часть позиций без отмены заказа: менеджер или администратор региона заказа.
// Тело: items - [{productId, quantity}], reason - причина (необязательно).
// Сумма = доля возвращаемых позиций в сумме заказа после скидки; по нескольким возвратам
// суммы считаются нарастающим итогом, поэтому вместе они не превысят оплаченного.
// Возврат распределяется по платежам начиная с последнего.
app.post("/orders/:id/refund", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  const id = parseId(req.params.id);
  const { items, reason = null } = req.body ?? {};
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, "items are required");
  if (reason !== null && (typeof reason !== "string" || reason.length > 500)) throw new HttpError(400, "invalid reason");
  const wanted = new Map<number, number>(); // productId -> quantity
  for (const item of items) {
    if (!isInt(item?.productId, 1) || !isInt(item?.quantity, 1)) throw new HttpError(400, "invalid item");
    wanted.set(item.productId, (wanted.get(item.productId) ?? 0) + item.quantity);
  }

  await inTransaction(async (db) => {
    const { rows } = await db.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [id]);
    const order = rows[0];
    if (!order || !canSee(user, order)) throw new HttpError(404, "order not found");
    const isStaff = user.role === "admin" || user.role === "manager";
    if (!isStaff || user.region !== order.delivery_region) throw new HttpError(403, "not allowed to refund this order");
    if (order.status !== "paid" && order.status !== "delivered") throw new HttpError(409, `order is ${order.status}`);

    const { rows: lines } = await db.query(
      `SELECT product_id, quantity, price, returned_quantity FROM order_items WHERE order_id = $1`,
      [id]
    );
    let subtotal = 0;
    let returnedBefore = 0;
    let returnedNow = 0;
    for (const line of lines) {
      subtotal += line.price * line.quantity;
      returnedBefore += line.price * line.returned_quantity;
      returnedNow += line.price * (wanted.get(line.product_id) ?? 0);
    }
    for (const [productId, quantity] of wanted) {
      const line = lines.find((l) => l.product_id === productId);
      if (!line) throw new HttpError(400, `product ${productId} is not in the order`);
      if (quantity > line.quantity - line.returned_quantity) {
        throw new HttpError(422, `only ${line.quantity - line.returned_quantity} of product ${productId} can be returned`);
      }
    }

    // Сумма заказа после скидки, приходящаяся на возвращённые позиции (нарастающим итогом, без потерь на округлении).
    const shareOf = (part: number) => Number((BigInt(part) * BigInt(order.total)) / BigInt(subtotal));
    let left = shareOf(returnedBefore + returnedNow) - shareOf(returnedBefore);

    const { rows: payments } = await db.query(
      `SELECT * FROM payments WHERE order_id = $1 AND amount > refunded_amount ORDER BY id DESC`,
      [id]
    );
    for (const payment of payments) {
      const part = Math.min(left, payment.amount - payment.refunded_amount);
      if (part > 0) await refundPayment(db, id, payment, part, reason);
      left -= part;
    }
    if (left > 0) throw new HttpError(409, "refund exceeds the paid amount");

    for (const [productId, quantity] of wanted) {
      await db.query(
        `UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2`,
        [id, productId, quantity]
      );
      await db.query(`UPDATE products SET stock = stock + $2 WHERE id = $1`, [productId, quantity]);
    }
  });
  res.json(await loadOrder(id, user));
});

// Платежи по заказам своего региона: видят поддержка и администратор.
app.get("/payments", auth, async (req, res) => {
  const user = (req as AuthRequest).user;
  if (user.role !== "support" && user.role !== "admin") throw new HttpError(403, "support or admin only");
  const { rows } = await pool.query(
    `SELECT p.id, p.order_id, o.user_id, p.amount, p.refunded_amount, p.currency, p.method, p.status = 'refunded' AS refunded
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1 ORDER BY p.id`,
    [user.region]
  );
  res.json(rows);
});

app.get("/notifications", auth, async (req, res) => {
  const { rows } = await pool.query(`SELECT text, created_at FROM notifications WHERE user_id = $1 ORDER BY id`, [
    (req as AuthRequest).user.id,
  ]);
  res.json(rows);
});

// ---------- errors ----------

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
  } else if (err.type === "entity.parse.failed") {
    res.status(400).json({ error: "invalid json" });
  } else {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  }
});
