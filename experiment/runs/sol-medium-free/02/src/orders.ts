import { Router } from "express";
import { authenticate } from "./auth";
import { lockCart } from "./cart";
import { pool, transaction } from "./db";
import { HttpError, intField, invalid, requireRole, route, uuid } from "./http";
import { sendCancellationNotice } from "./notifications";
import { completePayment, Payment, PaymentMethod, readPayment, refundPayment } from "./payments";

type OrderStatus = "pending" | "paid" | "delivered" | "cancelled";
type OrderAction = { status: "cancelled" | "delivered" } | { status: "paid"; payment: Payment };

interface Order {
  id: string;
  user_id: string;
  status: OrderStatus;
  payment_method: PaymentMethod | null;
  total_kopecks: number;
  created_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  refund: {
    method: PaymentMethod;
    provider_refund_id: string;
    amount_kopecks: number;
    created_at: string;
  } | null;
  items: Array<{
    product_id: string;
    product_name: string;
    unit_price_kopecks: number;
    quantity: number;
  }>;
}

// The schema bounds totals to integers that can be represented exactly as JSON numbers.
const orderView = `
  SELECT o.id, o.user_id, o.status, o.total_kopecks::double precision AS total_kopecks,
         o.payment_method, o.created_at, o.paid_at, o.delivered_at, o.cancelled_at,
         (SELECT jsonb_build_object('method', o.payment_method,
                                    'provider_refund_id', r.provider_refund_id,
                                    'amount_kopecks', r.amount_kopecks, 'created_at', r.created_at)
            FROM refunds r WHERE r.order_id = o.id) AS refund,
         (SELECT jsonb_agg(
             jsonb_build_object('product_id', i.product_id, 'product_name', i.product_name,
                                'unit_price_kopecks', i.unit_price_kopecks, 'quantity', i.quantity)
             ORDER BY i.product_id)
            FROM order_items i WHERE i.order_id = o.id) AS items
    FROM orders o`;

export const ordersRouter = Router();
ordersRouter.use(authenticate);

ordersRouter.get("/", route(async (req, res) => {
  const { user } = req.auth!;
  const limit = req.query.limit === undefined ? 50 : queryInt(req.query.limit, "limit", 1, 100);
  const offset = req.query.offset === undefined ? 0 : queryInt(req.query.offset, "offset");
  const ownerId = user.role === "admin" ? null : user.id;
  const { rows } = await pool.query<Order>(
    `${orderView}
      WHERE ($1::uuid IS NULL OR o.user_id = $1)
      ORDER BY o.created_at DESC, o.id DESC LIMIT $2 OFFSET $3`,
    [ownerId, limit, offset],
  );
  res.json(rows);
}));

ordersRouter.get("/:id", route(async (req, res) => {
  const { user } = req.auth!;
  const { rows } = await pool.query<Order>(
    `${orderView} WHERE o.id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`,
    [uuid(req.params.id), user.role === "admin" ? null : user.id],
  );
  if (!rows[0]) throw new HttpError(404, "order_not_found", "Order not found");
  res.json(rows[0]);
}));

ordersRouter.post("/checkout", requireRole("customer"), route(async (req, res) => {
  const userId = req.auth!.user.id;
  const order = await transaction(async (client) => {
    await lockCart(client, userId);
    const { rows: items } = await client.query<{
      id: string;
      stock: number;
      price_kopecks: number;
      quantity: number;
    }>(
      `SELECT p.id, p.stock::double precision AS stock, p.price_kopecks, c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id
        WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [userId],
    );
    if (items.length === 0) throw new HttpError(409, "empty_cart", "The cart is empty");

    let total = 0n;
    for (const item of items) {
      if (item.quantity > item.stock) {
        throw new HttpError(409, "insufficient_stock", `Insufficient stock for product ${item.id}`);
      }
      total += BigInt(item.price_kopecks) * BigInt(item.quantity);
    }
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new HttpError(409, "order_total_too_large", "The order total exceeds the supported range");
    }

    const { rows: created } = await client.query<{ id: string }>(
      "INSERT INTO orders (user_id, total_kopecks) VALUES ($1, $2) RETURNING id",
      [userId, total.toString()],
    );
    const orderId = created[0].id;
    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
       SELECT $1, p.id, p.name, p.price_kopecks, c.quantity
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

function queryInt(value: unknown, name: string, min = 0, max = 2147483647): number {
  if (typeof value !== "string" || !/^\d+$/.test(value)) invalid(`${name} must be an integer`);
  return intField(Number(value), name, min, max);
}

async function changeOrder(orderId: string, ownerId: string | null, action: OrderAction) {
  return transaction(async (client) => {
    const { rows: matches } = await client.query<{
      status: OrderStatus;
      payment_method: PaymentMethod | null;
      payment_reference: string | null;
      total_kopecks: string;
    }>(
      `SELECT status, payment_method, payment_reference, total_kopecks
         FROM orders WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2) FOR UPDATE`,
      [orderId, ownerId],
    );
    const order = matches[0];
    if (!order) throw new HttpError(404, "order_not_found", "Order not found");

    if (action.status === "paid") {
      if (order.status === "cancelled") {
        throw new HttpError(409, "invalid_order_status", "A cancelled order cannot be paid");
      }
      if (order.status === "pending") {
        const reference = completePayment(action.payment, orderId);
        await client.query(
          `UPDATE orders SET status = 'paid', payment_method = $2, payment_reference = $3,
                             paid_at = statement_timestamp()
            WHERE id = $1`,
          [orderId, action.payment.method, reference],
        );
      } else if (order.payment_method !== action.payment.method) {
        throw new HttpError(409, "payment_method_conflict", "Order was paid using another method");
      }
    } else if (order.status !== action.status) {
      const cancel = action.status === "cancelled";
      if (cancel ? order.status === "delivered" : order.status !== "paid") {
        throw new HttpError(409, "invalid_order_status", `Order cannot be marked ${action.status} from ${order.status}`);
      }
      const refund = cancel && order.status === "paid";
      if (refund) {
        const { payment_method: method, payment_reference: reference } = order;
        if (method === null || reference === null) throw new Error("Missing payment details for paid order");
        const providerRefundId = refundPayment(method, reference);
        await client.query(
          "INSERT INTO refunds (order_id, provider_refund_id, amount_kopecks) VALUES ($1, $2, $3)",
          [orderId, providerRefundId, order.total_kopecks],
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
        [orderId, action.status],
      );
      if (cancel) await sendCancellationNotice(client, orderId, refund);
    }
    const { rows } = await client.query<Order>(`${orderView} WHERE o.id = $1`, [orderId]);
    return rows[0];
  });
}

ordersRouter.post("/:id/pay", requireRole("customer"), route(async (req, res) => {
  const payment = readPayment(req.body);
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user.id, { status: "paid", payment }));
}));

ordersRouter.post("/:id/cancel", requireRole("customer"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), req.auth!.user.id, { status: "cancelled" }));
}));

ordersRouter.post("/:id/deliver", requireRole("admin"), route(async (req, res) => {
  res.json(await changeOrder(uuid(req.params.id), null, { status: "delivered" }));
}));
