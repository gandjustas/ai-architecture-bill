import express, { type ErrorRequestHandler } from "express";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Pool, type PoolClient } from "pg";

const app = express();
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const hashPassword = promisify(scrypt);
app.use(express.json());

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function positiveInt(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) {
    fail(400, "Ожидается положительное целое число в пределах integer");
  }
  return value;
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

app.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || typeof password !== "string" || password.length < 8) {
    fail(400, "Укажите email и пароль длиной от 8 символов");
  }
  const salt = randomBytes(16).toString("hex");
  const hash = await hashPassword(password, salt, 64) as Buffer;
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role`,
    [email.toLowerCase(), salt + ":" + hash.toString("hex")]
  );
  if (!rows.length) fail(409, "Email уже зарегистрирован");
  res.status(201).json(rows[0]);
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    fail(400, "Укажите email и пароль");
  }
  const { rows } = await db.query("SELECT * FROM users WHERE email = $1", [email.toLowerCase()]);
  const user = rows[0];
  if (!user) fail(401, "Неверный email или пароль");
  const [salt, expected] = user.password_hash.split(":");
  const hash = await hashPassword(password, salt, 64) as Buffer;
  if (!timingSafeEqual(hash, Buffer.from(expected, "hex"))) {
    fail(401, "Неверный email или пароль");
  }
  const token = randomBytes(32).toString("hex");
  await db.query("INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)", [tokenHash(token), user.id]);
  res.json({ token, role: user.role });
});

app.get("/products", async (_req, res) => {
  const { rows } = await db.query("SELECT * FROM products ORDER BY id");
  res.json(rows);
});

app.use(async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (!token) fail(401, "Требуется авторизация");
  const { rows } = await db.query(
    `SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash(token)]
  );
  if (!rows.length) fail(401, "Сессия недействительна");
  res.locals.user = rows[0];
  next();
});

app.get("/cart", async (_req, res) => {
  const { rows } = await db.query(
    `SELECT p.*, c.quantity FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`,
    [res.locals.user.id]
  );
  res.json(rows);
});

