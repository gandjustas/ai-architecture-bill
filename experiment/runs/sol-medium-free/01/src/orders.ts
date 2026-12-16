import { Router } from "express";
import { authenticate } from "./auth";
import { lockCart } from "./cart";
import { pool, transaction } from "./db";
import { HttpError, intField, invalid, requireRole, route, uuid } from "./http";
import { completePayment, Payment, PaymentMethod, readPayment } from "./payments";

type OrderStatus = "pending" | "paid" | "cancelled";
type OrderCompletion = { status: "cancelled" } | { status: "paid"; payment: Payment };

interface Order {
  id: string;
  user_id: string;
  status: OrderStatus;
  payment_method: PaymentMethod | null;
  total_kopecks: number;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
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
         o.payment_method, o.created_at, o.paid_at, o.cancelled_at,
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
      `SELECT p.id, p.stock, p.price_kopecks, c.quantity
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

async function finalizeOrder(userId: string, orderId: string, completion: OrderCompletion) {
  const target = completion.status;
  const paymentMethod = completion.status === "paid" ? completion.payment.method : null;
  return transaction(async (client) => {
    const { rows: matches } = await client.query<Pick<Order, "status" | "payment_method">>(
      "SELECT status, payment_method FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [orderId, userId],
    );
    const order = matches[0];
    if (!order) throw new HttpError(404, "order_not_found", "Order not found");
    if (order.status !== target) {
      if (order.status !== "pending") {
        throw new HttpError(409, "invalid_order_status", `Order is already ${order.status}`);
      }
      if (completion.status === "paid") completePayment(completion.payment);

      // Acquire inventory locks in the same UUID order as checkout.
      await client.query(
        `SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
          WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
        [orderId],
      );
      await client.query(
        `UPDATE products p
            SET reserved = p.reserved - i.quantity,
                stock = p.stock + CASE WHEN $2 = 'cancelled' THEN i.quantity ELSE 0 END
           FROM order_items i WHERE i.order_id = $1 AND i.product_id = p.id`,
        [orderId, target],
      );
      await client.query(
        `UPDATE orders SET status = $2,
                           payment_method = $3,
                           paid_at = CASE WHEN $2 = 'paid' THEN now() END,
                           cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() END
          WHERE id = $1`,
        [orderId, target, paymentMethod],
      );
    } else if (order.payment_method !== paymentMethod) {
      throw new HttpError(409, "payment_method_conflict", "Order was paid using another method");
    }
    const { rows } = await client.query<Order>(`${orderView} WHERE o.id = $1`, [orderId]);
    return rows[0];
  });
}

ordersRouter.post("/:id/pay", requireRole("customer"), route(async (req, res) => {
  const payment = readPayment(req.body);
  res.json(await finalizeOrder(req.auth!.user.id, uuid(req.params.id), { status: "paid", payment }));
}));

ordersRouter.post("/:id/cancel", requireRole("customer"), route(async (req, res) => {
  res.json(await finalizeOrder(req.auth!.user.id, uuid(req.params.id), { status: "cancelled" }));
}));
