import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import pg, { type PoolClient } from "pg";

const app = express();
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const deriveKey = promisify(scrypt);

type Currency = "RUB" | "USD" | "EUR";
type Money = { amountKopecks: string; currency: Currency };
type Role = "customer" | "manager" | "admin" | "support";
type AuthenticatedUser = { id: number; role: Role; region: string | null };

const minimumPayment: Record<Currency, bigint> = { RUB: 10_000n, USD: 200n, EUR: 200n };

app.use(express.json({ limit: "16kb" }));

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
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

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function parseId(value: unknown): number {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!isNonnegativeInteger(id) || id === 0) {
    throw new HttpError(400, "Invalid ID");
  }
  return id;
}

function credentials(body: { email?: unknown; password?: unknown } | undefined) {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@\x00]+@[^\s@\x00]+\.[^\s@\x00]+$/.test(email)
      || typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new HttpError(400, "Provide a valid email and a password of 8 to 128 characters");
  }
  return { email, password };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function requiredText(value: unknown, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.includes("\0")) throw new HttpError(400, `Provide a valid ${field}`);
  return text;
}

app.post("/register", async (req, res) => {
  const { email, password } = credentials(req.body);
  const requestedRegion = req.body?.region ?? null;
  const region = requestedRegion === null ? null : requiredText(requestedRegion, "region");
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64) as Buffer;
  const result = await db.query(
    `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email, `${salt}:${key.toString("hex")}`, region],
  );
  if (!result.rows.length) throw new HttpError(409, "Email is already registered");
  res.status(201).json(result.rows[0]);
});

app.post("/login", async (req, res) => {
  const { email, password } = credentials(req.body);
  const { rows: [user] } = await db.query(
    "SELECT id, email, role, region, password_hash FROM users WHERE email = $1", [email],
  );
  const [salt, hash] = user?.password_hash.split(":") ?? ["0".repeat(32), "0".repeat(128)];
  const key = await deriveKey(password, salt, 64) as Buffer;
  const matches = timingSafeEqual(key, Buffer.from(hash, "hex"));
  if (!user || !matches) throw new HttpError(401, "Invalid email or password");

  const token = randomBytes(32).toString("hex");
  const { rows: [session] } = await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + interval '7 days') RETURNING expires_at AS "expiresAt"`,
    [tokenHash(token), user.id],
  );
  res.json({ token, expiresAt: session.expiresAt, user: { id: user.id, email, role: user.role, region: user.region } });
});

app.get("/products", async (_req, res) => {
  const { rows } = await db.query(
    `SELECT id, name, price_kopecks AS "priceKopecks", currency, stock::text AS stock
     FROM products ORDER BY id`,
  );
  res.json(rows);
});

