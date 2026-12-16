import express, { Request, Response, NextFunction } from "express";
import { Pool, PoolClient } from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret";
// Пользователь, зарегистрировавшийся с этим email, становится администратором
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;

interface AuthRequest extends Request {
  user?: { id: number; role: string; region: string | null };
}

// Регион, заказы которого видит сотрудник (менеджер или администратор); для остальных null,
// а сравнение delivery_region = NULL в SQL никогда не истинно
function staffRegion(user: { role: string; region: string | null }) {
  return user.role === "manager" || user.role === "admin" ? user.region : null;
}

const app = express();
app.use(express.json());

// Ошибка с HTTP-статусом
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// Оборачивает async-обработчик, чтобы ошибки попадали в обработчик ошибок
const wrap =
  (fn: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

// Выполняет функцию в транзакции
async function inTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

function auth(req: AuthRequest, _res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  try {
    req.user = jwt.verify(header.replace("Bearer ", ""), JWT_SECRET) as { id: number; role: string; region: string | null };
    next();
  } catch {
    next(new HttpError(401, "Требуется вход"));
  }
}

function adminOnly(req: AuthRequest, _res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") return next(new HttpError(403, "Только для администратора"));
  next();
}

function isPositiveInt(n: unknown): n is number {
  return Number.isInteger(n) && (n as number) > 0;
}

// ---------- Пользователи ----------

app.post("/register", wrap(async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || !email.includes("@") || typeof password !== "string" || password.length < 6) {
    throw new HttpError(400, "Нужны email и пароль (от 6 символов)");
  }
  const role = email === ADMIN_EMAIL ? "admin" : "customer";
  const region = typeof req.body.region === "string" && req.body.region.trim() ? req.body.region.trim() : null;
  const hash = await bcrypt.hash(password, 10);
  try {
    const r = await pool.query(
      "INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, email, role, region",
      [email, hash, role, region]
    );
    res.status(201).json(r.rows[0]);
  } catch (e: any) {
    if (e.code === "23505") throw new HttpError(409, "Email уже занят");
    throw e;
  }
}));

app.post("/login", wrap(async (req, res) => {
  const { email, password } = req.body;
  const r = await pool.query("SELECT * FROM users WHERE email = $1", [email]);
  const user = r.rows[0];
  if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
    throw new HttpError(401, "Неверный email или пароль");
  }
  const token = jwt.sign({ id: user.id, role: user.role, region: user.region },JWT_SECRET, { expiresIn: "1d" });
  res.json({ token });
}));

// ---------- Каталог ----------

const CURRENCIES = ["RUB", "USD", "EUR"];

app.get("/products", wrap(async (_req, res) => {
  const r = await pool.query("SELECT id, name, price, currency, stock FROM products ORDER BY id");
  res.json(r.rows);
}));

app.post("/products", auth, adminOnly, wrap(async (req, res) => {
  const { name, price, stock } = req.body;
  const currency = req.body.currency ?? "RUB";
  if (typeof name !== "string" || !name || !Number.isInteger(price) || price < 0 || !Number.isInteger(stock) || stock < 0 || !CURRENCIES.includes(currency)) {
    throw new HttpError(400, "Нужны name, price (в минимальных единицах валюты, целое), currency (RUB, USD, EUR) и stock (целое)");
  }
  const r = await pool.query(
    "INSERT INTO products (name, price, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *",
    [name, price, currency, stock]
  );
  res.status(201).json(r.rows[0]);
}));

app.put("/products/:id", auth, adminOnly, wrap(async (req, res) => {
  const { name, price, stock } = req.body;
  const currency = req.body.currency ?? "RUB";
  if (typeof name !== "string" || !name || !Number.isInteger(price) || price < 0 || !Number.isInteger(stock) || stock < 0 || !CURRENCIES.includes(currency)) {
    throw new HttpError(400, "Нужны name, price (в минимальных единицах валюты, целое), currency (RUB, USD, EUR) и stock (целое)");
  }
  const r = await pool.query(
    "UPDATE products SET name = $1, price = $2, currency = $3, stock = $4 WHERE id = $5 RETURNING *",
    [name, price, currency, stock, req.params.id]
  );
  if (r.rows.length === 0) throw new HttpError(404, "Товар не найден");
  res.json(r.rows[0]);
}));

