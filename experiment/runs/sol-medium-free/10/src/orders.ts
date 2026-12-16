import { randomUUID } from "node:crypto";
import { Router } from "express";
import { PoolClient } from "pg";
import { authenticate } from "./auth";
import { lockCart } from "./cart";
import { pool, transaction } from "./db";
import {
  HttpError, intField, invalid, objectBody, pagination, readIdempotencyKey, requireRole, route, User, uuid,
} from "./http";
import { Currency } from "./money";
import { sendCancellationNotice } from "./notifications";
import {
  ItemReturnRequest, readItemReturn, refundOrderPayments, returnOrderItems, settleOrderInventory,
} from "./order-returns";
import { completePayment, Payment, PaymentMethod, readPayment } from "./payments";
import { readShippingAddress, ShippingAddress } from "./regions";

type OrderStatus = "pending" | "paid" | "delivered" | "cancelled";
type PayOrder = { type: "pay"; payment: Payment; amountMinor: bigint | null; idempotencyKey: string | null };
type OrderAction =
  | PayOrder
  | { type: "cancel"; reason: string }
  | { type: "return"; request: ItemReturnRequest }
  | { type: "deliver" | "start_assembly" };

const minimumPaymentMinor: Record<Currency, bigint> = { RUB: 10_000n, USD: 200n, EUR: 200n };

interface LockedOrder {
  id: string;
  status: OrderStatus;
  currency: Currency;
  total_minor: string;
  subtotal_minor: string;
  discount_minor: string;
  assembly_started_at: Date | null;
}

interface OrderRefund {
  id: string;
  payment_id: string;
  return_id: string | null;
  method: PaymentMethod;
  provider_refund_id: string;
  currency: Currency;
  amount_minor: number;
  amount_kopecks: number | null;
  reason: string | null;
  created_at: string;
}

interface Order {
  id: string;
  user_id: string;
  shipping_region: string | null;
  shipping_address: ShippingAddress | null;
  status: OrderStatus;
  payment_method: PaymentMethod | null;
  currency: Currency;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  total_kopecks: number | null;
  paid_minor: number;
  refunded_minor: number;
  remaining_minor: number;
  promo_code: string | null;
  created_at: Date;
  paid_at: Date | null;
  assembly_started: boolean;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  payments: Array<{
    id: string;
    method: PaymentMethod;
    currency: Currency;
    amount_minor: number;
    paid_at: string;
    refunded_amount_minor: number;
    status: "paid" | "partially_refunded" | "refunded";
  }>;
  refund: OrderRefund | null;
  refunds: OrderRefund[];
  returns: Array<{
    id: string;
    amount_minor: number;
    reason: string | null;
    created_at: string;
    items: Array<{ product_id: string; quantity: number; amount_minor: number }>;
  }>;
  items: Array<{
    product_id: string;
    product_name: string;
    unit_price_minor: number;
    unit_price_kopecks: number | null;
    quantity: number;
    returned_quantity: number;
  }>;
}