const authenticate: RequestHandler = async (req, res, next) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.get("Authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Bearer token required");
  const { rows: [user] } = await db.query<AuthenticatedUser>(
    `SELECT u.id, u.role, u.region FROM users u JOIN sessions s ON s.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash(token)],
  );
  if (!user) throw new HttpError(401, "Invalid or expired token");
  res.locals.user = user;
  next();
};

function allowRoles(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!roles.includes(res.locals.user.role)) throw new HttpError(403, "Access denied");
    next();
  };
}

const customerOnly = allowRoles("customer");
const adminOnly = allowRoles("admin");

function productFields(body: { name?: unknown; priceKopecks?: unknown; stock?: unknown; currency?: unknown } | undefined) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const price = body?.priceKopecks;
  const stock = body?.stock;
  const currency = body?.currency;
  if (!name || name.length > 200 || name.includes("\0")
      || !isNonnegativeInteger(price) || !isNonnegativeInteger(stock)) {
    throw new HttpError(400, "Provide a name and non-negative integers for priceKopecks and stock");
  }
  if (currency !== undefined && currency !== "RUB" && currency !== "USD" && currency !== "EUR") {
    throw new HttpError(400, "Currency must be RUB, USD or EUR");
  }
  return [name, price, stock, currency] as const;
}

app.post("/products", authenticate, adminOnly, async (req, res) => {
  const [name, price, stock, currency = "RUB"] = productFields(req.body);
  const { rows: [created] } = await db.query(
    `INSERT INTO products (name, price_kopecks, stock, currency) VALUES ($1, $2, $3, $4)
     RETURNING id, name, price_kopecks AS "priceKopecks", currency, stock::text AS stock`,
    [name, price, stock, currency],
  );
  res.status(201).json(created);
});

app.put("/products/:id", authenticate, adminOnly, async (req, res) => {
  const id = parseId(req.params.id);
  const [name, price, stock, currency] = productFields(req.body);
  const { rows: [updated] } = await db.query(
    `UPDATE products SET name = $1, price_kopecks = $2, stock = $3,
                         currency = COALESCE($4, currency) WHERE id = $5
     RETURNING id, name, price_kopecks AS "priceKopecks", currency, stock::text AS stock`,
    [name, price, stock, currency ?? null, id],
  );
  if (!updated) throw new HttpError(404, "Product not found");
  res.json(updated);
});

app.get("/cart", authenticate, customerOnly, async (_req, res) => {
  const { rows } = await db.query(
    `SELECT p.id AS "productId", p.name, p.price_kopecks AS "priceKopecks", p.currency,
            p.stock::text AS stock, c.quantity
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY p.id`,
    [res.locals.user.id],
  );
  res.json(rows);
});

app.put("/cart/:productId", authenticate, customerOnly, async (req, res) => {
  const productId = parseId(req.params.productId);
  const userId = res.locals.user.id;
  const quantity = req.body?.quantity;
  if (!isNonnegativeInteger(quantity)) throw new HttpError(400, "Invalid quantity");

  await transaction(async (client) => {
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (quantity === 0) {
      await client.query("DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
      return;
    }
    const result = await client.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       SELECT $1, id, $3 FROM products WHERE id = $2
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
    if (!result.rowCount) throw new HttpError(404, "Product not found");
  });
  res.sendStatus(204);
});

app.post("/orders", authenticate, customerOnly, async (req, res) => {
  const userId = res.locals.user.id;
  const promoCode = req.body?.promoCode ?? null;
  if (promoCode !== null && promoCode !== "SALE20") throw new HttpError(400, "Invalid promo code");
  const deliveryAddress = {
    region: requiredText(req.body?.deliveryAddress?.region, "deliveryAddress.region"),
    address: requiredText(req.body?.deliveryAddress?.address, "deliveryAddress.address"),
  };

  const order = await transaction(async (client) => {
    // Cart edits and checkout both lock the customer row first.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const { rows: items } = await client.query<{
      product_id: number;
      available: boolean;
      currency: Currency;
      price_kopecks: number;
      quantity: number;
    }>(
      `SELECT p.id AS product_id, p.stock >= c.quantity AS available, p.currency,
              p.price_kopecks, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [userId],
    );
    if (!items.length) throw new HttpError(409, "Cart is empty");
    const { currency } = items[0];
    if (items.some((item) => item.currency !== currency)) {
      throw new HttpError(409, "All items in an order must have the same currency");
    }
    const unavailable = items.find((item) => !item.available);
    if (unavailable) throw new HttpError(409, `Insufficient stock for product ${unavailable.product_id}`);

    const subtotal = items.reduce((sum, item) => sum + BigInt(item.price_kopecks) * BigInt(item.quantity), 0n);
    const orderDiscount = currency === "RUB" && subtotal > 500_000n ? 10 : 0;
    const promoDiscount = promoCode === "SALE20" ? 20 : 0;
    const discountPercent = Math.min(50, Math.max(orderDiscount, promoDiscount));
    const discount = subtotal * BigInt(discountPercent) / 100n;

    const { rows: [created] } = await client.query(
      `INSERT INTO orders (user_id, currency, promo_code, discount_kopecks, delivery_region, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, status, currency, assembly_started AS "assemblyStarted", created_at AS "createdAt"`,
      [userId, currency, promoCode, discount.toString(), deliveryAddress.region, deliveryAddress.address],
    );
    await client.query(
      `INSERT INTO order_items (order_id, product_id, name, price_kopecks, quantity)
       SELECT $1, p.id, p.name, p.price_kopecks, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.user_id = $2`,
      [created.id, userId],
    );
    await client.query(
      `UPDATE products p SET stock = p.stock - c.quantity
       FROM cart_items c WHERE c.user_id = $1 AND c.product_id = p.id`,
      [userId],
    );
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return {
      ...created,
      deliveryAddress,
      promoCode,
      subtotalKopecks: subtotal.toString(),
      discountKopecks: discount.toString(),
      totalKopecks: (subtotal - discount).toString(),
    };
  });
  res.status(201).json(order);
});

