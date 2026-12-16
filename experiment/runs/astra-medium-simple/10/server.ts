import express, { ErrorRequestHandler, RequestHandler } from "express";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Pool, PoolClient } from "pg";

const app = express();
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const deriveKey = promisify(scrypt);
app.use(express.json({ limit: "16kb" }));

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function requiredText(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) fail(400, message);
  return value.trim();
}

function integer(value: unknown, min: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > 2147483647) {
    fail(400, "Недопустимое целое число");
  }
  return value;
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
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

app.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  const region = requiredText(req.body?.region, "Укажите регион пользователя");
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    fail(400, "Введите email");
  }
  if (typeof password !== "string" || password.length < 8 || password.length > 256) {
    fail(400, "Пароль должен содержать от 8 до 256 символов");
  }
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64) as Buffer;
  const result = await db.query(
    `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email.trim().toLowerCase(), salt + ":" + key.toString("hex"), region]
  );
  if (!result.rowCount) fail(409, "Email уже зарегистрирован");
  res.status(201).json(result.rows[0]);
});

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

app.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string" || password.length > 256) {
    fail(400, "Введите email и пароль");
  }
  const result = await db.query("SELECT * FROM users WHERE email = $1", [email.trim().toLowerCase()]);
  const user = result.rows[0];
  if (!user) fail(401, "Неверный email или пароль");
  const [salt, hash] = user.password_hash.split(":");
  const key = await deriveKey(password, salt, 64) as Buffer;
  if (!timingSafeEqual(key, Buffer.from(hash, "hex"))) fail(401, "Неверный email или пароль");
  const token = randomBytes(32).toString("hex");
  await db.query(
    "INSERT INTO sessions VALUES ($1, $2, now() + interval '7 days')",
    [tokenHash(token), user.id]
  );
  res.json({ token, role: user.role });
});

app.get("/products", async (_req, res) => {
  res.json((await db.query("SELECT * FROM products ORDER BY id")).rows);
});

const authenticate: RequestHandler = async (req, res, next) => {
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(req.get("authorization") ?? "")?.[1];
  if (!token) fail(401, "Требуется токен");
  const result = await db.query(
    `SELECT u.id, u.role, u.region FROM users u JOIN sessions s ON s.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > now()`, [tokenHash(token)]
  );
  if (!result.rowCount) fail(401, "Недействительный токен");
  res.locals.user = result.rows[0];
  next();
};
app.use(authenticate);

app.get("/cart", async (_req, res) => {
  const result = await db.query(
    `SELECT p.id AS product_id, p.name, p.price_kopecks, p.currency, p.stock, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`, [res.locals.user.id]
  );
  res.json(result.rows);
});

app.put("/cart/:productId", async (req, res) => {
  const productId = integer(Number(req.params.productId), 1);
  const quantity = integer(req.body?.quantity, 0);
  const userId = res.locals.user.id;
  await transaction(async client => {
    // Изменение корзины и оформление заказа блокируют одну строку покупателя.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const product = await client.query("SELECT stock FROM products WHERE id = $1", [productId]);
    if (!product.rowCount) fail(404, "Товар не найден");
    if (quantity > product.rows[0].stock) fail(409, "Недостаточно товара");
    if (quantity === 0) {
      await client.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
    } else {
      await client.query(
        `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [userId, productId, quantity]
      );
    }
  });
  res.sendStatus(204);
});

