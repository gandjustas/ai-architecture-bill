import { Router } from "express";
import { query, withTransaction } from "../db";
import { requireAuth } from "../auth";
import { getCart } from "./cart";
import { charge } from "../paymentGateway";
import * as paypal from "../paypalGateway";

export const ordersRouter = Router();

ordersRouter.use(requireAuth);

async function loadOrder(orderId: number) {
  const orderResult = await query(
    `SELECT o.id, o.user_id, o.status, o.total_cents, o.created_at,
            u.email AS user_email
     FROM orders o
     JOIN users u ON u.id = o.user_id
     WHERE o.id = $1`,
    [orderId]
  );
  if (orderResult.rowCount === 0) return null;
  const order = orderResult.rows[0];
  const items = await query(
    `SELECT product_id, product_name, price_cents, quantity
     FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [orderId]
  );
  return { ...order, items: items.rows };
}

// покупатель видит свои заказы, администратор — все
ordersRouter.get("/", async (req, res) => {
  const isAdmin = req.user!.role === "admin";
  const result = isAdmin
    ? await query(
        `SELECT o.id, o.user_id, o.status, o.total_cents, o.created_at, u.email AS user_email
         FROM orders o JOIN users u ON u.id = o.user_id
         ORDER BY o.id`
      )
    : await query(
        `SELECT id, user_id, status, total_cents, created_at
         FROM orders WHERE user_id = $1 ORDER BY id`,
        [req.user!.id]
      );
  res.json({ orders: result.rows });
});

ordersRouter.get("/:id", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  const order = await loadOrder(orderId);
  if (!order) {
    res.status(404).json({ error: "order not found" });
    return;
  }
  if (order.user_id !== req.user!.id && req.user!.role !== "admin") {
    res.status(403).json({ error: "access denied" });
    return;
  }
  res.json({ order });
});

// оформление заказа из корзины со списанием остатков
ordersRouter.post("/", async (req, res) => {
  const userId = req.user!.id;
  try {
    const order = await withTransaction(async (client) => {
      const cart = await client.query(
        `SELECT ci.product_id, ci.quantity, p.name, p.price_cents, p.stock
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.user_id = $1
         ORDER BY ci.product_id
         FOR UPDATE OF ci`,
        [userId]
      );
      if (cart.rowCount === 0) {
        throw Object.assign(new Error("cart is empty"), { status: 400 });
      }

      let total = 0;
      const lines: { product_id: number; product_name: string; price_cents: number; quantity: number }[] = [];
      for (const row of cart.rows) {
        // блокируем строку товара и проверяем остаток
        const locked = await client.query(
          "SELECT stock FROM products WHERE id = $1 FOR UPDATE",
          [row.product_id]
        );
        if (locked.rowCount === 0) {
          throw Object.assign(new Error(`product ${row.product_id} not found`), { status: 404 });
        }
        if (locked.rows[0].stock < row.quantity) {
          throw Object.assign(
            new Error(`not enough stock for "${row.name}": available ${locked.rows[0].stock}`),
            { status: 409 }
          );
        }
        total += row.price_cents * row.quantity;
        lines.push({
          product_id: row.product_id,
          product_name: row.name,
          price_cents: row.price_cents,
          quantity: row.quantity,
        });
      }

      const orderResult = await client.query(
        `INSERT INTO orders (user_id, total_cents) VALUES ($1, $2)
         RETURNING id, user_id, status, total_cents, created_at`,
        [userId, total]
      );
      const orderRow = orderResult.rows[0];

      for (const line of lines) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, product_name, price_cents, quantity)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderRow.id, line.product_id, line.product_name, line.price_cents, line.quantity]
        );
        await client.query("UPDATE products SET stock = stock - $2 WHERE id = $1", [
          line.product_id,
          line.quantity,
        ]);
      }

      await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
      return orderRow;
    });

    res.status(201).json({ order: await loadOrder(order.id) });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});

// оплата заказа: картой или через PayPal (шлюзы-заглушки), способ выбирает покупатель
ordersRouter.post("/:id/pay", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  const { method, card_number, paypal_email } = req.body ?? {};
  const paymentMethod = method === undefined ? "card" : method;
  if (paymentMethod !== "card" && paymentMethod !== "paypal") {
    res.status(400).json({ error: "method must be 'card' or 'paypal'" });
    return;
  }
  if (paymentMethod === "card" && card_number !== undefined && typeof card_number !== "string") {
    res.status(400).json({ error: "card_number must be a string" });
    return;
  }
  if (paymentMethod === "paypal" && (typeof paypal_email !== "string" || paypal_email.trim() === "")) {
    res.status(400).json({ error: "paypal_email is required for paypal payment" });
    return;
  }

  const orderResult = await query("SELECT id, user_id, status, total_cents FROM orders WHERE id = $1", [
    orderId,
  ]);
  if (orderResult.rowCount === 0) {
    res.status(404).json({ error: "order not found" });
    return;
  }
  const order = orderResult.rows[0];
  if (order.user_id !== req.user!.id && req.user!.role !== "admin") {
    res.status(403).json({ error: "access denied" });
    return;
  }
  if (order.status !== "awaiting_payment") {
    res.status(409).json({ error: `order cannot be paid in status "${order.status}"` });
    return;
  }

  let success = false;
  let gatewayRef: string | null = null;
  let declineReason: string | undefined;

  if (paymentMethod === "paypal") {
    // API PayPal: создание платежа, затем его выполнение (списание)
    const created = await paypal.createPayment({ orderId, amountCents: order.total_cents });
    const executed = await paypal.executePayment({
      paypalPaymentId: created.paypal_payment_id,
      paypalEmail: paypal_email,
    });
    success = executed.success;
    gatewayRef = executed.paypal_transaction_id ?? created.paypal_payment_id;
    declineReason = executed.decline_reason;
  } else {
    const result = await charge({
      orderId,
      amountCents: order.total_cents,
      cardNumber: card_number,
    });
    success = result.success;
    gatewayRef = result.gatewayRef ?? null;
    declineReason = result.declineReason;
  }

  await query(
    "INSERT INTO payments (order_id, amount_cents, method, status, gateway_ref) VALUES ($1, $2, $3, $4, $5)",
    [orderId, order.total_cents, paymentMethod, success ? "success" : "declined", gatewayRef]
  );

  if (!success) {
    res.status(402).json({ error: "payment declined", reason: declineReason, method: paymentMethod });
    return;
  }
  await query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
  res.json({
    order: await loadOrder(orderId),
    payment: { status: "success", method: paymentMethod, gateway_ref: gatewayRef },
  });
});

// отмена ещё не оплаченного заказа с возвратом остатков на склад
ordersRouter.post("/:id/cancel", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  try {
    await withTransaction(async (client) => {
      const locked = await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (locked.rowCount === 0) {
        throw Object.assign(new Error("order not found"), { status: 404 });
      }
      const row = locked.rows[0];
      if (row.user_id !== req.user!.id && req.user!.role !== "admin") {
        throw Object.assign(new Error("access denied"), { status: 403 });
      }
      if (row.status !== "awaiting_payment") {
        throw Object.assign(
          new Error(`order cannot be cancelled in status "${row.status}"`),
          { status: 409 }
        );
      }
      const items = await client.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [
        orderId,
      ]);
      for (const item of items.rows) {
        await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [
          item.product_id,
          item.quantity,
        ]);
      }
      const updated = await client.query(
        "UPDATE orders SET status = 'cancelled' WHERE id = $1 RETURNING *",
        [orderId]
      );
      return updated.rows[0];
    });
    res.json({ order: await loadOrder(orderId) });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});