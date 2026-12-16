import { Router } from "express";
import { authenticate } from "./auth";
import { lockCart } from "./cart";
import { pool, transaction } from "./db";
import { HttpError, invalid, objectBody, pagination, requireRole, route, uuid } from "./http";
import { Currency, Money } from "./money";
import { sendCancellationNotice } from "./notifications";
import { completePayment, Payment, PaymentMethod, readPayment, refundPayment } from "./payments";

type OrderStatus = "pending" | "paid" | "delivered" | "cancelled";
type OrderAction =
  | { type: "pay"; payment: Payment }
  | { type: "cancel"; reason: string }
  | { type: "deliver" | "start_assembly" };

const minimumPaymentMinor: Record<Currency, bigint> = { RUB: 10_000n, USD: 200n, EUR: 200n };

interface Order {
  id: string;
  user_id: string;
  status: OrderStatus;
  payment_method: PaymentMethod | null;
  currency: Currency;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  total_kopecks: number | null;
  promo_code: string | null;
  created_at: Date;
  paid_at: Date | null;
  assembly_started: boolean;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  refund: {
    method: PaymentMethod;
    provider_refund_id: string;
    currency: Currency;
    amount_minor: number;
    amount_kopecks: number | null;
    reason: string | null;
    created_at: string;
  } | null;
  items: Array<{
    product_id: string;
    product_name: string;
    unit_price_minor: number;
    unit_price_kopecks: number | null;
    quantity: number;
  }>;
}

// The schema bounds amounts to integers that can be represented exactly as JSON numbers.
const orderView = `
  SELECT o.id, o.user_id, o.status, o.currency, o.promo_code,
         o.subtotal_minor::double precision AS subtotal_minor, o.discount_minor::double precision AS discount_minor,
         o.total_minor::double precision AS total_minor,
         CASE WHEN o.currency = 'RUB' THEN o.total_minor::double precision END AS total_kopecks,
         o.payment_method, o.created_at, o.paid_at, o.delivered_at, o.cancelled_at,
         o.assembly_started_at IS NOT NULL AS assembly_started, o.assembly_started_at,
         (SELECT jsonb_build_object('method', o.payment_method,
                                    'provider_refund_id', r.provider_refund_id,
                                    'currency', o.currency, 'amount_minor', r.amount_minor,
                                    'amount_kopecks', CASE WHEN o.currency = 'RUB' THEN r.amount_minor END,
                                    'created_at', r.created_at, 'reason', r.reason)
            FROM refunds r WHERE r.order_id = o.id) AS refund,
         (SELECT jsonb_agg(
             jsonb_build_object('product_id', i.product_id, 'product_name', i.product_name,
                                'unit_price_minor', i.unit_price_minor,
                                'unit_price_kopecks', CASE WHEN o.currency = 'RUB' THEN i.unit_price_minor END,
                                'quantity', i.quantity)
             ORDER BY i.product_id)
            FROM order_items i WHERE i.order_id = o.id) AS items
    FROM orders o`;

export const ordersRouter = Router();
ordersRouter.use(authenticate);
const viewOrders = requireRole("customer", "manager", "admin");

ordersRouter.get("/", viewOrders, route(async (req, res) => {
  const { user } = req.auth!;
  const { limit, offset } = pagination(req.query);
  const ownerId = user.role === "customer" ? user.id : null;
  const { rows } = await pool.query<Order>(
    `${orderView}
      WHERE ($1::uuid IS NULL OR o.user_id = $1)
      ORDER BY o.created_at DESC, o.id DESC LIMIT $2 OFFSET $3`,
    [ownerId, limit, offset],
  );
  res.json(rows);
}));

ordersRouter.get("/:id", viewOrders, route(async (req, res) => {
  const { user } = req.auth!;
  const { rows } = await pool.query<Order>(
    `${orderView} WHERE o.id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`,
    [uuid(req.params.id), user.role === "customer" ? user.id : null],
  );
  if (!rows[0]) throw new HttpError(404, "order_not_found", "Order not found");
  res.json(rows[0]);
}));