app.post("/orders", async (req, res) => {
  const userId = res.locals.user.id;
  const promoCode = req.body?.promo_code ?? null;
  const address = req.body?.delivery_address;
  const deliveryRegion = requiredText(address?.region, "Укажите регион в адресе доставки");
  const deliveryAddress = requiredText(address?.line, "Укажите адрес доставки");
  const user = res.locals.user;
  if ((user.role === "admin" || user.role === "manager") && user.region !== deliveryRegion) {
    fail(403, "Регион доставки должен совпадать с регионом сотрудника");
  }
  if (promoCode !== null && promoCode !== "SALE20") fail(400, "Неизвестный промокод");
  const order = await transaction(async client => {
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const cart = await client.query(
      `SELECT c.product_id, c.quantity, p.name, p.price_kopecks, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`, [userId]
    );
    if (!cart.rowCount) fail(409, "Корзина пуста");
    const currency = cart.rows[0].currency;
    if (cart.rows.some(item => item.currency !== currency)) fail(409, "Все товары заказа должны быть в одной валюте");
    let subtotal = 0n;
    for (const item of cart.rows) {
      subtotal += BigInt(item.price_kopecks) * BigInt(item.quantity);
    }
    const volumePercent = currency === "RUB" && subtotal > 500_000n ? 10 : 0;
    const promoPercent = promoCode === "SALE20" ? 20 : 0;
    const percent = Math.min(50, Math.max(volumePercent, promoPercent));
    const discount = subtotal * BigInt(percent) / 100n;
    const result = await client.query(
      `INSERT INTO orders (user_id, currency, promo_code, subtotal_kopecks, discount_kopecks, delivery_region, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [userId, currency, promoCode, subtotal.toString(), discount.toString(), deliveryRegion, deliveryAddress]
    );
    for (const item of cart.rows) {
      if (item.stock < item.quantity) fail(409, "Недостаточно товара с ID " + item.product_id);
      await client.query("UPDATE products SET stock = stock - $2 WHERE id = $1", [item.product_id, item.quantity]);
      await client.query(
        `INSERT INTO order_items (order_id, product_id, name, price_kopecks, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [result.rows[0].id, item.product_id, item.name, item.price_kopecks, item.quantity]
      );
    }
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return result.rows[0];
  });
  res.status(201).json(order);
});

app.get("/orders", async (_req, res) => {
  const user = res.locals.user;
  const result = await db.query(
    `SELECT o.*,
       (SELECT coalesce(sum(available_kopecks), 0) FROM payment_balances WHERE order_id = o.id) AS paid_kopecks,
       json_agg(json_build_object('product_id', i.product_id, 'name', i.name,
         'price_kopecks', i.price_kopecks, 'quantity', i.quantity, 'returned_quantity', i.returned_quantity)
         ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE CASE WHEN $2 IN ('admin', 'manager') THEN o.delivery_region = $3 ELSE o.user_id = $1 END
     GROUP BY o.id ORDER BY o.id DESC`, [user.id, user.role, user.region]
  );
  res.json(result.rows);
});

app.get("/payments", async (_req, res) => {
  const { role } = res.locals.user;
  if (role !== "support" && role !== "admin") fail(403, "Требуются права поддержки или администратора");
  const result = await db.query(
    `SELECT p.id AS payment_id, p.order_id, p.payment_method, o.currency, p.amount_kopecks,
       p.refunded_kopecks, CASE WHEN p.available_kopecks = 0 THEN 'refunded'
         WHEN p.refunded_kopecks > 0 THEN 'partially_refunded' ELSE 'paid' END AS status
     FROM payment_balances p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1 ORDER BY p.id DESC`,
    [res.locals.user.region]
  );
  res.json(result.rows);
});

function decimalAmount(minorUnits: string): string {
  const digits = minorUnits.padStart(3, "0");
  return digits.slice(0, -2) + "." + digits.slice(-2);
}

function chargeCard(token: unknown, amountMinor: string, currency: string): boolean {
  if (token !== "test_success" && token !== "test_decline") fail(400, "Неизвестный тестовый токен карты");
  console.info("Тестовый запрос на оплату картой", { amountMinor, currency });
  return token === "test_success";
}

function capturePayPalOrder(request: { approvalId: unknown, amount: { value: string, currency_code: string } }): { status: "COMPLETED" | "DENIED" } {
  console.info("Тестовый запрос на оплату PayPal", request.amount);
  switch (request.approvalId) {
    case "paypal_approved": return { status: "COMPLETED" };
    case "paypal_denied": return { status: "DENIED" };
    default: fail(400, "Неизвестное тестовое подтверждение PayPal");
  }
}

