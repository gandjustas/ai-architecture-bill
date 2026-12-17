import { Router } from "express";
import { query, withTransaction } from "../db";
import { requireAuth, requireAdmin } from "../auth";
import { MIN_PAYABLE_CENTS, Currency } from "../currencies";
import { getCart } from "./cart";
import { charge, refund } from "../paymentGateway";
import * as paypal from "../paypalGateway";
import { sendOrderCancellationNotice } from "../notifications";
import { PROMO_CODES, calculateDiscount } from "../pricing";

export const ordersRouter = Router();

ordersRouter.use(requireAuth);

async function loadOrder(orderId: number) {
  const orderResult = await query(
    `SELECT o.id, o.user_id, o.status, o.total_cents, o.currency, o.assembly_started,
            o.promo_code, o.discount_cents, o.delivery_region, o.shipping_address, o.created_at,
            u.email AS user_email
     FROM orders o
     JOIN users u ON u.id = o.user_id
     WHERE o.id = $1`,
    [orderId]
  );
  if (orderResult.rowCount === 0) return null;
  const order = orderResult.rows[0];
  const items = await query(
    `SELECT product_id, product_name, price_cents, quantity, refunded_quantity
     FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [orderId]
  );
  return { ...order, items: items.rows };
}

interface PaymentRow {
  id: number;
  amount_cents: number;
  method: string;
  currency: string;
  gateway_ref: string | null;
}

/**
 * Возврат суммы через того же провайдера, которым совершался платёж.
 * Бросает ошибку 502, если провайдер отказал.
 */
async function refundViaProvider(
  orderId: number,
  p: PaymentRow,
  amountCents: number
): Promise<string | null> {
  let result: { success: boolean; ref?: string; reason?: string };
  if (p.method === "paypal") {
    const r = await paypal.refundPayment({
      paypalTransactionId: p.gateway_ref ?? "",
      amountCents,
      currency: p.currency as Currency,
    });
    result = { success: r.success, ref: r.paypal_refund_id, reason: r.decline_reason };
  } else {
    const r = await refund({
      orderId,
      amountCents,
      currency: p.currency as Currency,
      gatewayRef: p.gateway_ref,
    });
    result = { success: r.success, ref: r.refundId, reason: r.declineReason };
  }
  if (!result.success) {
    throw Object.assign(new Error(`refund failed: ${result.reason ?? "unknown"}`), { status: 502 });
  }
  return result.ref ?? null;
}

// покупатель видит только свои заказы; администратор и менеджер видят заказы своего региона;
// поддержка с заказами не работает (смотрит платежи через /api/payments)
ordersRouter.get("/", async (req, res) => {
  const role = req.user!.role;
  if (role === "support") {
    res.status(403).json({ error: "support role has no access to orders; use /api/payments" });
    return;
  }
  const seeAll = role === "admin" || role === "manager";
  if (seeAll && !req.user!.region) {
    res.status(403).json({ error: "no region assigned" });
    return;
  }
  const result = seeAll
    ? await query(
        `SELECT o.id, o.user_id, o.status, o.total_cents, o.currency, o.assembly_started,
                o.promo_code, o.discount_cents, o.delivery_region, o.created_at, u.email AS user_email
         FROM orders o JOIN users u ON u.id = o.user_id
         WHERE o.delivery_region = $1
         ORDER BY o.id`,
        [req.user!.region]
      )
    : await query(
        `SELECT id, user_id, status, total_cents, currency, assembly_started, promo_code, discount_cents, delivery_region, created_at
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
  const role = req.user!.role;
  if (role === "support") {
    res.status(403).json({ error: "support role has no access to orders; use /api/payments" });
    return;
  }
  if (order.user_id === req.user!.id) {
    res.json({ order });
    return;
  }
  // чужой заказ видят админ/менеджер только из своего региона
  if ((role === "admin" || role === "manager") && req.user!.region && order.delivery_region === req.user!.region) {
    res.json({ order });
    return;
  }
  res.status(403).json({ error: "access denied" });
});