app.put("/cart/:id", async (req, res) => {
  const productId = positiveInt(Number(req.params.id));
  const quantity = req.body?.quantity;
  if (quantity !== 0) positiveInt(quantity);
  const userId = res.locals.user.id;
  await transaction(async client => {
    // Изменение корзины и оформление заказа одного покупателя выполняются по очереди.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (quantity === 0) {
      await client.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
      return;
    }
    const { rows } = await client.query("SELECT stock FROM products WHERE id = $1", [productId]);
    if (!rows.length) fail(404, "Товар не найден");
    if (rows[0].stock < quantity) fail(409, "Недостаточно товара");
    await client.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = excluded.quantity`,
      [userId, productId, quantity]
    );
  });
  res.sendStatus(204);
});

app.post("/orders", async (_req, res) => {
  const userId = res.locals.user.id;
  const order = await transaction(async client => {
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const { rows: items } = await client.query(
      "SELECT * FROM cart_items WHERE user_id = $1 ORDER BY product_id", [userId]
    );
    if (!items.length) fail(409, "Корзина пуста");
    const { rows } = await client.query("INSERT INTO orders (user_id) VALUES ($1) RETURNING *", [userId]);
    const order = rows[0];
    let total = 0;
    for (const item of items) {
      const product = await client.query(
        `UPDATE products SET stock = stock - $2
         WHERE id = $1 AND stock >= $2 RETURNING price_kopecks`,
        [item.product_id, item.quantity]
      );
      if (!product.rowCount) fail(409, "Недостаточно товара с ID " + item.product_id);
      const price = product.rows[0].price_kopecks;
      total += price * item.quantity;
      if (!Number.isSafeInteger(total)) fail(400, "Слишком большая сумма заказа");
      await client.query(
        "INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)",
        [order.id, item.product_id, item.quantity, price]
      );
    }
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return { ...order, total_kopecks: total };
  });
  res.status(201).json(order);
});

app.get("/orders", async (_req, res) => {
  const user = res.locals.user;
  const { rows } = await db.query(
    `SELECT o.*, sum(i.price_kopecks::bigint * i.quantity) AS total_kopecks,
            json_agg(i ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = $1 OR $2::boolean
     GROUP BY o.id ORDER BY o.id DESC`,
    [user.id, user.role === "admin"]
  );
  for (const order of rows) order.total_kopecks = Number(order.total_kopecks);
  res.json(rows);
});

async function orderTotal(client: PoolClient, id: number) {
  const { rows } = await client.query(
    "SELECT sum(price_kopecks::bigint * quantity) AS kopecks FROM order_items WHERE order_id = $1",
    [id]
  );
  return Number(rows[0].kopecks);
}

function paypalAmount(kopecks: number) {
  const value = Math.floor(kopecks / 100) + "." + String(kopecks % 100).padStart(2, "0");
  return { currency: "RUB", value };
}

function chargeCard(token: string, amountKopecks: number) {
  return token === "test_ok" && amountKopecks > 0;
}

function capturePayPal(payment: { payerId: string; amount: { currency: string; value: string } }) {
  if (payment.payerId === "test_denied" || payment.amount.currency !== "RUB") {
    return { status: "DENIED" };
  }
  return { status: "COMPLETED" };
}

// В заглушках номер заказа служит ссылкой на единственный успешный платёж.
function refundCard(orderId: number, kopecks: number) {
  if (kopecks <= 0) fail(502, "Банк отклонил возврат");
  return "card-" + orderId + "-" + randomUUID();
}

function refundPayPal(request: { invoiceId: string; amount: { currency: string; value: string } }) {
  if (request.amount.currency !== "RUB") fail(502, "PayPal отклонил возврат");
  return { id: "paypal-" + request.invoiceId + "-" + randomUUID(), status: "COMPLETED" };
}

function notifyBuyer(email: string, orderId: number, refunded: boolean) {
  console.log("Уведомление для " + email + ". Заказ №" + orderId + " отменён." +
    (refunded ? " Деньги возвращены." : ""));
}

app.post("/orders/:id/pay", async (req, res) => {
  const id = positiveInt(Number(req.params.id));
  const { method = "card", card_token, payer_id } = req.body ?? {};
  if (method !== "card" && method !== "paypal") fail(400, "Неизвестный способ оплаты");
  const order = await transaction(async client => {
    const { rows } = await client.query(
      "SELECT status FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [id, res.locals.user.id]
    );
    if (!rows.length) fail(404, "Заказ не найден");
    if (rows[0].status !== "pending") fail(409, "Оплата невозможна");
    const kopecks = await orderTotal(client, id);
    if (method === "card") {
      if (card_token !== "test_ok" && card_token !== "test_declined") fail(400, "Укажите тестовый токен карты");
      if (!chargeCard(card_token, kopecks)) fail(402, "Банк отклонил платёж");
    } else {
      if (payer_id !== "test_payer" && payer_id !== "test_denied") fail(400, "Укажите тестовый ID плательщика PayPal");
      const payment = capturePayPal({ payerId: payer_id, amount: paypalAmount(kopecks) });
      if (payment.status !== "COMPLETED") fail(402, "PayPal отклонил платёж");
    }
    const result = await client.query(
      "UPDATE orders SET status = 'paid', payment_method = $2 WHERE id = $1 RETURNING *", [id, method]
    );
    return result.rows[0];
  });
  res.json(order);
});

app.post("/orders/:id/deliver", async (req, res) => {
  if (res.locals.user.role !== "admin") fail(403, "Требуются права администратора");
  const id = positiveInt(Number(req.params.id));
  const { rows } = await db.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' RETURNING *", [id]
  );
  if (!rows.length) fail(409, "Для доставки нужен оплаченный заказ");
  res.json(rows[0]);
});

app.post("/orders/:id/cancel", async (req, res) => {
  const id = positiveInt(Number(req.params.id));
  const { order, email } = await transaction(async client => {
    const { rows } = await client.query(
      `SELECT o.status, o.payment_method, u.email
       FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 AND o.user_id = $2 FOR UPDATE OF o`,
      [id, res.locals.user.id]
    );
    const current = rows[0];
    if (!current) fail(404, "Заказ не найден");
    if (current.status === "delivered") fail(409, "Доставленный заказ нельзя отменить");
    if (current.status === "cancelled") fail(409, "Заказ уже отменён");

    let refundId = null;
    if (current.status === "paid") {
      const kopecks = await orderTotal(client, id);
      if (current.payment_method === "card") {
        refundId = refundCard(id, kopecks);
      } else if (current.payment_method === "paypal") {
        const refund = refundPayPal({ invoiceId: String(id), amount: paypalAmount(kopecks) });
        refundId = refund.id;
      } else {
        fail(409, "Неизвестен способ оплаты заказа");
      }
    }

    const items = await client.query(
      "SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id", [id]
    );
    for (const item of items.rows) {
      await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [item.product_id, item.quantity]);
    }
    const result = await client.query(
      "UPDATE orders SET status = 'cancelled', refund_id = $2 WHERE id = $1 RETURNING *", [id, refundId]
    );
    return { order: result.rows[0], email: current.email };
  });
  notifyBuyer(email, order.id, order.refund_id !== null);
  res.json(order);
});

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Внутренняя ошибка сервера" });
};
app.use(handleError);
app.listen(Number(process.env.PORT ?? 3000));
