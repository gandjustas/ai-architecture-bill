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

function requiredText(value: unknown, message: string) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) fail(400, message);
  return value.trim();
}

app.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  const region = requiredText(req.body?.region, "Укажите регион");
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || typeof password !== "string" || password.length < 8) {
    fail(400, "Укажите email и пароль длиной от 8 символов");
  }
  const salt = randomBytes(16).toString("hex");
  const hash = await hashPassword(password, salt, 64) as Buffer;
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email.toLowerCase(), salt + ":" + hash.toString("hex"), region]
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
  res.json({ token, role: user.role, region: user.region });
});

app.get("/products", async (_req, res) => {
  const { rows } = await db.query("SELECT * FROM products ORDER BY id");
  res.json(rows);
});

app.use(async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (!token) fail(401, "Требуется авторизация");
  const { rows } = await db.query(
    `SELECT u.id, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id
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

// PostgreSQL возвращает bigint строками. Суммы проверяем при оформлении.
function orderResponse(order: Record<string, unknown>) {
  return {
    ...order,
    discount_minor: Number(order.discount_minor),
    total_minor: Number(order.total_minor),
    paid_minor: Number(order.paid_minor),
    refunded_minor: Number(order.refunded_minor)
  };
}

app.post("/orders", async (req, res) => {
  const userId = res.locals.user.id;
  const address = req.body?.delivery_address;
  const region = requiredText(address?.region, "Укажите регион доставки");
  const line = requiredText(address?.line, "Укажите адрес доставки");
  const promo = req.body?.promo_code ?? null;
  if (promo !== null && promo !== "SALE20") fail(400, "Неизвестный промокод");
  const order = await transaction(async client => {
    const owner = await client.query(
      `SELECT id FROM users WHERE id = $1
       AND (role NOT IN ('admin', 'manager') OR lower(region) = lower($2)) FOR UPDATE`,
      [userId, region]
    );
    if (!owner.rowCount) fail(403, "Для этой роли доступна доставка только в свой регион");
    const { rows: items } = await client.query(
      `SELECT c.product_id, c.quantity, p.price_minor, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`, [userId]
    );
    if (!items.length) fail(409, "Корзина пуста");
    const currency = items[0].currency;
    if (items.some(item => item.currency !== currency)) {
      fail(409, "В одном заказе нельзя смешивать товары в разных валютах");
    }
    let subtotal = 0;
    for (const item of items) {
      if (item.stock < item.quantity) fail(409, "Недостаточно товара с ID " + item.product_id);
      subtotal += item.price_minor * item.quantity;
      if (!Number.isSafeInteger(subtotal)) fail(400, "Слишком большая сумма заказа");
    }

    const volumePercent = currency === "RUB" && subtotal > 500_000 ? 10 : 0;
    const promoPercent = promo === "SALE20" ? 20 : 0;
    const percent = Math.max(volumePercent, promoPercent);
    // Округляем скидку один раз для всего заказа до ближайшей копейки или цента.
    const rounded = Number((BigInt(subtotal) * BigInt(percent) + 50n) / 100n);
    const discount = Math.min(rounded, Math.floor(subtotal / 2));
    const { rows } = await client.query(
      `INSERT INTO orders (user_id, currency, promo_code, discount_minor, total_minor, delivery_region, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [userId, currency, promo, discount, subtotal - discount, region, line]
    );
    const order = rows[0];
    for (const item of items) {
      await client.query(
        "UPDATE products SET stock = stock - $2 WHERE id = $1", [item.product_id, item.quantity]
      );
      await client.query(
        "INSERT INTO order_items (order_id, product_id, quantity, price_minor) VALUES ($1, $2, $3, $4)",
        [order.id, item.product_id, item.quantity, item.price_minor]
      );
    }
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return order;
  });
  res.status(201).json(orderResponse(order));
});

app.get("/orders", async (_req, res) => {
  const user = res.locals.user;
  const { rows } = await db.query(
    `SELECT o.*,
            json_agg(i ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE CASE WHEN $2 IN ('admin', 'manager') THEN lower(o.delivery_region) = lower($3)
                ELSE o.user_id = $1 END
     GROUP BY o.id ORDER BY o.id DESC`,
    [user.id, user.role, user.region]
  );
  res.json(rows.map(orderResponse));
});