app.post("/orders/:id/pay", async (req, res) => {
  const id = integer(Number(req.params.id), 1);
  const { method = "card", card_token, approval_id, amount_kopecks } = req.body ?? {};
  if (method !== "card" && method !== "paypal") fail(400, "Неизвестный способ оплаты");
  const order = await transaction(async client => {
    const result = await client.query(
      `SELECT * FROM orders WHERE id = $1 AND user_id = $2
       AND ($3 NOT IN ('admin', 'manager') OR delivery_region = $4) FOR UPDATE`,
      [id, res.locals.user.id, res.locals.user.role, res.locals.user.region]
    );
    if (!result.rowCount) fail(404, "Заказ не найден");
    if (result.rows[0].status !== "unpaid") fail(409, "Оплатить можно только неоплаченный заказ");
    const total = BigInt(result.rows[0].total_kopecks);
    const currency = result.rows[0].currency;
    const minimumMinor = currency === "RUB" ? 10_000n : 200n;
    if (total < minimumMinor) {
      fail(409, `Минимальная сумма для оплаты — ${decimalAmount(minimumMinor.toString())} ${currency}`);
    }
    const previous = await client.query(
      "SELECT coalesce(sum(amount_kopecks), 0) AS paid, coalesce(sum(refunded_kopecks), 0) AS refunded FROM payment_balances WHERE order_id = $1", [id]
    );
    const paidBefore = BigInt(previous.rows[0].paid);
    const remaining = total - paidBefore;
    let installment = remaining;
    if (amount_kopecks !== undefined) {
      const valid = typeof amount_kopecks === "string"
        ? /^[1-9][0-9]{0,37}$/.test(amount_kopecks)
        : Number.isSafeInteger(amount_kopecks) && amount_kopecks > 0;
      if (!valid) fail(400, "Введите положительную целую сумму платежа в копейках или центах");
      installment = BigInt(amount_kopecks);
    }
    if (installment > remaining || installment <= 0n) fail(409, "Сумма превышает остаток к оплате");
    const amount = installment.toString();
    const paid = method === "card"
      ? chargeCard(card_token, amount, currency)
      : capturePayPalOrder({ approvalId: approval_id, amount: { value: decimalAmount(amount), currency_code: currency } }).status === "COMPLETED";
    if (!paid) fail(402, "Платёж отклонён");
    const payment = await client.query(
      "INSERT INTO payments (order_id, payment_method, amount_kopecks) VALUES ($1, $2, $3) RETURNING id", [id, method, amount]
    );
    const status = installment === remaining ? "paid" : "unpaid";
    const orderMethod = paidBefore === 0n || result.rows[0].payment_method === method ? method : null;
    const updated = await client.query(
      "UPDATE orders SET status = $2, payment_method = $3 WHERE id = $1 RETURNING *", [id, status, orderMethod]
    );
    return { ...updated.rows[0], payment_id: payment.rows[0].id, paid_kopecks: (paidBefore + installment - BigInt(previous.rows[0].refunded)).toString(),
      remaining_kopecks: (remaining - installment).toString() };
  });
  res.json(order);
});

app.post("/orders/:id/start-assembly", async (req, res) => {
  if (res.locals.user.role !== "admin") fail(403, "Требуются права администратора");
  const id = integer(Number(req.params.id), 1);
  const result = await db.query(
    `UPDATE orders SET assembly_started = true WHERE id = $1 AND delivery_region = $2
     AND status IN ('unpaid', 'paid') RETURNING *`, [id, res.locals.user.region]
  );
  if (!result.rowCount) {
    const existing = await db.query("SELECT id FROM orders WHERE id = $1 AND delivery_region = $2", [id, res.locals.user.region]);
    if (!existing.rowCount) fail(404, "Заказ не найден");
    fail(409, "Нельзя начать сборку завершённого заказа");
  }
  res.json(result.rows[0]);
});