ordersRouter.post("/checkout", requireRole("customer"), route(async (req, res) => {
  const userId = req.auth!.user.id;
  const promoCode = objectBody(req.body === undefined ? {} : req.body).promo_code ?? null;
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
      `INSERT INTO orders (user_id, subtotal_minor, discount_minor, total_minor, currency, promo_code)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [userId, subtotal.toString(), discount.toString(), total.toString(), currency, promoCode],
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

async function changeOrder(orderId: string, ownerId: string | null, action: OrderAction) {
  return transaction(async (client) => {
    const { rows: matches } = await client.query<{
      status: OrderStatus;
      payment_method: PaymentMethod | null;
      payment_reference: string | null;
      currency: Currency;
      total_minor: string;
      assembly_started_at: Date | null;
    }>(
      `SELECT status, payment_method, payment_reference, currency, total_minor, assembly_started_at
         FROM orders WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2) FOR UPDATE`,
      [orderId, ownerId],
    );
    const order = matches[0];
    if (!order) throw new HttpError(404, "order_not_found", "Order not found");
    const money: Money = { currency: order.currency, amountMinor: order.total_minor };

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
      if (order.status === "cancelled") {
        throw new HttpError(409, "invalid_order_status", "A cancelled order cannot be paid");
      }
      if (order.status === "pending") {
        const minimum = minimumPaymentMinor[money.currency];
        if (BigInt(money.amountMinor) < minimum) {
          throw new HttpError(
            422,
            "order_below_minimum",
            `Minimum payment is ${minimum / 100n} ${money.currency}`,
          );
        }
        const reference = completePayment(action.payment, orderId, money);
        await client.query(
          `UPDATE orders SET status = 'paid', payment_method = $2, payment_reference = $3,
                             paid_at = statement_timestamp()
            WHERE id = $1`,
          [orderId, action.payment.method, reference],
        );
      } else if (order.payment_method !== action.payment.method) {
        throw new HttpError(409, "payment_method_conflict", "Order was paid using another method");
      }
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
        const refund = cancel && order.status === "paid";
        if (refund) {
          const { payment_method: method, payment_reference: reference } = order;
          if (method === null || reference === null) throw new Error("Missing payment details for paid order");
          const receipt = refundPayment(method, reference, money, action.reason);
          await client.query(
            "INSERT INTO refunds (order_id, provider_refund_id, amount_minor, reason) VALUES ($1, $2, $3, $4)",
            [orderId, receipt.id, money.amountMinor, receipt.reason],
          );
        }

        // Acquire inventory locks in the same UUID order as checkout.
        await client.query(
          `SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
            WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
          [orderId],
        );
        await client.query(
          `UPDATE products p
              SET reserved = p.reserved - i.quantity,
                  stock = p.stock + CASE WHEN $2 THEN i.quantity ELSE 0 END
             FROM order_items i WHERE i.order_id = $1 AND i.product_id = p.id`,
          [orderId, cancel],
        );
        await client.query(
          `UPDATE orders SET status = $2,
                             delivered_at = CASE WHEN $2 = 'delivered' THEN statement_timestamp() END,
                             cancelled_at = CASE WHEN $2 = 'cancelled' THEN statement_timestamp() END
            WHERE id = $1`,
          [orderId, target],
        );
        if (cancel) await sendCancellationNotice(client, orderId, action.reason, refund);
      }
    }
    const { rows } = await client.query<Order>(`${orderView} WHERE o.id = $1`, [orderId]);
    return rows[0];
  });
}

ordersRouter.post("/:id/pay", requireRole("customer"), route(async (req, res) => {
  const payment = readPayment(req.body);
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user.id, { type: "pay", payment }));
}));

ordersRouter.post("/:id/cancel", requireRole("customer", "admin"), route(async (req, res) => {
  const { user } = req.auth!;
  const ownerId = user.role === "admin" ? null : user.id;
  const { reason } = objectBody(req.body);
  if (typeof reason !== "string" || !reason.trim() || reason.includes("\0")) {
    invalid("A non-empty cancellation reason is required");
  }
  res.json(await changeOrder(uuid(req.params.id), ownerId, { type: "cancel", reason: reason.trim() }));
}));

ordersRouter.post("/:id/start-assembly", requireRole("admin"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), null, { type: "start_assembly" }));
}));

ordersRouter.post("/:id/deliver", requireRole("admin"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), null, { type: "deliver" }));
}));