app.get("/payments", async (_req, res) => {
  const role = res.locals.user.role;
  if (role !== "support" && role !== "admin") fail(403, "Нет доступа к платежам");
  const { rows } = await db.query(
    `SELECT p.*, o.currency, o.cancellation_reason,
            coalesce((SELECT json_agg(json_build_object(
                'refund_id', r.id, 'provider_refund_id', pr.provider_refund_id,
                'amount_minor', pr.amount_minor, 'reason', r.reason) ORDER BY r.id)
              FROM payment_refunds pr JOIN refunds r ON r.id = pr.refund_id
              WHERE pr.payment_id = p.id), '[]') AS refunds
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE lower(o.delivery_region) = lower($1)
     ORDER BY p.order_id DESC, p.id`, [res.locals.user.region]
  );
  for (const payment of rows) {
    payment.amount_minor = Number(payment.amount_minor);
    payment.refunded_minor = 0;
    for (const refund of payment.refunds) payment.refunded_minor += refund.amount_minor;
    payment.status = payment.refunded_minor === 0 ? "paid"
      : payment.refunded_minor === payment.amount_minor ? "refunded" : "partially_refunded";
  }
  res.json(rows);
});

function paypalAmount(minor: number, currency: string) {
  const digits = String(minor).padStart(3, "0");
  return { currency, value: digits.slice(0, -2) + "." + digits.slice(-2) };
}

const minimumPaymentMinor: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };
const currencies = Object.keys(minimumPaymentMinor);

function chargeCard(token: string, amountMinor: number, currency: string) {
  if (token !== "test_ok" || amountMinor <= 0 || !currencies.includes(currency)) fail(402, "Банк отклонил платёж");
  return randomUUID();
}

function capturePayPal(payment: { payerId: string; amount: { currency: string; value: string } }) {
  if (payment.payerId === "test_denied" || !currencies.includes(payment.amount.currency)) {
    fail(402, "PayPal отклонил платёж");
  }
  return { id: randomUUID(), status: "COMPLETED" };
}

function refundCard(paymentId: string, minor: number, currency: string, reason: string) {
  if (minor <= 0 || !currencies.includes(currency) || !reason) fail(502, "Банк отклонил возврат");
  return "card-" + paymentId + "-" + randomUUID();
}

function refundPayPal(request: { invoiceId: string; amount: { currency: string; value: string }; noteToPayer: string }) {
  if (!currencies.includes(request.amount.currency) || !request.noteToPayer) fail(502, "PayPal отклонил возврат");
  return { id: "paypal-" + request.invoiceId + "-" + randomUUID(), status: "COMPLETED" };
}

function notifyBuyer(email: string, orderId: number, refunded: boolean, reason: string) {
  const message = `Заказ №${orderId} отменён. Причина — ${reason}` +
    (refunded ? "\nДеньги возвращены." : "");
  console.log(JSON.stringify({ email, message }));
}

app.post("/orders/:id/pay", async (req, res) => {
  const id = positiveInt(Number(req.params.id));
  const { method = "card", card_token, payer_id, amount_minor } = req.body ?? {};
  if (method !== "card" && method !== "paypal") fail(400, "Неизвестный способ оплаты");
  if (amount_minor !== undefined && (!Number.isSafeInteger(amount_minor) || amount_minor <= 0)) {
    fail(400, "Сумма платежа должна быть положительным целым числом");
  }
  const order = await transaction(async client => {
    const { rows } = await client.query(
      `SELECT status, currency, total_minor, paid_minor, refunded_minor FROM orders
       WHERE id = $1 AND user_id = $2
         AND ($3 NOT IN ('admin', 'manager') OR lower(delivery_region) = lower($4))
       FOR UPDATE`,
      [id, res.locals.user.id, res.locals.user.role, res.locals.user.region]
    );
    if (!rows.length) fail(404, "Заказ не найден");
    if (rows[0].status !== "pending") fail(409, "Оплата невозможна");
    const total = Number(rows[0].total_minor);
    const currency = rows[0].currency;
    const minimum = minimumPaymentMinor[currency];
    if (total < minimum) {
      fail(409, `Минимальная сумма оплаты — ${minimum / 100} ${currency}`);
    }
    const remaining = total - Number(rows[0].paid_minor) - Number(rows[0].refunded_minor);
    const amount = amount_minor === undefined ? remaining : amount_minor;
    if (amount > remaining) fail(409, "Сумма платежа превышает остаток к оплате");

    let paymentId: string;
    if (method === "card") {
      if (card_token !== "test_ok" && card_token !== "test_declined") fail(400, "Укажите тестовый токен карты");
      paymentId = chargeCard(card_token, amount, currency);
    } else {
      if (payer_id !== "test_payer" && payer_id !== "test_denied") fail(400, "Укажите тестовый ID плательщика PayPal");
      const payment = capturePayPal({ payerId: payer_id, amount: paypalAmount(amount, currency) });
      paymentId = payment.id;
    }
    await client.query(
      "INSERT INTO payments (id, order_id, payment_method, amount_minor) VALUES ($1, $2, $3, $4)",
      [paymentId, id, method, amount]
    );
    const result = await client.query(
      `UPDATE orders SET paid_minor = paid_minor + $2,
         status = CASE WHEN paid_minor + $2 + refunded_minor = total_minor THEN 'paid' ELSE 'pending' END
       WHERE id = $1 RETURNING *`, [id, amount]
    );
    return { ...result.rows[0], payment_id: paymentId };
  });
  res.json(orderResponse(order));
});