function orderScope(user: AuthenticatedUser): [number | null, string | null] {
  if (user.role === "customer") return [user.id, null];
  if (user.role === "manager" || user.role === "admin") return [null, user.region];
  return [null, null];
}

app.get("/orders", authenticate, allowRoles("customer", "manager", "admin"), async (_req, res) => {
  const { rows } = await db.query(
    `SELECT o.id, o.user_id AS "userId", o.status, o.created_at AS "createdAt", o.currency,
            o.assembly_started AS "assemblyStarted",
            CASE WHEN o.delivery_region IS NOT NULL THEN
              json_build_object('region', o.delivery_region, 'address', o.delivery_address)
            END AS "deliveryAddress",
            o.promo_code AS "promoCode", o.discount_kopecks::text AS "discountKopecks",
            lines.subtotal::text AS "subtotalKopecks",
            (lines.subtotal - o.discount_kopecks)::text AS "totalKopecks", lines.items,
            ledger.paid::text AS "paidKopecks", ledger.payments,
            CASE WHEN ledger.payment_count = 1 THEN ledger.payments->0->>'method' END AS "paymentMethod",
            CASE WHEN ledger.payment_count = 1 THEN ledger.payments->0->'refund' END AS refund
     FROM orders o
     CROSS JOIN LATERAL (
       SELECT sum(i.price_kopecks::bigint * i.quantity) AS subtotal,
              json_agg(json_build_object(
                'productId', i.product_id, 'name', i.name,
                'priceKopecks', i.price_kopecks, 'quantity', i.quantity, 'returnedQuantity', i.returned_quantity
              ) ORDER BY i.product_id) AS items
       FROM order_items i WHERE i.order_id = o.id
     ) lines
     CROSS JOIN LATERAL (
       SELECT count(*) AS payment_count, COALESCE(sum(p.amount_kopecks), 0) AS paid,
              COALESCE(json_agg(json_build_object(
                'paymentId', p.id, 'method', p.method, 'reference', p.provider_reference,
                'amountKopecks', p.amount_kopecks::text, 'currency', o.currency,
                'refunds', history.refunds,
                'refund', CASE WHEN json_array_length(history.refunds) = 1 THEN history.refunds->0 END
              ) ORDER BY p.id), '[]'::json) AS payments
       FROM payments p
       CROSS JOIN LATERAL (
         SELECT COALESCE(json_agg(json_build_object(
           'refundId', r.id, 'method', p.method, 'reference', r.provider_reference,
           'amountKopecks', r.amount_kopecks::text, 'currency', o.currency, 'reason', r.reason
         ) ORDER BY r.id), '[]'::json) AS refunds
         FROM refunds r WHERE r.payment_id = p.id
       ) history
       WHERE p.order_id = o.id
     ) ledger
     WHERE o.user_id = $1 OR lower(btrim(o.delivery_region)) = lower(btrim($2))
     ORDER BY o.id DESC`,
    orderScope(res.locals.user),
  );
  res.json(rows);
});

app.get("/payments", authenticate, allowRoles("support"), async (_req, res) => {
  const { rows } = await db.query(
    `SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method, p.provider_reference AS reference,
            o.currency, p.amount_kopecks::text AS "amountKopecks",
            history.amount::text AS "refundedKopecks",
            CASE WHEN history.refund_count = 0 THEN 'paid'
                 WHEN history.amount = p.amount_kopecks THEN 'refunded'
                 ELSE 'partially_refunded' END AS status
     FROM payments p JOIN orders o ON o.id = p.order_id
     CROSS JOIN LATERAL (
       SELECT count(*) AS refund_count, COALESCE(sum(r.amount_kopecks), 0) AS amount
       FROM refunds r WHERE r.payment_id = p.id
     ) history
     WHERE lower(btrim(o.delivery_region)) = lower(btrim($1))
     ORDER BY p.id DESC`,
    [res.locals.user.region],
  );
  res.json(rows);
});

async function lockOrder(client: PoolClient, orderId: number, user: AuthenticatedUser) {
  const { rows: [order] } = await client.query<{
    user_id: number;
    status: string;
    currency: Currency;
    assembly_started: boolean;
    discount_kopecks: string;
  }>(
    `SELECT user_id, status, currency, assembly_started, discount_kopecks::text AS discount_kopecks
     FROM orders WHERE id = $3 AND (user_id = $1 OR lower(btrim(delivery_region)) = lower(btrim($2)))
     FOR UPDATE`,
    [...orderScope(user), orderId],
  );
  if (!order) throw new HttpError(404, "Order not found");
  return order;
}