app.post("/orders/:id/deliver", async (req, res) => {
  if (res.locals.user.role !== "admin") fail(403, "Требуются права администратора");
  const id = integer(Number(req.params.id), 1);
  const result = await db.query(
    `UPDATE orders SET status = 'delivered', assembly_started = true
     WHERE id = $1 AND delivery_region = $2 AND status = 'paid' RETURNING *`, [id, res.locals.user.region]
  );
  if (!result.rowCount) {
    const existing = await db.query("SELECT id FROM orders WHERE id = $1 AND delivery_region = $2", [id, res.locals.user.region]);
    if (!existing.rowCount) fail(404, "Заказ не найден");
    fail(409, "Отметить доставку можно только у оплаченного заказа");
  }
  res.json(result.rows[0]);
});

function refundCard(paymentId: string, amountMinor: string, currency: string, reason: string): string {
  console.info("Тестовый возврат на карту", { paymentId, amountMinor, currency, reason });
  return `card-refund-${randomUUID()}`;
}

function refundPayPal(request: { paymentId: string, amount: { value: string, currency_code: string }, reason: string }) {
  console.info("Тестовый возврат PayPal", request);
  return { refundId: `paypal-refund-${randomUUID()}` };
}

// Вызывается внутри транзакции после блокировки заказа.
async function refundPayments(client: PoolClient, orderId: number, currency: string, reason: string, requested?: bigint, itemReturnId?: string) {
  const payments = await client.query(
    "SELECT * FROM payment_balances WHERE order_id = $1 AND available_kopecks > 0 ORDER BY id", [orderId]
  );
  const available = payments.rows.reduce((sum: bigint, p) => sum + BigInt(p.available_kopecks), 0n);
  let remaining = requested ?? available;
  if (remaining > available) fail(409, "Сумма возврата превышает доступную сумму оплаты");
  const refunds = [];
  for (const payment of payments.rows) {
    if (remaining === 0n) break;
    if (!payment.payment_method) fail(409, "Для возврата требуется уточнить способ исходной оплаты");
    const balance = BigInt(payment.available_kopecks);
    const part = balance < remaining ? balance : remaining;
    const amount = part.toString();
    const reference = payment.payment_method === "card"
      ? refundCard(payment.id, amount, currency, reason)
      : refundPayPal({ paymentId: payment.id, amount: { value: decimalAmount(amount), currency_code: currency }, reason }).refundId;
    const result = await client.query(
      `INSERT INTO refunds (payment_id, provider, provider_ref, amount_kopecks, currency, reason, item_return_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`, [payment.id, payment.payment_method, reference, amount, currency, reason, itemReturnId]
    );
    refunds.push(result.rows[0]);
    remaining -= part;
  }
  return refunds;
}