app.post("/orders/:id/start-assembly", async (req, res) => {
  const role = res.locals.user.role;
  if (role !== "manager" && role !== "admin") fail(403, "Требуются права менеджера или администратора");
  const id = positiveInt(Number(req.params.id));
  const { rows } = await db.query(
    `UPDATE orders SET assembly_started = true
     WHERE id = $1 AND status IN ('pending', 'paid') AND NOT assembly_started
       AND lower(delivery_region) = lower($2) RETURNING *`, [id, res.locals.user.region]
  );
  if (!rows.length) fail(409, "Нельзя начать сборку этого заказа");
  res.json(orderResponse(rows[0]));
});

app.post("/orders/:id/deliver", async (req, res) => {
  if (res.locals.user.role !== "admin") fail(403, "Требуются права администратора");
  const id = positiveInt(Number(req.params.id));
  const { rows } = await db.query(
    `UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid'
       AND lower(delivery_region) = lower($2) RETURNING *`, [id, res.locals.user.region]
  );
  if (!rows.length) fail(409, "Для доставки нужен оплаченный заказ");
  res.json(orderResponse(rows[0]));
});

// Заказ уже заблокирован. Без списка товаров отменяется весь остаток заказа.
async function returnItems(client: PoolClient, order: {
  id: number; currency: string; paid_minor: string; refunded_minor: string;
  total_minor: string; discount_minor: string;
}, reason: string, requested?: Map<number, number>) {
  const { rows } = await client.query(
    "SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id", [order.id]
  );
  const items = [];
  let returnedGross = 0;
  for (const row of rows) {
    const available = row.quantity - row.returned_quantity;
    const quantity = requested ? (requested.get(row.product_id) ?? 0) : available;
    if (quantity > available) fail(409, "Превышено доступное количество товара " + row.product_id);
    returnedGross += (row.returned_quantity + quantity) * row.price_minor;
    if (quantity > 0) items.push({ product_id: row.product_id, quantity });
  }
  if (requested && items.length !== requested.size) fail(400, "Товар не входит в заказ");

  const paid = Number(order.paid_minor);
  let amount = paid;
  if (requested) {
    // Округляем долю скидки для всех возвратов вместе, чтобы не терять копейки.
    const discount = BigInt(order.discount_minor);
    const gross = BigInt(order.total_minor) + discount;
    const returnedDiscount = (BigInt(returnedGross) * discount + gross / 2n) / gross;
    amount = returnedGross - Number(returnedDiscount) - Number(order.refunded_minor);
    if (amount > paid) fail(409, "Сумма возврата превышает оплаченную сумму");
  }

  const { rows: payments } = await client.query(
    `SELECT p.id, p.payment_method, p.amount_minor - coalesce(sum(pr.amount_minor), 0) AS available
     FROM payments p LEFT JOIN payment_refunds pr ON pr.payment_id = p.id
     WHERE p.order_id = $1 GROUP BY p.id ORDER BY p.created_at, p.id`, [order.id]
  );
  const { rows: refunds } = await client.query(
    "INSERT INTO refunds (order_id, reason, amount_minor, items) VALUES ($1, $2, $3, $4) RETURNING id",
    [order.id, reason, amount, JSON.stringify(items)]
  );
  const refundId = refunds[0].id;
  let remaining = amount;
  for (const payment of payments) {
    if (!remaining) break;
    const part = Math.min(remaining, Number(payment.available));
    if (part <= 0) continue;
    if (!payment.payment_method) fail(409, "Неизвестен способ оплаты заказа");
    const providerId = payment.payment_method === "card"
      ? refundCard(payment.id, part, order.currency, reason)
      : refundPayPal({
          invoiceId: payment.id, amount: paypalAmount(part, order.currency), noteToPayer: reason
        }).id;
    await client.query(
      `INSERT INTO payment_refunds (refund_id, payment_id, provider_refund_id, amount_minor)
       VALUES ($1, $2, $3, $4)`, [refundId, payment.id, providerId, part]
    );
    remaining -= part;
  }
  if (remaining) fail(409, "Недостаточно платежей для возврата");

  for (const item of items) {
    await client.query(
      "UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2",
      [order.id, item.product_id, item.quantity]
    );
    await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [item.product_id, item.quantity]);
  }
  await client.query(
    "UPDATE orders SET paid_minor = paid_minor - $2, refunded_minor = refunded_minor + $2 WHERE id = $1",
    [order.id, amount]
  );
  return { id: refundId, order_id: order.id, amount_minor: amount, currency: order.currency, reason, items };
}