async function lockPendingOrder(client: PoolClient, orderId: number, user: AuthenticatedUser) {
  const order = await lockOrder(client, orderId, user);
  if (order.status !== "pending") throw new HttpError(409, "Order is no longer pending");
  return order;
}

function paymentAmount(value: unknown): bigint | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) return BigInt(value);
  throw new HttpError(400, "Provide a positive integer amountKopecks");
}

const card = {
  charge(orderId: number, token: string, money: Money) {
    if (token === "test-declined") throw new HttpError(402, "Card declined");
    return { reference: `CARD-CHARGE-${orderId}-${randomBytes(16).toString("hex")}`, ...money };
  },
  refund(chargeId: string, money: Money, reason: string | null) {
    return { reference: `CARD-REFUND-${chargeId}-${randomBytes(16).toString("hex")}`, ...money, reason };
  },
};

// Each PayPal approval represents one capture and belongs to one order.
const paypal = {
  approve(orderId: number) {
    return { approvalId: `PAYPAL-APPROVED-${orderId}-${randomBytes(16).toString("hex")}` };
  },
  capture(orderId: number, approvalId: string, money: Money) {
    const prefix = `PAYPAL-APPROVED-${orderId}`;
    const suffix = approvalId.slice(prefix.length);
    if (!approvalId.startsWith(prefix) || (suffix && !/^-[a-f0-9]{32}$/.test(suffix))) {
      return { status: "DENIED" } as const;
    }
    return { status: "COMPLETED", captureId: `PAYPAL-CAPTURE-${orderId}${suffix}`, amount: money } as const;
  },
  refundCapture(captureId: string, money: Money, reason: string | null) {
    return { reference: `PAYPAL-REFUND-${captureId}-${randomBytes(16).toString("hex")}`, ...money, reason };
  },
};

app.post("/orders/:id/paypal/approve", authenticate, customerOnly, async (req, res) => {
  const orderId = parseId(req.params.id);
  const approval = await transaction(async (client) => {
    await lockPendingOrder(client, orderId, res.locals.user);
    return paypal.approve(orderId);
  });
  res.json(approval);
});

app.post("/orders/:id/pay", authenticate, customerOnly, async (req, res) => {
  const orderId = parseId(req.params.id);
  const { method = "card", paymentToken, approvalId } = req.body ?? {};
  if (method !== "card" && method !== "paypal") {
    throw new HttpError(400, "Invalid payment method");
  }
  if (method === "card" && paymentToken !== "test-card" && paymentToken !== "test-declined") {
    throw new HttpError(400, "Invalid test payment token");
  }
  if (method === "paypal" && (typeof approvalId !== "string" || !approvalId)) {
    throw new HttpError(400, "PayPal approval ID required");
  }
  const requestedAmount = paymentAmount(req.body?.amountKopecks);

  const payment = await transaction(async (client) => {
    const order = await lockPendingOrder(client, orderId, res.locals.user);
    const { rows: [balance] } = await client.query<{ total: string; paid: string }>(
      `SELECT (sum(i.price_kopecks::bigint * i.quantity) - o.discount_kopecks)::text AS total,
              COALESCE((SELECT sum(p.amount_kopecks) FROM payments p WHERE p.order_id = o.id), 0)::text AS paid
       FROM orders o JOIN order_items i ON i.order_id = o.id
       WHERE o.id = $1 GROUP BY o.id`,
      [orderId],
    );
    const total = BigInt(balance.total);
    if (total < minimumPayment[order.currency]) {
      throw new HttpError(409, "Order total is below the minimum payment amount");
    }
    const paid = BigInt(balance.paid);
    const remaining = total - paid;
    const amount = requestedAmount ?? remaining;
    if (remaining <= 0n || amount > remaining) {
      throw new HttpError(409, "Payment exceeds the remaining order balance");
    }
    const money = { currency: order.currency, amountKopecks: amount.toString() };

    let payment: Money & { reference: string };
    if (method === "paypal") {
      const capture = paypal.capture(orderId, approvalId, money);
      if (capture.status !== "COMPLETED") throw new HttpError(402, "PayPal capture denied");
      payment = { reference: capture.captureId, ...capture.amount };
    } else {
      payment = card.charge(orderId, paymentToken, money);
    }
    const { rows: [saved] } = await client.query<{ id: number }>(
      `INSERT INTO payments (order_id, method, provider_reference, amount_kopecks)
       VALUES ($1, $2, $3, $4) ON CONFLICT (provider_reference) DO NOTHING RETURNING id`,
      [orderId, method, payment.reference, payment.amountKopecks],
    );
    if (!saved) throw new HttpError(409, "Payment was already recorded");

    const status = amount === remaining ? "paid" : "pending";
    if (status === "paid") await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
    return {
      paymentId: saved.id,
      status,
      ...money,
      paidKopecks: (paid + amount).toString(),
      remainingKopecks: (remaining - amount).toString(),
    };
  });
  res.json({ id: orderId, ...payment });
});