// ---------- Корзина ----------

app.get("/cart", auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT p.id AS product_id, p.name, p.price, p.currency, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`,
    [req.user!.id]
  );
  const total = r.rows.reduce((sum, i) => sum + i.price * i.quantity, 0);
  res.json({ items: r.rows, total, currency: r.rows[0]?.currency ?? null });
}));

// Устанавливает количество товара в корзине; quantity = 0 удаляет товар
app.put("/cart/items", auth, wrap(async (req, res) => {
  const { productId, quantity } = req.body;
  if (!isPositiveInt(productId) || !Number.isInteger(quantity) || quantity < 0) {
    throw new HttpError(400, "Нужны productId и quantity (целое, 0 — удалить)");
  }
  if (quantity === 0) {
    await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [req.user!.id, productId]);
    return res.status(204).end();
  }
  const p = await pool.query("SELECT currency FROM products WHERE id = $1", [productId]);
  if (p.rows.length === 0) throw new HttpError(404, "Товар не найден");
  // В корзине не должно быть товаров в разных валютах
  const other = await pool.query(
    `SELECT 1 FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 AND c.product_id <> $2 AND p.currency <> $3 LIMIT 1`,
    [req.user!.id, productId, p.rows[0].currency]
  );
  if (other.rows.length > 0) throw new HttpError(409, "В корзине уже есть товары в другой валюте");
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
    [req.user!.id, productId, quantity]
  );
  res.status(204).end();
}));

app.delete("/cart", auth, wrap(async (req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1", [req.user!.id]);
  res.status(204).end();
}));

// ---------- Заказы ----------

// Сумма заказа, выше которой действует скидка 10%: 5000 RUB (эквивалент 100 USD / 100 EUR)
const BIG_ORDER: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

// Оформление заказа из корзины, остатки списываются.
// Тело: {deliveryAddress: {region, line}, promoCode?} (поддерживается SALE20); регион доставки берётся из адреса
app.post("/orders", auth, wrap(async (req, res) => {
  const userId = req.user!.id;
  const addr = req.body.deliveryAddress;
  if (!addr || typeof addr.region !== "string" || !addr.region.trim() || typeof addr.line !== "string" || !addr.line.trim()) {
    throw new HttpError(400, "Нужен deliveryAddress: {region, line}");
  }
  const deliveryRegion = addr.region.trim();
  const deliveryAddress = addr.line.trim();
  const promoCode = typeof req.body.promoCode === "string" ? req.body.promoCode.trim() : "";
  if (promoCode && promoCode !== "SALE20") throw new HttpError(400, "Неизвестный промокод");
  const order = await inTransaction(async (c) => {
    // FOR UPDATE блокирует товары, чтобы параллельные заказы не ушли в минус
    const items = (
      await c.query(
        `SELECT p.id AS product_id, p.name, p.price, p.currency, p.stock, ci.quantity
         FROM cart_items ci JOIN products p ON p.id = ci.product_id
         WHERE ci.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
        [userId]
      )
    ).rows;
    if (items.length === 0) throw new HttpError(400, "Корзина пуста");
    for (const i of items) {
      if (i.stock < i.quantity) throw new HttpError(409, `Недостаточно товара на складе: ${i.name}`);
    }
    const currency = items[0].currency;
    if (items.some((i) => i.currency !== currency)) {
      throw new HttpError(409, "В заказе нельзя смешивать товары в разных валютах");
    }
    const subtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    // Скидки не складываются: берётся большая, но не больше 50%
    let percent = subtotal > BIG_ORDER[currency] ? 10 : 0;
    if (promoCode === "SALE20") percent = Math.max(percent, 20);
    percent = Math.min(percent, 50);
    const discount = Math.floor((subtotal * percent) / 100);
    const total = subtotal - discount; // дальше оплата, возврат и минимальная сумма работают с ним
    const o = (
      await c.query(
        `INSERT INTO orders (user_id, subtotal, discount, promo_code, total, currency, delivery_region, delivery_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [userId, subtotal, discount, promoCode || null, total, currency, deliveryRegion, deliveryAddress]
      )
    ).rows[0];
    for (const i of items) {
      await c.query(
        "INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)",
        [o.id, i.product_id, i.quantity, i.price]
      );
      await c.query("UPDATE products SET stock = stock - $1 WHERE id = $2", [i.quantity, i.product_id]);
    }
    await c.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return o;
  });
  res.status(201).json(order);
}));

// Покупатель видит свои заказы; менеджер и администратор — ещё и заказы своего региона
app.get("/orders", auth, wrap(async (req, res) => {
  const r = await pool.query(
    "SELECT * FROM orders WHERE user_id = $1 OR delivery_region = $2 ORDER BY id DESC",
    [req.user!.id, staffRegion(req.user!)]
  );
  res.json(r.rows);
}));

// Платежи: администратор видит все, поддержка — только по заказам своего региона.
// Возвращать деньги поддержка не может.
app.get("/payments", auth, wrap(async (req, res) => {
  const role = req.user!.role;
  if (role !== "admin" && role !== "support") throw new HttpError(403, "Недостаточно прав");
  const r = await pool.query(
    `SELECT p.id, p.order_id, o.user_id, o.delivery_region, p.method, p.amount, p.refunded_amount, o.currency, p.ref, p.status, p.created_at
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE $1 OR o.delivery_region = $2 ORDER BY p.id DESC`,
    [role === "admin", req.user!.region]
  );
  res.json(r.rows);
}));

// Администратор назначает роль и (необязательно) регион пользователю
app.put("/users/:id/role", auth, adminOnly, wrap(async (req, res) => {
  const { role } = req.body;
  if (!["customer", "manager", "support", "admin"].includes(role)) {
    throw new HttpError(400, "role: customer, manager, support или admin");
  }
  const region = typeof req.body.region === "string" && req.body.region.trim() ? req.body.region.trim() : null;
  const r = await pool.query(
    "UPDATE users SET role = $1, region = COALESCE($2, region) WHERE id = $3 RETURNING id, email, role, region",
    [role, region, req.params.id]
  );
  if (r.rows.length === 0) throw new HttpError(404, "Пользователь не найден");
  res.json(r.rows[0]);
}));

app.get("/orders/:id", auth, wrap(async (req, res) => {
  const o = (await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id])).rows[0];
  if (!o || (o.user_id !== req.user!.id && o.delivery_region !== staffRegion(req.user!))) {
    throw new HttpError(404, "Заказ не найден");
  }
  const items = (
    await pool.query(
      `SELECT oi.product_id, p.name, oi.quantity, oi.refunded_quantity, oi.price
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = $1 ORDER BY oi.product_id`,
      [o.id]
    )
  ).rows;
  const payments = (
    await pool.query("SELECT id, method, amount, refunded_amount, status, created_at FROM payments WHERE order_id = $1 ORDER BY id", [o.id])
  ).rows;
  res.json({ ...o, items, payments });
}));

// Находит заказ пользователя (или любой заказ региона region, если он передан) и блокирует его строку
// на время транзакции
async function lockOwnOrder(c: PoolClient, orderId: string, userId: number, region: string | null = null) {
  const o = (
    await c.query("SELECT * FROM orders WHERE id = $1 AND (user_id = $2 OR delivery_region = $3) FOR UPDATE", [
      orderId,
      userId,
      region,
    ])
  ).rows[0];
  if (!o) throw new HttpError(404, "Заказ не найден");
  return o;
}

// Оплата и возврат проходят в валюте заказа. Платёжный шлюз — заглушка: карта, оканчивающаяся на 0000, отклоняется
function fakePaymentGateway(cardNumber: string, amount: number, currency: string): boolean {
  console.log(`[card] списание ${amount} (${currency})`);
  return !cardNumber.endsWith("0000") && amount > 0;
}
// Возврат на карту (заглушка, всегда успешен)
function fakeCardRefund(paymentRef: string, amount: number, currency: string, reason: string): boolean {
  console.log(`[card] возврат ${amount} (${currency}) по платежу ${paymentRef}, причина: ${reason}`);
  return true;
}
// Возврат через PayPal (заглушка, всегда успешен)
function fakePaypalRefund(captureId: string, amount: number, currency: string, reason: string): { status: "COMPLETED" } {
  console.log(`[paypal] refund ${(amount / 100).toFixed(2)} ${currency} по capture ${captureId}, note: ${reason}`);
  return { status: "COMPLETED" };
}
// Возвращает покупателю amount, распределяя сумму по платежам заказа (по порядку), каждую часть —
// тем же способом, которым был сделан платёж
async function refundMoney(c: PoolClient, orderId: number, amount: number, currency: string, reason: string) {
  const payments = (
    await c.query("SELECT * FROM payments WHERE order_id = $1 AND amount > refunded_amount ORDER BY id", [orderId])
  ).rows;
  let left = amount;
  for (const p of payments) {
    if (left === 0) break;
    const part = Math.min(left, p.amount - p.refunded_amount);
    const ok =
      p.method === "card"
        ? fakeCardRefund(p.ref, part, currency, reason)
        : fakePaypalRefund(p.ref, part, currency, reason).status === "COMPLETED";
    if (!ok) throw new HttpError(502, "Не удалось вернуть деньги");
    await c.query(
      `UPDATE payments SET refunded_amount = refunded_amount + $1,
         status = CASE WHEN refunded_amount + $1 = amount THEN 'refunded' ELSE status END
       WHERE id = $2`,
      [part, p.id]
    );
    left -= part;
  }
  if (left > 0) throw new HttpError(409, "Возврат превышает оплаченную сумму");
}

// Уведомление покупателю (заглушка)
function fakeNotify(userId: number, text: string) {
  console.log(`[уведомление пользователю ${userId}] ${text}`);
}

// Заглушка PayPal: API двухшаговый — сначала создаётся PayPal-заказ, затем он подтверждается (capture).
// Аккаунт, начинающийся с "declined", не проходит.
function fakePaypalCreateOrder(amount: number, currency: string, account: string) {
  return { id: `PAYPAL-${Date.now()}`, account, amount: (amount / 100).toFixed(2), currency };
}
function fakePaypalCapture(paypalOrder: { account: string }): { status: "COMPLETED" | "DECLINED" } {
  return { status: paypalOrder.account.startsWith("declined") ? "DECLINED" : "COMPLETED" };
}

// Минимальная сумма оплаты в минимальных единицах валюты: 100 руб., 2 USD, 2 EUR
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Заказ можно оплачивать частями, в том числе разными способами. Один вызов — один платёж.
// Тело: {method: "card", cardNumber, amount?} или {method: "paypal", paypalAccount, amount?};
// amount — сумма платежа в минимальных единицах валюты, по умолчанию весь остаток. Переплата запрещена.
// Когда сумма успешных платежей достигает суммы заказа, заказ становится paid.
app.post("/orders/:id/pay", auth, wrap(async (req, res) => {
  const { method } = req.body;
  const cardNumber = String(req.body.cardNumber || "").replace(/\s/g, "");
  const paypalAccount = String(req.body.paypalAccount || "");
  if (method === "card") {
    if (!/^\d{16}$/.test(cardNumber)) throw new HttpError(400, "Нужен cardNumber (16 цифр)");
  } else if (method === "paypal") {
    if (!paypalAccount.includes("@")) throw new HttpError(400, "Нужен paypalAccount (email)");
  } else {
    throw new HttpError(400, "method должен быть card или paypal");
  }
  const order = await inTransaction(async (c) => {
    const o = await lockOwnOrder(c, req.params.id, req.user!.id);
    if (o.status !== "new") throw new HttpError(409, `Заказ в статусе ${o.status}, оплата невозможна`);
    if (o.total < MIN_PAYMENT[o.currency]) {
      throw new HttpError(400, `Минимальная сумма оплаты: ${MIN_PAYMENT[o.currency] / 100} ${o.currency}`);
    }
    const alreadyPaid = (
      await c.query("SELECT COALESCE(SUM(amount), 0)::int AS s FROM payments WHERE order_id = $1 AND status = 'succeeded'", [o.id])
    ).rows[0].s;
    const remaining = o.total - alreadyPaid;
    const amount = req.body.amount ?? remaining;
    if (!isPositiveInt(amount)) throw new HttpError(400, "amount должен быть целым положительным числом");
    if (amount > remaining) throw new HttpError(400, `Переплата запрещена, осталось оплатить: ${remaining}`);
    const ok =
      method === "card"
        ? fakePaymentGateway(cardNumber, amount, o.currency)
        : fakePaypalCapture(fakePaypalCreateOrder(amount, o.currency, paypalAccount)).status === "COMPLETED";
    if (!ok) throw new HttpError(402, "Платёж отклонён");
    const ref = `${method}-${o.id}-${Date.now()}`;
    await c.query("INSERT INTO payments (order_id, method, amount, ref) VALUES ($1, $2, $3, $4)", [o.id, method, amount, ref]);
    if (alreadyPaid + amount >= o.total) {
      await c.query("UPDATE orders SET status = 'paid' WHERE id = $1", [o.id]);
    }
    const updated = (await c.query("SELECT * FROM orders WHERE id = $1", [o.id])).rows[0];
    return { ...updated, paid: alreadyPaid + amount, remaining: remaining - amount };
  });
  res.json(order);
}));

// Администратор отмечает оплаченный заказ доставленным
app.post("/orders/:id/deliver", auth, adminOnly, wrap(async (req, res) => {
  const r = await pool.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' AND delivery_region = $2 RETURNING *",
    [req.params.id, req.user!.region]
  );
  if (r.rows.length === 0) throw new HttpError(409, "Заказ не найден в вашем регионе или не в статусе paid");
  res.json(r.rows[0]);
}));

// Менеджер или администратор отмечает, что сборка заказа начата (заказ new или paid)
app.post("/orders/:id/start-picking", auth, wrap(async (req, res) => {
  if (req.user!.role !== "admin" && req.user!.role !== "manager") throw new HttpError(403, "Недостаточно прав");
  const r = await pool.query(
    "UPDATE orders SET picking_started = true WHERE id = $1 AND status IN ('new', 'paid') AND delivery_region = $2 RETURNING *",
    [req.params.id, req.user!.region]
  );
  if (r.rows.length === 0) throw new HttpError(409, "Заказ не найден в вашем регионе или не в статусе new/paid");
  res.json(r.rows[0]);
}));

// Частичный возврат без отмены заказа: менеджер или администратор возвращает деньги за часть позиций
// своего региона. Тело: {items: [{productId, quantity}], reason}. Сумма = стоимость возвращаемых позиций
// с учётом скидки заказа; возвращённые позиции идут обратно на склад.
app.post("/orders/:id/refunds", auth, wrap(async (req, res) => {
  const role = req.user!.role;
  if (role !== "admin" && role !== "manager") throw new HttpError(403, "Недостаточно прав");
  const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
  if (!reason) throw new HttpError(400, "Нужна причина возврата (reason)");
  const items = req.body.items;
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, "Нужен непустой список items");
  const result = await inTransaction(async (c) => {
    const o = (
      await c.query("SELECT * FROM orders WHERE id = $1 AND delivery_region = $2 FOR UPDATE", [
        req.params.id,
        req.user!.region,
      ])
    ).rows[0];
    if (!o) throw new HttpError(404, "Заказ не найден");
    if (o.status !== "paid" && o.status !== "delivered") {
      throw new HttpError(409, `Заказ в статусе ${o.status}, возврат невозможен`);
    }
    const rows = (await c.query("SELECT * FROM order_items WHERE order_id = $1 FOR UPDATE", [o.id])).rows;
    const byProduct = new Map(rows.map((r) => [r.product_id, r]));
    for (const it of items) {
      const row = byProduct.get(it?.productId);
      if (!row || !isPositiveInt(it.quantity)) throw new HttpError(400, "Каждая позиция: {productId из заказа, quantity > 0}");
      if (it.quantity > row.quantity - row.refunded_quantity) {
        throw new HttpError(409, `Нельзя вернуть больше, чем куплено и ещё не возвращено (товар ${row.product_id})`);
      }
      row.refunded_quantity += it.quantity;
      await c.query("UPDATE order_items SET refunded_quantity = $1 WHERE order_id = $2 AND product_id = $3", [
        row.refunded_quantity,
        o.id,
        row.product_id,
      ]);
      await c.query("UPDATE products SET stock = stock + $1 WHERE id = $2", [it.quantity, row.product_id]);
    }
    // Скидка заказа распределяется пропорционально. Считаем от всех возвращённых позиций нарастающим итогом,
    // тогда при возврате всех позиций возвращается ровно сумма заказа без потерь на округлении.
    const itemsValue = rows.reduce((sum, r) => sum + r.price * r.refunded_quantity, 0);
    const target = o.subtotal > 0 ? Math.floor((itemsValue * o.total) / o.subtotal) : 0;
    const already = (
      await c.query("SELECT COALESCE(SUM(amount), 0)::int AS s FROM refunds WHERE order_id = $1", [o.id])
    ).rows[0].s;
    const amount = target - already;
    if (amount > 0) {
      await refundMoney(c, o.id, amount, o.currency, reason);
      await c.query("INSERT INTO refunds (order_id, amount, reason, created_by) VALUES ($1, $2, $3, $4)", [
        o.id,
        amount,
        reason,
        req.user!.id,
      ]);
      await c.query("UPDATE orders SET refunded = true WHERE id = $1", [o.id]);
    }
    return { orderId: o.id, userId: o.user_id, currency: o.currency, amount, totalRefunded: already + Math.max(amount, 0) };
  });
  fakeNotify(
    result.userId,
    `По заказу №${result.orderId} возвращено ${result.amount} (${result.currency}). Причина: ${reason}`
  );
  res.json({ orderId: result.orderId, refunded: result.amount, totalRefunded: result.totalRefunded, currency: result.currency });
}));

// Отмена заказа, пока сборка не началась: покупатель отменяет свои, администратор — любые.
// Причину (reason) передаёт тот, кто отменяет. Оплаченный заказ — с возвратом денег тем же
// провайдером. Остатки возвращаются на склад.
app.post("/orders/:id/cancel", auth, wrap(async (req, res) => {
  const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
  if (!reason) throw new HttpError(400, "Нужна причина отмены (reason)");
  const order = await inTransaction(async (c) => {
    // Менеджер отменяет только свои заказы, администратор — ещё и любые заказы своего региона
    const o = await lockOwnOrder(c, req.params.id, req.user!.id, req.user!.role === "admin" ? req.user!.region : null);
    if (o.status !== "new" && o.status !== "paid") {
      throw new HttpError(409, `Заказ в статусе ${o.status}, отмена невозможна`);
    }
    if (o.picking_started) throw new HttpError(409, "Сборка заказа начата, отмена невозможна");
    // Возвращаем всё, что оплачено и ещё не возвращено ранее (частичными возвратами)
    const toRefund = (
      await c.query("SELECT COALESCE(SUM(amount - refunded_amount), 0)::int AS s FROM payments WHERE order_id = $1", [o.id])
    ).rows[0].s;
    if (toRefund > 0) {
      await refundMoney(c, o.id, toRefund, o.currency, reason);
      await c.query("UPDATE orders SET refunded = true WHERE id = $1", [o.id]);
    }
    // На склад возвращаются только позиции, которые ещё не вернули частичными возвратами
    await c.query(
      `UPDATE products p SET stock = p.stock + (oi.quantity - oi.refunded_quantity)
       FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
      [o.id]
    );
    return (
      await c.query("UPDATE orders SET status = 'cancelled', cancel_reason = $2 WHERE id = $1 RETURNING *", [o.id, reason])
    ).rows[0];
  });
  fakeNotify(
    order.user_id,
    `Заказ №${order.id} отменён${order.refunded ? ", деньги возвращены" : ""}. Причина: ${reason}`
  );
  res.json(order);
}));

// ---------- Ошибки ----------

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "Внутренняя ошибка" });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Сервер запущен на порту ${port}`));