// оформление заказа из корзины со списанием остатков;
// из суммы вычитается скидка (пороговая или промокод, применяется большая)
ordersRouter.post("/", async (req, res) => {
  const userId = req.user!.id;

  // промокод валидируется до транзакции
  const promoCodeRaw = req.body?.promo_code;
  let promoCode: string | null = null;
  if (promoCodeRaw !== undefined) {
    if (typeof promoCodeRaw !== "string") {
      res.status(400).json({ error: "promo_code must be a string" });
      return;
    }
    const normalized = promoCodeRaw.trim().toUpperCase();
    if (normalized === "") {
      promoCode = null;
    } else if (PROMO_CODES[normalized] === undefined) {
      res.status(400).json({ error: `unknown promo code "${normalized}"` });
      return;
    } else {
      promoCode = normalized;
    }
  }

  // адрес доставки обязателен; регион доставки берётся из адреса
  const shippingAddress = req.body?.shipping_address;
  if (
    typeof shippingAddress !== "object" ||
    shippingAddress === null ||
    Array.isArray(shippingAddress) ||
    typeof shippingAddress.region !== "string" ||
    shippingAddress.region.trim() === ""
  ) {
    res.status(400).json({ error: "shipping_address with non-empty region is required" });
    return;
  }
  const deliveryRegion = shippingAddress.region.trim();

  try {
    const order = await withTransaction(async (client) => {
      const cart = await client.query(
        `SELECT ci.product_id, ci.quantity, p.name, p.price_cents, p.currency, p.stock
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

      // в одном заказе не может быть товаров в разных валютах
      const currencies = new Set(cart.rows.map((r: any) => r.currency));
      if (currencies.size > 1) {
        throw Object.assign(
          new Error("order cannot mix products in different currencies"),
          { status: 409 }
        );
      }
      const orderCurrency = cart.rows[0].currency;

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

      // скидка: пороговая (10% при сумме > 5000) или промокод (20%),
      // применяется большая; не более 50% суммы
      const discount = calculateDiscount(total, promoCode);

      const orderResult = await client.query(
        `INSERT INTO orders (user_id, total_cents, currency, promo_code, discount_cents, delivery_region, shipping_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, user_id, status, total_cents, currency, promo_code, discount_cents, delivery_region, created_at`,
        [userId, discount.total_cents, orderCurrency, discount.promo_code, discount.discount_cents, deliveryRegion, JSON.stringify(shippingAddress)]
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

// оплата заказа: картой или через PayPal (шлюзы-заглушки), способ выбирает покупатель.
// Заказ можно оплачивать частями несколькими платежами (в том числе разными способами);
// заказ считается оплаченным, когда сумма успешных платежей >= суммы заказа;
// переплата запрещена; amount_cents не указан — списывается остаток
ordersRouter.post("/:id/pay", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  const { method, card_number, paypal_email, amount_cents } = req.body ?? {};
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
  if (amount_cents !== undefined && (!Number.isInteger(amount_cents) || amount_cents <= 0)) {
    res.status(400).json({ error: "amount_cents must be a positive integer" });
    return;
  }

  const orderResult = await query("SELECT id, user_id, status, total_cents, currency FROM orders WHERE id = $1", [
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

  // бизнес-правило: заказ нельзя оплатить, если сумма меньше минимума
  // (100 RUB или эквивалент: 2 USD / 2 EUR); правило работает с суммой заказа после скидки
  const minPayable = MIN_PAYABLE_CENTS[order.currency as keyof typeof MIN_PAYABLE_CENTS];
  if (order.total_cents < minPayable) {
    res.status(422).json({
      error: `order total ${order.total_cents} ${order.currency} is below the minimum payable amount (${minPayable} ${order.currency} cents)`,
    });
    return;
  }

  // остаток к оплате: сумма заказа минус уже успешные платежи
  const paidResult = await query(
    "SELECT COALESCE(SUM(amount_cents), 0)::bigint AS paid FROM payments WHERE order_id = $1 AND status = 'success'",
    [orderId]
  );
  const alreadyPaid = Number(paidResult.rows[0].paid);
  const remaining = order.total_cents - alreadyPaid;
  if (remaining <= 0) {
    res.status(409).json({ error: "order is already fully paid" });
    return;
  }

  // переплата запрещена
  const payAmount = amount_cents === undefined ? remaining : amount_cents;
  if (payAmount > remaining) {
    res.status(400).json({
      error: `overpayment forbidden: remaining amount is ${remaining} ${order.currency} cents`,
      remaining_cents: remaining,
    });
    return;
  }

  let success = false;
  let gatewayRef: string | null = null;
  let declineReason: string | undefined;

  if (paymentMethod === "paypal") {
    // API PayPal: создание платежа, затем его выполнение (списание); в валюте заказа
    const created = await paypal.createPayment({
      orderId,
      amountCents: payAmount,
      currency: order.currency,
    });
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
      amountCents: payAmount,
      currency: order.currency,
      cardNumber: card_number,
    });
    success = result.success;
    gatewayRef = result.gatewayRef ?? null;
    declineReason = result.declineReason;
  }

  await query(
    "INSERT INTO payments (order_id, amount_cents, method, currency, status, gateway_ref) VALUES ($1, $2, $3, $4, $5, $6)",
    [orderId, payAmount, paymentMethod, order.currency, success ? "success" : "declined", gatewayRef]
  );

  if (!success) {
    res.status(402).json({ error: "payment declined", reason: declineReason, method: paymentMethod, amount_cents: payAmount });
    return;
  }

  // заказ считается оплаченным, когда успешных платежей накоплено не меньше суммы заказа
  const newPaid = alreadyPaid + payAmount;
  const fullyPaid = newPaid >= order.total_cents;
  if (fullyPaid) {
    await query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
  }
  res.json({
    order: await loadOrder(orderId),
    payment: { status: "success", method: paymentMethod, amount_cents: payAmount, gateway_ref: gatewayRef },
    paid_cents: newPaid,
    remaining_cents: fullyPaid ? 0 : order.total_cents - newPaid,
    fully_paid: fullyPaid,
  });
});

// админ отмечает заказ доставленным (только из статуса "paid")
ordersRouter.post("/:id/deliver", requireAdmin, async (req, res) => {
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
      if (row.status !== "paid") {
        throw Object.assign(
          new Error(`order cannot be delivered in status "${row.status}"`),
          { status: 409 }
        );
      }
      // админ работает только с заказами своего региона
      if (req.user!.region !== row.delivery_region) {
        throw Object.assign(new Error("order is in another region"), { status: 403 });
      }
      await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
    });
    res.json({ order: await loadOrder(orderId) });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});

// отметка «сборка начата»: выставляется администратором или менеджером.
// После начала сборки заказ (оплаченный или нет) отменить нельзя.
ordersRouter.post("/:id/start-assembly", async (req, res) => {
  const role = req.user!.role;
  if (role !== "admin" && role !== "manager") {
    res.status(403).json({ error: "only admin or manager can start order assembly" });
    return;
  }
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
      // сборку могут запускать админ/менеджер только своего региона
      if (!req.user!.region || req.user!.region !== row.delivery_region) {
        throw Object.assign(new Error("order is in another region"), { status: 403 });
      }
      if (row.status === "delivered" || row.status === "cancelled") {
        throw Object.assign(
          new Error(`assembly cannot be started for ${row.status} order`),
          { status: 409 }
        );
      }
      if (row.assembly_started) {
        throw Object.assign(new Error("assembly already started"), { status: 409 });
      }
      await client.query("UPDATE orders SET assembly_started = true WHERE id = $1", [orderId]);
    });
    res.json({ order: await loadOrder(orderId) });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});

// отмена заказа:
// - нельзя отменить доставленный, уже отменённый заказ и заказ, у которого началась сборка;
// - иначе: владелец или администратор, с обязательной причиной отмены;
// - paid/частично оплаченный: возврат ВСЕХ успешных платежей через их провайдеров (с причиной),
//   возврат остатков, уведомление покупателю (заглушка, с причиной)
ordersRouter.post("/:id/cancel", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  const reason = req.body?.reason;
  if (typeof reason !== "string" || reason.trim() === "") {
    res.status(400).json({ error: "cancellation reason is required" });
    return;
  }
  try {
    const result = await withTransaction(async (client) => {
      const locked = await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (locked.rowCount === 0) {
        throw Object.assign(new Error("order not found"), { status: 404 });
      }
      const row = locked.rows[0];
      // отменить чужой заказ может только администратор своего региона;
      // менеджер и поддержка — нет
      if (row.user_id !== req.user!.id && req.user!.role !== "admin") {
        throw Object.assign(new Error("access denied"), { status: 403 });
      }
      if (row.user_id !== req.user!.id && req.user!.region !== row.delivery_region) {
        throw Object.assign(new Error("order is in another region"), { status: 403 });
      }
      if (row.status === "delivered") {
        throw Object.assign(new Error("delivered order cannot be cancelled"), { status: 409 });
      }
      if (row.status === "cancelled") {
        throw Object.assign(new Error("order already cancelled"), { status: 409 });
      }
      if (row.assembly_started) {
        throw Object.assign(new Error("order cannot be cancelled: assembly already started"), { status: 409 });
      }

      // возврат остатков на склад
      const items = await client.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [
        orderId,
      ]);
      for (const item of items.rows) {
        await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [
          item.product_id,
          item.quantity,
        ]);
      }

      // возврат ВСЕХ успешных платежей через того же провайдера, которым платили
      const payments = await client.query(
        `SELECT id, amount_cents, method, currency, gateway_ref
         FROM payments
         WHERE order_id = $1 AND status = 'success'
         ORDER BY id`,
        [orderId]
      );
      const refundsList: { method: string; amount_cents: number; currency: string; gateway_ref: string | null; reason: string }[] = [];
      for (const p of payments.rows) {
        const ref = await refundViaProvider(orderId, p, p.amount_cents);
        await client.query(
          "INSERT INTO refunds (order_id, amount_cents, method, currency, status, gateway_ref, reason) VALUES ($1, $2, $3, $4, 'refunded', $5, $6)",
          [orderId, p.amount_cents, p.method, p.currency, ref, reason.trim()]
        );
        refundsList.push({ method: p.method, amount_cents: p.amount_cents, currency: p.currency, gateway_ref: ref, reason: reason.trim() });
      }

      await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
      return { userId: row.user_id, refunded: refundsList.length > 0, refunds: refundsList };
    });

    // уведомление покупателю (заглушка) — после успешной отмены
    const userResult = await query("SELECT email FROM users WHERE id = $1", [result.userId]);
    const email = userResult.rows[0]?.email ?? "unknown";
    const notification = await sendOrderCancellationNotice(result.userId, orderId, email, result.refunded, reason.trim());

    res.json({
      order: await loadOrder(orderId),
      refunds: result.refunds,
      notification,
    });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});

// возврат денег за часть позиций заказа БЕЗ отмены заказа.
// Доступен менеджеру или администратору своего региона.
// Сумма возврата считается по возвращаемым позициям с учётом скидки заказа
// (доля скидки распределяется пропорционально); по одному заказу возможно
// несколько возвратов, в сумме не больше оплаченного; возврат распределяется
// по успешным платежам; возвращённые позиции возвращаются на склад.
ordersRouter.post("/:id/refund-items", async (req, res) => {
  const role = req.user!.role;
  if (role !== "admin" && role !== "manager") {
    res.status(403).json({ error: "only admin or manager can refund order items" });
    return;
  }
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: "invalid order id" });
    return;
  }
  const { items, reason } = req.body ?? {};
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "items array with at least one item is required" });
    return;
  }
  for (const it of items) {
    if (
      !it ||
      !Number.isInteger(it.product_id) ||
      !Number.isInteger(it.quantity) ||
      it.quantity < 1
    ) {
      res.status(400).json({ error: "each item must have integer product_id and quantity >= 1" });
      return;
    }
  }
  try {
    const result = await withTransaction(async (client) => {
      const locked = await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (locked.rowCount === 0) {
        throw Object.assign(new Error("order not found"), { status: 404 });
      }
      const row = locked.rows[0];
      if (!req.user!.region || req.user!.region !== row.delivery_region) {
        throw Object.assign(new Error("order is in another region"), { status: 403 });
      }
      if (row.status === "cancelled") {
        throw Object.assign(new Error("cancelled order cannot be refunded"), { status: 409 });
      }

      // позиции заказа
      const orderItemsResult = await client.query(
        "SELECT product_id, product_name, price_cents, quantity, refunded_quantity FROM order_items WHERE order_id = $1",
        [orderId]
      );
      const byProduct = new Map<number, any>(orderItemsResult.rows.map((r: any) => [r.product_id, r]));

      // база до скидки и проверяемые количества
      let baseTotal = 0;
      for (const r of orderItemsResult.rows) baseTotal += r.price_cents * r.quantity;

      let returnedBase = 0;
      const normalized: { product_id: number; product_name: string; price_cents: number; quantity: number }[] = [];
      for (const it of items) {
        const oi = byProduct.get(it.product_id);
        if (!oi) {
          throw Object.assign(new Error(`product ${it.product_id} is not in this order`), { status: 400 });
        }
        if (oi.quantity - oi.refunded_quantity < it.quantity) {
          throw Object.assign(
            new Error(`quantity exceeds refundable quantity for product ${it.product_id}`),
            { status: 400 }
          );
        }
        returnedBase += oi.price_cents * it.quantity;
        normalized.push({
          product_id: it.product_id,
          product_name: oi.product_name,
          price_cents: oi.price_cents,
          quantity: it.quantity,
        });
      }

      // успешные платежи и сколько уже возвращено
      const payments = await client.query(
        `SELECT id, amount_cents, method, currency, gateway_ref, refunded_cents
         FROM payments
         WHERE order_id = $1 AND status = 'success'
         ORDER BY id`,
        [orderId]
      );
      if (payments.rowCount === 0) {
        throw Object.assign(new Error("order has no successful payments to refund"), { status: 409 });
      }
      let paidTotal = 0;
      let refundedTotal = 0;
      for (const p of payments.rows) {
        paidTotal += p.amount_cents;
        refundedTotal += p.refunded_cents;
      }
      const remaining = paidTotal - refundedTotal;

      // сумма возврата с учётом скидки заказа: скидка распределяется пропорционально
      const refundAmount = Math.floor((returnedBase * row.total_cents) / baseTotal);
      if (refundAmount > remaining) {
        throw Object.assign(
          new Error(`refund exceeds paid amount: refundable ${remaining}, requested ${refundAmount}`),
          { status: 409 }
        );
      }
      if (refundAmount <= 0) {
        throw Object.assign(new Error("refund amount is zero"), { status: 400 });
      }

      // распределение возврата по успешным платежам
      let left = refundAmount;
      const portions: { payment_id: number; amount_cents: number; method: string; gateway_ref: string | null }[] = [];
      for (const p of payments.rows) {
        if (left <= 0) break;
        const available = p.amount_cents - p.refunded_cents;
        const take = Math.min(available, left);
        if (take <= 0) continue;
        const ref = await refundViaProvider(orderId, p, take);
        await client.query("UPDATE payments SET refunded_cents = refunded_cents + $2 WHERE id = $1", [p.id, take]);
        portions.push({ payment_id: p.id, amount_cents: take, method: p.method, gateway_ref: ref });
        left -= take;
      }

      // запись возврата и его долей по платежам
      const refundInsert = await client.query(
        `INSERT INTO refunds (order_id, amount_cents, method, currency, status, gateway_ref, reason, kind)
         VALUES ($1, $2, NULL, $3, 'refunded', NULL, $4, 'items')
         RETURNING id`,
        [orderId, refundAmount, row.currency, typeof reason === "string" && reason.trim() !== "" ? reason.trim() : null]
      );
      const refundId = refundInsert.rows[0].id;
      for (const portion of portions) {
        await client.query(
          "INSERT INTO refund_portions (refund_id, payment_id, amount_cents, gateway_ref) VALUES ($1, $2, $3, $4)",
          [refundId, portion.payment_id, portion.amount_cents, portion.gateway_ref]
        );
      }

      // возвращённые позиции — на склад, и учитываем в позициях заказа
      for (const it of normalized) {
        await client.query("UPDATE products SET stock = stock + $2 WHERE id = $1", [it.product_id, it.quantity]);
        await client.query(
          "UPDATE order_items SET refunded_quantity = refunded_quantity + $2 WHERE order_id = $1 AND product_id = $3",
          [orderId, it.quantity, it.product_id]
        );
      }

      return { refundId, refundAmount, portions, items: normalized, reason };
    });

    res.json({
      order: await loadOrder(orderId),
      refund: {
        id: result.refundId,
        amount_cents: result.refundAmount,
        reason: typeof result.reason === "string" && result.reason.trim() !== "" ? result.reason.trim() : null,
        items: result.items,
        portions: result.portions,
      },
    });
  } catch (e: any) {
    const status = e.status ?? 500;
    res.status(status).json({ error: e.message ?? "internal error" });
  }
});