app.post("/orders/:id/start-assembly", authenticate, adminOnly, async (req, res) => {
  const orderId = parseId(req.params.id);
  await transaction(async (client) => {
    const order = await lockOrder(client, orderId, res.locals.user);
    if (order.status !== "pending" && order.status !== "paid") {
      throw new HttpError(409, "Assembly can only start for pending or paid orders");
    }
    await client.query("UPDATE orders SET assembly_started = true WHERE id = $1", [orderId]);
  });
  res.json({ id: orderId, assemblyStarted: true });
});

app.post("/orders/:id/deliver", authenticate, adminOnly, async (req, res) => {
  const orderId = parseId(req.params.id);
  await transaction(async (client) => {
    const order = await lockOrder(client, orderId, res.locals.user);
    if (order.status !== "paid") throw new HttpError(409, "Only paid orders can be delivered");
    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
  });
  res.json({ id: orderId, status: "delivered" });
});

async function refundPayments(
  client: PoolClient, orderId: number, currency: Currency, reason: string | null, amount?: bigint,
) {
  const { rows: payments } = await client.query<{
    id: number;
    method: "card" | "paypal" | null;
    provider_reference: string | null;
    available: string;
  }>(
    `SELECT p.id, p.method, p.provider_reference,
            (p.amount_kopecks - COALESCE(sum(r.amount_kopecks), 0))::text AS available
     FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id
     WHERE p.order_id = $1 GROUP BY p.id
     HAVING p.amount_kopecks > COALESCE(sum(r.amount_kopecks), 0)
     ORDER BY p.id`,
    [orderId],
  );
  const available = payments.reduce((sum, payment) => sum + BigInt(payment.available), 0n);
  let remaining = amount ?? available;
  if (remaining > available) throw new HttpError(409, "Refund exceeds the remaining paid amount");

  const refunds = [];
  for (const payment of payments) {
    if (remaining === 0n) break;
    const { method, provider_reference: paymentReference } = payment;
    if (!method || !paymentReference) throw new HttpError(409, "Payment details are missing");
    const paymentAvailable = BigInt(payment.available);
    const refunded = remaining < paymentAvailable ? remaining : paymentAvailable;
    const money = { currency, amountKopecks: refunded.toString() };
    const result = method === "paypal"
      ? paypal.refundCapture(paymentReference, money, reason)
      : card.refund(paymentReference, money, reason);
    const { rows: [saved] } = await client.query<{ id: number }>(
      `INSERT INTO refunds (payment_id, provider_reference, amount_kopecks, reason)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [payment.id, result.reference, result.amountKopecks, result.reason],
    );
    refunds.push({ refundId: saved.id, paymentId: payment.id, method, ...result });
    remaining -= refunded;
  }
  return refunds;
}

type ReturnItem = { productId: number; quantity: number };

async function restockItems(client: PoolClient, orderId: number, items: ReturnItem[]) {
  const productIds = items.map((item) => item.productId);
  const quantities = items.map((item) => item.quantity);
  // Checkout and returns lock products in the same order.
  await client.query(
    "SELECT id FROM products WHERE id = ANY($1::integer[]) ORDER BY id FOR UPDATE",
    [productIds],
  );
  await client.query(
    `WITH returned AS (
       UPDATE order_items i SET returned_quantity = i.returned_quantity + requested.quantity
       FROM unnest($2::integer[], $3::integer[]) AS requested(product_id, quantity)
       WHERE i.order_id = $1 AND i.product_id = requested.product_id
       RETURNING i.product_id, requested.quantity
     )
     UPDATE products p SET stock = p.stock + returned.quantity
     FROM returned WHERE p.id = returned.product_id`,
    [orderId, productIds, quantities],
  );
}

app.post("/orders/:id/refund", authenticate, allowRoles("manager", "admin"), async (req, res) => {
  const orderId = parseId(req.params.id);
  const requestedItems: unknown = req.body?.items;
  if (!Array.isArray(requestedItems) || !requestedItems.length) {
    throw new HttpError(400, "Provide items to return");
  }
  const quantities = new Map<number, number>();
  for (const item of requestedItems) {
    const { productId, quantity } = item ?? {};
    if (!isNonnegativeInteger(productId) || productId === 0
        || !isNonnegativeInteger(quantity) || quantity === 0 || quantities.has(productId)) {
      throw new HttpError(400, "Provide distinct product IDs with positive quantities");
    }
    quantities.set(productId, quantity);
  }
  const reason = req.body?.reason == null ? null : requiredText(req.body.reason, "refund reason");

  const result = await transaction(async (client) => {
    const order = await lockOrder(client, orderId, res.locals.user);
    if (order.status === "cancelled") throw new HttpError(409, "Order is already cancelled");

    const { rows: orderItems } = await client.query<{
      product_id: number;
      quantity: number;
      returned_quantity: number;
      price_kopecks: number;
    }>(
      `SELECT product_id, quantity, returned_quantity, price_kopecks
       FROM order_items WHERE order_id = $1 ORDER BY product_id`,
      [orderId],
    );
    let subtotal = 0n;
    let previouslyReturned = 0n;
    let requestedSubtotal = 0n;
    const items: ReturnItem[] = [];
    for (const item of orderItems) {
      const price = BigInt(item.price_kopecks);
      subtotal += price * BigInt(item.quantity);
      previouslyReturned += price * BigInt(item.returned_quantity);
      const quantity = quantities.get(item.product_id);
      if (quantity === undefined) continue;
      if (quantity > item.quantity - item.returned_quantity) {
        throw new HttpError(409, "Return quantity exceeds the remaining item quantity");
      }
      requestedSubtotal += price * BigInt(quantity);
      items.push({ productId: item.product_id, quantity });
    }
    if (items.length !== quantities.size) throw new HttpError(400, "Item does not belong to this order");

    const total = subtotal - BigInt(order.discount_kopecks);
    // Round the cumulative refund so splitting returns cannot change the total.
    const amount = subtotal === 0n ? 0n
      : (previouslyReturned + requestedSubtotal) * total / subtotal - previouslyReturned * total / subtotal;
    const refunds = await refundPayments(client, orderId, order.currency, reason, amount);
    await restockItems(client, orderId, items);
    return { status: order.status, currency: order.currency, amountKopecks: amount.toString(), items, refunds };
  });
  res.json({ id: orderId, ...result });
});

app.post("/orders/:id/cancel", authenticate, allowRoles("customer", "manager", "admin"), async (req, res) => {
  const orderId = parseId(req.params.id);
  const reason = requiredText(req.body?.reason, "cancellation reason");

  const refunds = await transaction(async (client) => {
    const order = await lockOrder(client, orderId, res.locals.user);
    if (order.status !== "pending" && order.status !== "paid") {
      throw new HttpError(409, "Only pending or paid orders can be cancelled");
    }
    if (order.assembly_started) {
      throw new HttpError(409, "Order assembly has already started");
    }

    const refunds = await refundPayments(client, orderId, order.currency, reason);
    const { rows: items } = await client.query<ReturnItem>(
      `SELECT product_id AS "productId", quantity - returned_quantity AS quantity
       FROM order_items WHERE order_id = $1 AND quantity > returned_quantity`,
      [orderId],
    );
    await restockItems(client, orderId, items);
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);

    // Notification delivery stub: record the message addressed to the buyer.
    const message = refunds.length
      ? `Order ${orderId} was cancelled and refunded.`
      : `Order ${orderId} was cancelled.`;
    await client.query(
      "INSERT INTO notifications (order_id, user_id, message) VALUES ($1, $2, $3)",
      [orderId, order.user_id, `${message} Cancellation reason — ${reason}`],
    );
    return refunds;
  });
  res.json({
    id: orderId,
    status: "cancelled",
    refunds,
    ...(refunds.length === 1 ? { refund: refunds[0] } : {}),
  });
});

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
  } else if (error.status === 400 || error.status === 413 || error.status === 415) {
    res.status(error.status).json({ error: "Invalid request body" });
  } else {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
};

app.use(handleError);

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Listening on port ${port}`));