app.post("/orders/:id/refunds", async (req, res) => {
  const user = res.locals.user;
  if (user.role !== "manager" && user.role !== "admin") fail(403, "Требуются права менеджера или администратора");
  const id = integer(Number(req.params.id), 1);
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length) fail(400, "Укажите возвращаемые позиции");
  const quantities = new Map<number, number>();
  for (const item of items) {
    const productId = integer(item?.product_id, 1);
    if (quantities.has(productId)) fail(400, "Товар указан дважды");
    quantities.set(productId, integer(item?.quantity, 1));
  }
  const reason = requiredText(req.body?.reason ?? "Возврат позиций заказа", "Укажите причину возврата");
  const result = await transaction(async client => {
    const orders = await client.query("SELECT * FROM orders WHERE id = $1 AND delivery_region = $2 FOR UPDATE", [id, user.region]);
    const order = orders.rows[0];
    if (!order) fail(404, "Заказ не найден");
    if (order.status === "cancelled") fail(409, "Заказ уже отменён");
    const lines = await client.query("SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id", [id]);
    let oldGross = 0n;
    let addedGross = 0n;
    let matched = 0;
    for (const line of lines.rows) {
      const price = BigInt(line.price_kopecks);
      oldGross += price * BigInt(line.returned_quantity);
      const quantity = quantities.get(line.product_id);
      if (quantity === undefined) continue;
      if (quantity > line.quantity - line.returned_quantity) fail(409, "Превышено доступное количество товара " + line.product_id);
      addedGross += price * BigInt(quantity);
      matched++;
      await client.query("UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2",
        [id, line.product_id, quantity]);
      await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [line.product_id, quantity]);
    }
    if (matched !== quantities.size) fail(400, "В заказе нет указанного товара");
    const subtotal = BigInt(order.subtotal_kopecks);
    const total = BigInt(order.total_kopecks);
    // Разность накопленных сумм сохраняет копейки при последовательных возвратах.
    const amount = subtotal === 0n ? 0n : (oldGross + addedGross) * total / subtotal - oldGross * total / subtotal;
    const returnedItems = Array.from(quantities, ([product_id, quantity]) => ({ product_id, quantity }));
    const record = await client.query(
      "INSERT INTO item_returns (order_id, items, amount_kopecks, reason) VALUES ($1, $2, $3, $4) RETURNING *",
      [id, JSON.stringify(returnedItems), amount.toString(), reason]
    );
    const refunds = await refundPayments(client, id, order.currency, reason, amount, record.rows[0].id);
    return { ...record.rows[0], currency: order.currency, refunds };
  });
  res.status(201).json(result);
});

app.post("/orders/:id/cancel", async (req, res) => {
  const user = res.locals.user;
  const id = integer(Number(req.params.id), 1);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.includes("\0")) fail(400, "Укажите текстовую причину отмены");
  const order = await transaction(async client => {
    const result = await client.query(
      `SELECT user_id, status, currency, assembly_started FROM orders
       WHERE id = $1 AND (CASE WHEN $3 IN ('admin', 'manager') THEN delivery_region = $4 ELSE user_id = $2 END)
       FOR UPDATE`, [id, user.id, user.role, user.region]
    );
    if (!result.rowCount) fail(404, "Заказ не найден");
    const { user_id, status, currency } = result.rows[0];
    if (status === "delivered") fail(409, "Доставленный заказ нельзя отменить");
    if (status === "cancelled") fail(409, "Заказ уже отменён");
    if (result.rows[0].assembly_started) fail(409, "Сборка уже началась, отменить заказ нельзя");
    let message = `Заказ №${id} отменён. Причина: ${reason}`;
    if (user.role === "support") {
      const payments = await client.query("SELECT 1 FROM payments WHERE order_id = $1 LIMIT 1", [id]);
      if (payments.rowCount) fail(403, "Поддержке запрещено оформлять возврат");
    }
    for (const refund of await refundPayments(client, id, currency, reason)) {
      message += ` Возврат через ${refund.provider}: ${decimalAmount(refund.amount_kopecks)} ${currency}.`;
    }
    const items = await client.query(
      "SELECT product_id, quantity - returned_quantity AS quantity FROM order_items WHERE order_id = $1 AND quantity > returned_quantity ORDER BY product_id", [id]
    );
    for (const item of items.rows) {
      await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [item.product_id, item.quantity]);
    }
    await client.query(
      "UPDATE order_items SET returned_quantity = quantity WHERE order_id = $1", [id]
    );
    await client.query(
      `INSERT INTO cancellation_notifications (order_id, recipient, message)
       SELECT $1, email, $2 FROM users WHERE id = $3`, [id, message, user_id]
    );
    return (await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1 RETURNING *", [id])).rows[0];
  });
  res.json(order);
});

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  const status = error.status ?? 500;
  if (status === 500) console.error(error);
  res.status(status).json({ error: status === 500 ? "Внутренняя ошибка сервера" : error.message });
};
app.use(handleError);
app.listen(Number(process.env.PORT ?? 3000));