// The schema bounds amounts to integers that can be represented exactly as JSON numbers.
const orderView = `
  SELECT o.id, o.user_id, o.status, o.currency, o.promo_code,
         o.shipping_region,
         CASE WHEN o.shipping_region IS NOT NULL
           THEN jsonb_build_object('region', o.shipping_region, 'line1', o.shipping_address)
         END AS shipping_address,
         o.subtotal_minor::double precision AS subtotal_minor, o.discount_minor::double precision AS discount_minor,
         o.total_minor::double precision AS total_minor,
         CASE WHEN o.currency = 'RUB' THEN o.total_minor::double precision END AS total_kopecks,
         pmt.payment_method, pmt.paid_minor::double precision AS paid_minor,
         pmt.refunded_minor::double precision AS refunded_minor,
         (o.total_minor - pmt.paid_minor)::double precision AS remaining_minor,
         pmt.payments, rfd.refunds,
         CASE WHEN jsonb_array_length(rfd.refunds) = 1 THEN rfd.refunds -> 0 END AS refund,
         o.created_at, o.paid_at, o.delivered_at, o.cancelled_at,
         o.assembly_started_at IS NOT NULL AS assembly_started, o.assembly_started_at,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
             'id', rt.id, 'amount_minor', rt.amount_minor, 'reason', rt.reason, 'created_at', rt.created_at,
             'items', (SELECT jsonb_agg(jsonb_build_object(
               'product_id', ri.product_id, 'quantity', ri.quantity, 'amount_minor', ri.amount_minor
             ) ORDER BY ri.product_id) FROM order_return_items ri WHERE ri.return_id = rt.id)
           ) ORDER BY rt.created_at, rt.id)
           FROM order_returns rt WHERE rt.order_id = o.id), '[]'::jsonb) AS returns,
         (SELECT jsonb_agg(
             jsonb_build_object('product_id', i.product_id, 'product_name', i.product_name,
                                'unit_price_minor', i.unit_price_minor,
                                'unit_price_kopecks', CASE WHEN o.currency = 'RUB' THEN i.unit_price_minor END,
                                'quantity', i.quantity, 'returned_quantity', COALESCE(
                                  (SELECT sum(ri.quantity) FROM order_return_items ri
                                    WHERE ri.order_id = i.order_id AND ri.product_id = i.product_id), 0
                                ))
             ORDER BY i.product_id)
            FROM order_items i WHERE i.order_id = o.id) AS items
    FROM orders o
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(p.amount_minor), 0) AS paid_minor,
             COALESCE(sum(pr.amount_minor), 0) AS refunded_minor,
             CASE WHEN count(DISTINCT p.method) = 1 THEN min(p.method) END AS payment_method,
             COALESCE(jsonb_agg(jsonb_build_object(
               'id', p.id, 'method', p.method, 'currency', o.currency,
               'amount_minor', p.amount_minor, 'paid_at', p.paid_at,
               'refunded_amount_minor', pr.amount_minor,
               'status', CASE WHEN pr.refund_count = 0 THEN 'paid'
                              WHEN pr.amount_minor = p.amount_minor THEN 'refunded'
                              ELSE 'partially_refunded' END
             ) ORDER BY p.paid_at, p.id), '[]'::jsonb) AS payments
        FROM payments p
        CROSS JOIN LATERAL (
          SELECT count(*) AS refund_count, COALESCE(sum(r.amount_minor), 0) AS amount_minor
            FROM refunds r WHERE r.payment_id = p.id
        ) pr
       WHERE p.order_id = o.id
    ) pmt
    CROSS JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', r.id, 'payment_id', p.id, 'return_id', r.return_id,
               'method', p.method, 'provider_refund_id', r.provider_refund_id,
               'currency', o.currency, 'amount_minor', r.amount_minor,
               'amount_kopecks', CASE WHEN o.currency = 'RUB' THEN r.amount_minor END,
               'created_at', r.created_at, 'reason', r.reason
             ) ORDER BY r.created_at, r.id), '[]'::jsonb) AS refunds
        FROM payments p JOIN refunds r ON r.payment_id = p.id
       WHERE p.order_id = o.id
    ) rfd`;

const orderAccess = "(o.user_id = $1::uuid OR o.shipping_region = $2::text)";

function orderAccessParams(user: User): [string | null, string | null] {
  if (user.role === "customer") return [user.id, null];
  if (user.role === "manager" || user.role === "admin") return [null, user.region];
  return [null, null];
}

export const ordersRouter = Router();
ordersRouter.use(authenticate);
const viewOrders = requireRole("customer", "manager", "admin");

ordersRouter.get("/", viewOrders, route(async (req, res) => {
  const { user } = req.auth!;
  const { limit, offset } = pagination(req.query);
  const { rows } = await pool.query<Order>(
    `${orderView}
      WHERE ${orderAccess}
      ORDER BY o.created_at DESC, o.id DESC LIMIT $3 OFFSET $4`,
    [...orderAccessParams(user), limit, offset],
  );
  res.json(rows);
}));

ordersRouter.get("/:id", viewOrders, route(async (req, res) => {
  const { user } = req.auth!;
  const { rows } = await pool.query<Order>(
    `${orderView} WHERE ${orderAccess} AND o.id = $3`,
    [...orderAccessParams(user), uuid(req.params.id)],
  );
  if (!rows[0]) throw new HttpError(404, "order_not_found", "Order not found");
  res.json(rows[0]);
}));