app.post("/orders/:id/refunds", async (req, res) => {
  const user = res.locals.user;
  if (user.role !== "manager" && user.role !== "admin") fail(403, "Требуются права менеджера или администратора");
  const id = positiveInt(Number(req.params.id));
  const reason = requiredText(req.body?.reason ?? "Возврат товара", "Укажите причину возврата");
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length) fail(400, "Укажите возвращаемые товары");
  const requested = new Map<number, number>();
  for (const item of items) {
    const productId = positiveInt(item?.product_id);
    if (requested.has(productId)) fail(400, "Товар указан дважды");
    requested.set(productId, positiveInt(item?.quantity));
  }
  const refund = await transaction(async client => {
    const { rows } = await client.query(
      "SELECT * FROM orders WHERE id = $1 AND lower(delivery_region) = lower($2) FOR UPDATE",
      [id, user.region]
    );
    const order = rows[0];
    if (!order) fail(404, "Заказ не найден");
    if (order.status === "cancelled") fail(409, "Заказ отменён");
    if (Number(order.paid_minor) === 0 && Number(order.refunded_minor) === 0) fail(409, "Заказ не оплачен");
    return returnItems(client, order, reason, requested);
  });
  res.status(201).json(refund);
});

app.post("/orders/:id/cancel", async (req, res) => {
  const user = res.locals.user;
  const id = positiveInt(Number(req.params.id));
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.includes("\0")) fail(400, "Укажите причину отмены");
  const { order, email, refunded } = await transaction(async client => {
    const { rows } = await client.query(
      `SELECT o.*, u.email
       FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 AND CASE WHEN $3 IN ('admin', 'manager') THEN lower(o.delivery_region) = lower($4)
                                ELSE o.user_id = $2 END
       FOR UPDATE OF o`,
      [id, user.id, user.role, user.region]
    );
    const current = rows[0];
    if (!current) fail(404, "Заказ не найден");
    if (current.status === "delivered") fail(409, "Доставленный заказ нельзя отменить");
    if (current.status === "cancelled") fail(409, "Заказ уже отменён");
    if (current.assembly_started) fail(409, "После начала сборки заказ нельзя отменить");

    const refunded = Number(current.paid_minor) > 0;
    if (refunded && user.role === "support") fail(403, "Поддержка не может оформлять возвраты");
    await returnItems(client, current, reason);

    const result = await client.query(
      `UPDATE orders SET status = 'cancelled', cancellation_reason = $2
       WHERE id = $1 RETURNING *`, [id, reason]
    );
    return { order: result.rows[0], email: current.email, refunded };
  });
  notifyBuyer(email, order.id, refunded, reason);
  res.json(orderResponse(order));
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