ordersRouter.post("/checkout", requireRole("customer"), route(async (req, res) => {
  const userId = req.auth!.user.id;
  const body = objectBody(req.body === undefined ? {} : req.body);
  const shippingAddress = readShippingAddress(body.shipping_address);
  const promoCode = body.promo_code ?? null;
  if (promoCode !== null && promoCode !== "SALE20") {
    throw new HttpError(400, "invalid_promo_code", "Unknown promo code");
  }

  const order = await transaction(async (client) => {
    await lockCart(client, userId);
    const { rows: items } = await client.query<{
      id: string;
      stock: number;
      currency: Currency;
      price_minor: number;
      quantity: number;
    }>(
      `SELECT p.id, p.stock::double precision AS stock, p.currency, p.price_minor, c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id
        WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [userId],
    );
    if (items.length === 0) throw new HttpError(409, "empty_cart", "The cart is empty");
    const currency = items[0].currency;
    if (items.some((item) => item.currency !== currency)) {
      throw new HttpError(409, "mixed_currencies", "All products in an order must have the same currency");
    }

    let subtotal = 0n;
    for (const item of items) {
      if (item.quantity > item.stock) {
        throw new HttpError(409, "insufficient_stock", `Insufficient stock for product ${item.id}`);
      }
      subtotal += BigInt(item.price_minor) * BigInt(item.quantity);
    }
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new HttpError(409, "order_total_too_large", "The order total exceeds the supported range");
    }

    const subtotalDiscountPercent = currency === "RUB" && subtotal > 500_000n ? 10 : 0;
    const promoDiscountPercent = promoCode === "SALE20" ? 20 : 0;
    const discountPercent = Math.min(50, Math.max(subtotalDiscountPercent, promoDiscountPercent));
    const discount = subtotal * BigInt(discountPercent) / 100n;
    const total = subtotal - discount;

    const { rows: created } = await client.query<{ id: string }>(
      `INSERT INTO orders (
         user_id, subtotal_minor, discount_minor, total_minor, currency, promo_code, shipping_region, shipping_address
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        userId, subtotal.toString(), discount.toString(), total.toString(), currency, promoCode,
        shippingAddress.region, shippingAddress.line1,
      ],
    );
    const orderId = created[0].id;
    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price_minor, quantity)
       SELECT $1, p.id, p.name, p.price_minor, c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.user_id = $2`,
      [orderId, userId],
    );
    await client.query(
      `UPDATE products p
          SET stock = p.stock - i.quantity, reserved = p.reserved + i.quantity
         FROM order_items i WHERE i.order_id = $1 AND i.product_id = p.id`,
      [orderId],
    );
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    const { rows } = await client.query<Order>(`${orderView} WHERE o.id = $1`, [orderId]);
    return rows[0];
  });
  res.location(`/orders/${order.id}`).status(201).json(order);
}));

async function payOrder(client: PoolClient, order: LockedOrder, action: PayOrder): Promise<void> {
  if (order.status === "cancelled") {
    throw new HttpError(409, "invalid_order_status", "A cancelled order cannot be paid");
  }
  if (action.idempotencyKey !== null) {
    const { rows } = await client.query<{ method: PaymentMethod; amount_minor: string }>(
      "SELECT method, amount_minor FROM payments WHERE order_id = $1 AND idempotency_key = $2",
      [order.id, action.idempotencyKey],
    );
    const previous = rows[0];
    if (previous) {
      if (previous.method !== action.payment.method ||
          (action.amountMinor !== null && action.amountMinor !== BigInt(previous.amount_minor))) {
        throw new HttpError(409, "payment_key_conflict", "This Idempotency-Key was used for a different payment");
      }
      return;
    }
  }

  if (order.status !== "pending") {
    if (action.amountMinor !== null || action.idempotencyKey !== null) {
      throw new HttpError(409, "payment_exceeds_balance", "The order has no balance to pay");
    }
    // Keep retries of the original request format idempotent after full payment.
    const existing = await client.query(
      "SELECT 1 FROM payments WHERE order_id = $1 AND method = $2 LIMIT 1",
      [order.id, action.payment.method],
    );
    if (!existing.rowCount) {
      throw new HttpError(409, "payment_method_conflict", "Order was paid using another method");
    }
    return;
  }

  const total = BigInt(order.total_minor);
  const minimum = minimumPaymentMinor[order.currency];
  if (total < minimum) {
    throw new HttpError(422, "order_below_minimum", `Minimum payment is ${minimum / 100n} ${order.currency}`);
  }
  const { rows } = await client.query<{ paid_minor: string }>(
    "SELECT COALESCE(sum(amount_minor), 0)::text AS paid_minor FROM payments WHERE order_id = $1",
    [order.id],
  );
  const remaining = total - BigInt(rows[0].paid_minor);
  const amount = action.amountMinor ?? remaining;
  if (remaining <= 0n || amount > remaining) {
    throw new HttpError(409, "payment_exceeds_balance", "Payment exceeds the remaining order balance");
  }

  const paymentId = randomUUID();
  const amountMinor = amount.toString();
  const reference = completePayment(action.payment, paymentId, { currency: order.currency, amountMinor });
  await client.query(
    `INSERT INTO payments (id, order_id, method, provider_payment_id, amount_minor, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [paymentId, order.id, action.payment.method, reference, amountMinor, action.idempotencyKey],
  );
  if (amount === remaining) {
    await client.query(
      `UPDATE orders SET status = 'paid', paid_at = (SELECT paid_at FROM payments WHERE id = $2)
        WHERE id = $1`,
      [order.id, paymentId],
    );
  }
}

async function changeOrder(orderId: string, user: User, action: OrderAction) {
  return transaction(async (client) => {
    // The order lock also serializes payments and returns against cancellation and delivery.
    const { rows: matches } = await client.query<LockedOrder>(
      `SELECT o.id, o.status, o.currency, o.total_minor, o.subtotal_minor, o.discount_minor, o.assembly_started_at
         FROM orders o WHERE ${orderAccess} AND o.id = $3 FOR UPDATE`,
      [...orderAccessParams(user), orderId],
    );
    const order = matches[0];
    if (!order) throw new HttpError(404, "order_not_found", "Order not found");

    if (action.type === "start_assembly") {
      if (order.assembly_started_at === null) {
        if (order.status === "cancelled" || order.status === "delivered") {
          throw new HttpError(409, "invalid_order_status", `Cannot start assembly for a ${order.status} order`);
        }
        await client.query(
          "UPDATE orders SET assembly_started_at = statement_timestamp() WHERE id = $1",
          [orderId],
        );
      }
    } else if (action.type === "pay") {
      await payOrder(client, order, action);
    } else if (action.type === "return") {
      await returnOrderItems(client, order, action.request);
    } else {
      const cancel = action.type === "cancel";
      const target = cancel ? "cancelled" : "delivered";
      if (order.status !== target) {
        if (cancel ? order.status === "delivered" : order.status !== "paid") {
          throw new HttpError(409, "invalid_order_status", `Order cannot be marked ${target} from ${order.status}`);
        }
        if (cancel && order.assembly_started_at !== null) {
          throw new HttpError(409, "assembly_already_started", "Cannot cancel an order after assembly starts");
        }
        const refunded = cancel && await refundOrderPayments(client, order, {
          amountMinor: null, reason: action.reason, returnId: null,
        });
        await settleOrderInventory(client, orderId, cancel);
        await client.query(
          `UPDATE orders SET status = $2,
                             delivered_at = CASE WHEN $2 = 'delivered' THEN statement_timestamp() END,
                             cancelled_at = CASE WHEN $2 = 'cancelled' THEN statement_timestamp() END
            WHERE id = $1`,
          [orderId, target],
        );
        if (cancel) await sendCancellationNotice(client, orderId, action.reason, refunded);
      }
    }
    const { rows } = await client.query<Order>(`${orderView} WHERE o.id = $1`, [orderId]);
    return rows[0];
  });
}

ordersRouter.post("/:id/pay", requireRole("customer"), route(async (req, res) => {
  const body = objectBody(req.body);
  const payment = readPayment(body);
  const amountMinor = body.amount_minor === undefined
    ? null
    : BigInt(intField(body.amount_minor, "amount_minor", 1, Number.MAX_SAFE_INTEGER));
  const idempotencyKey = readIdempotencyKey(req);
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user, {
    type: "pay", payment, amountMinor, idempotencyKey,
  }));
}));

ordersRouter.post("/:id/cancel", requireRole("customer", "manager", "admin"), route(async (req, res) => {
  const { reason } = objectBody(req.body);
  if (typeof reason !== "string" || !reason.trim() || reason.includes("\0")) {
    invalid("A non-empty cancellation reason is required");
  }
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user, { type: "cancel", reason: reason.trim() }));
}));

ordersRouter.post("/:id/returns", requireRole("manager", "admin"), route(async (req, res) => {
  const request = readItemReturn(req.body, readIdempotencyKey(req));
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user, { type: "return", request }));
}));

ordersRouter.post("/:id/start-assembly", requireRole("admin"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user, { type: "start_assembly" }));
}));

ordersRouter.post("/:id/deliver", requireRole("admin"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user, { type: "deliver" }));
}));
