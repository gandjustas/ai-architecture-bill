import { Router } from "express";
import { PoolClient } from "pg";
import { pool, withTransaction } from "../db";
import { requireAuth, requireCustomer, requireRoles, canViewAllOrders, AuthUser, Role } from "../auth";
import { HttpError, badRequest, conflict, forbidden, idParam, notFound } from "../errors";
import { charge, refund, validateCard } from "../payment-gateway";
import { MIN_PAYMENT_MINOR, Currency } from "../currency";
import { computePricing, normalizePromo } from "../pricing";
import { notifyCustomer } from "../notifications";
import { capturePayPalOrder, createPayPalOrder, refundPayPalCapture } from "../paypal-gateway";

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

const ORDER_COLS = "id, user_id, status, total_kopecks, currency, created_at, paid_at, cancelled_at, delivered_at, picking_started_at, cancel_reason, subtotal_kopecks, discount_kopecks, promo_code";

async function withItems(orders: any[]) {
  if (!orders.length) return orders;
  const { rows } = await pool.query(
    `SELECT order_id, product_id, name, price_kopecks, quantity
     FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id`,
    [orders.map((o) => o.id)]
  );
  return orders.map((o) => ({ ...o, items: rows.filter((r) => r.order_id === o.id) }));
}

/**
 * Заказ с блокировкой строки. Владелец допускается всегда; чужой заказ — только ролям из staffRoles.
 * Покупателю чужой заказ не раскрываем (404), остальным ролям без права — 403.
 */
async function lockOrder(c: PoolClient, id: number, user: AuthUser, staffRoles: Role[] = []) {
  const { rows } = await c.query(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 FOR UPDATE`, [id]);
  const o = rows[0];
  if (!o) throw notFound("Заказ не найден");
  if (o.user_id !== user.id && !staffRoles.includes(user.role)) {
    if (user.role === "customer") throw notFound("Заказ не найден");
    throw forbidden("Недостаточно прав для этой операции");
  }
  return o;
}

// Оформление заказа из корзины: списание остатков, очистка корзины.
ordersRouter.post("/", requireCustomer, async (req, res) => {
  const userId = req.user!.id;
  const promoCode = normalizePromo(req.body?.promoCode);
  const order = await withTransaction(async (c) => {
    // Блокируем товары в порядке id — исключает взаимные блокировки и гонки по остаткам.
    const { rows: lines } = await c.query(
      `SELECT p.id, p.name, p.price_kopecks, p.currency, p.stock, p.active, ci.quantity
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [userId]
    );
    if (!lines.length) throw badRequest("Корзина пуста");
    for (const l of lines) {
      if (!l.active) throw conflict(`Товар «${l.name}» снят с продажи`);
      if (l.stock < l.quantity) throw conflict(`Товара «${l.name}» на складе только ${l.stock} шт.`);
    }
    if (new Set(lines.map((l: any) => l.currency)).size > 1) {
      throw conflict("В корзине товары в разных валютах; оставьте товары одной валюты");
    }
    const currency = lines[0].currency;
    const subtotal = lines.reduce((s: number, l: any) => s + l.price_kopecks * l.quantity, 0);
    const pricing = computePricing(subtotal, currency as Currency, promoCode);
    const { rows } = await c.query(
      `INSERT INTO orders (user_id, status, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, currency)
       VALUES ($1, 'new', $2, $3, $4, $5, $6) RETURNING ${ORDER_COLS}`,
      [userId, pricing.subtotal, pricing.discount, pricing.total, pricing.promoCode, currency]
    );
    const o = rows[0];
    for (const l of lines) {
      await c.query("UPDATE products SET stock = stock - $1 WHERE id = $2", [l.quantity, l.id]);
      await c.query(
        `INSERT INTO order_items (order_id, product_id, name, price_kopecks, quantity) VALUES ($1, $2, $3, $4, $5)`,
        [o.id, l.id, l.name, l.price_kopecks, l.quantity]
      );
    }
    await c.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    return o;
  });
  res.status(201).json((await withItems([order]))[0]);
});

// Покупатель — свои заказы, менеджер и администратор — все (опционально ?userId=, ?status=). Поддержке заказы недоступны.
ordersRouter.get("/", requireRoles("customer", "manager", "admin"), async (req, res) => {
  const user = req.user!;
  const conds: string[] = [];
  const vals: unknown[] = [];
  if (canViewAllOrders(user.role)) {
    if (req.query.userId !== undefined) {
      vals.push(idParam(req.query.userId));
      conds.push(`user_id = $${vals.length}`);
    }
  } else {
    vals.push(user.id);
    conds.push(`user_id = $${vals.length}`);
  }
  if (req.query.status !== undefined) {
    if (!["new", "paid", "delivered", "cancelled"].includes(String(req.query.status))) throw badRequest("Неизвестный статус");
    vals.push(String(req.query.status));
    conds.push(`status = $${vals.length}`);
  }
  const { rows } = await pool.query(
    `SELECT ${ORDER_COLS} FROM orders ${conds.length ? "WHERE " + conds.join(" AND ") : ""} ORDER BY id DESC`,
    vals
  );
  res.json(await withItems(rows));
});

ordersRouter.get("/:id", requireRoles("customer", "manager", "admin"), async (req, res) => {
  const user = req.user!;
  const { rows } = await pool.query(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1`, [idParam(req.params.id)]);
  const o = rows[0];
  if (!o || (!canViewAllOrders(user.role) && o.user_id !== user.id)) throw notFound("Заказ не найден");
  res.json((await withItems([o]))[0]);
});

// Оплата заказа. Способ выбирает покупатель: method = "card" (по умолчанию) или "paypal".
//  card:   { method: "card", card: { number, expMonth, expYear, cvc } }
//  paypal: { method: "paypal", paypal: { payerEmail } }
// Данные карты не сохраняются (только последние 4 цифры).
interface PaymentAttempt {
  method: "card" | "paypal";
  last4: string | null;
  payerEmail: string | null;
  run: (amountKopecks: number, currency: string, orderId: number) => Promise<{ ok: boolean; reference?: string; reason?: string }>;
}

function parsePayment(body: any): PaymentAttempt {
  const method = body?.method ?? "card";
  if (method === "card") {
    const card = body?.card ?? {};
    const cardData = {
      number: typeof card.number === "string" ? card.number.replace(/[\s-]/g, "") : "",
      expMonth: Number(card.expMonth),
      expYear: Number(card.expYear),
      cvc: typeof card.cvc === "string" ? card.cvc : "",
    };
    const err = validateCard(cardData);
    if (err) throw badRequest(err);
    return {
      method,
      last4: cardData.number.slice(-4),
      payerEmail: null,
      run: (amount, currency) => charge(cardData, amount, currency),
    };
  }
  if (method === "paypal") {
    const email = body?.paypal?.payerEmail;
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw badRequest("Нужен paypal.payerEmail");
    }
    return {
      method,
      last4: null,
      payerEmail: email,
      // Двухшаговый протокол PayPal: создание заказа, затем capture.
      run: async (amount, currency, orderId) => {
        const pp = await createPayPalOrder(amount, currency, String(orderId));
        const cap = await capturePayPalOrder(pp.id, email);
        return cap.status === "COMPLETED"
          ? { ok: true, reference: cap.captureId }
          : { ok: false, reason: cap.reason };
      },
    };
  }
  throw badRequest("Неизвестный способ оплаты (card | paypal)");
}

ordersRouter.post("/:id/pay", requireCustomer, async (req, res) => {
  const id = idParam(req.params.id);
  const attempt = parsePayment(req.body);

  const result = await withTransaction(async (c) => {
    // Блокировка заказа защищает от двойной оплаты и от гонки оплаты с отменой.
    const o = await lockOrder(c, id, req.user!);
    if (o.status === "paid") throw conflict("Заказ уже оплачен");
    if (o.status === "cancelled") throw conflict("Заказ отменён");
    const min = MIN_PAYMENT_MINOR[o.currency as Currency];
    if (o.total_kopecks < min) {
      throw new HttpError(422, `Заказ нельзя оплатить: сумма меньше минимальной (${(min / 100).toFixed(2)} ${o.currency})`);
    }
    const r = await attempt.run(o.total_kopecks, o.currency, id);
    await c.query(
      `INSERT INTO payments (order_id, amount_kopecks, currency, status, gateway_ref, card_last4, method, payer_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, o.total_kopecks, o.currency, r.ok ? "succeeded" : "declined", r.reference ?? null, attempt.last4, attempt.method, attempt.payerEmail]
    );
    if (!r.ok) return { declined: r.reason ?? "Платёж отклонён" };
    const { rows } = await c.query(
      `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [id]
    );
    return { order: rows[0] };
  });
  if ("declined" in result) return res.status(402).json({ error: result.declined });
  res.json((await withItems([result.order]))[0]);
});

// Менеджер или администратор отмечает оплаченный заказ доставленным; после этого отмена невозможна.
ordersRouter.post("/:id/deliver", requireRoles("manager", "admin"), async (req, res) => {
  const id = idParam(req.params.id);
  const order = await withTransaction(async (c) => {
    const o = await lockOrder(c, id, req.user!, ["manager", "admin"]);
    if (o.status !== "paid") throw conflict(`Доставить можно только оплаченный заказ (сейчас: ${o.status})`);
    const { rows } = await c.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [id]
    );
    return rows[0];
  });
  res.json((await withItems([order]))[0]);
});

// Отмена заказа: new — просто возврат остатков; paid — ещё и возврат денег тем же провайдером.
// Доставленный и уже отменённый заказ отменить нельзя. Если возврат не прошёл — вся отмена откатывается.
// Начало сборки: после него заказ нельзя отменить (ни оплаченный, ни неоплаченный).
ordersRouter.post("/:id/start-picking", requireRoles("manager", "admin"), async (req, res) => {
  const id = idParam(req.params.id);
  const order = await withTransaction(async (c) => {
    const o = await lockOrder(c, id, req.user!, ["manager", "admin"]);
    if (o.status === "cancelled" || o.status === "delivered") throw conflict(`Сборка невозможна (статус: ${o.status})`);
    if (o.picking_started_at) throw conflict("Сборка уже начата");
    const { rows } = await c.query(
      `UPDATE orders SET picking_started_at = now() WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [id]
    );
    return rows[0];
  });
  res.json((await withItems([order]))[0]);
});

function reasonField(v: unknown): string {
  if (typeof v !== "string" || !v.trim() || v.trim().length > 500) {
    throw badRequest("Нужно указать причину отмены (reason, 1–500 символов)");
  }
  return v.trim();
}

// Отменяет владелец (покупатель) своего заказа или администратор — любой. Менеджер и поддержка отменять не могут.
ordersRouter.post("/:id/cancel", requireRoles("customer", "admin"), async (req, res) => {
  const id = idParam(req.params.id);
  const reason = reasonField(req.body?.reason);
  const { order, refunded, currency, email } = await withTransaction(async (c) => {
    const o = await lockOrder(c, id, req.user!, ["admin"]);
    if (o.status === "delivered") throw conflict("Доставленный заказ отменить нельзя");
    if (o.status === "cancelled") throw conflict("Заказ уже отменён");
    // Как только сборка начата, отменить нельзя ни оплаченный, ни неоплаченный заказ.
    if (o.picking_started_at) throw conflict("Сборка заказа уже начата — отменить заказ нельзя");

    let refundedKopecks = 0;
    if (o.status === "paid") {
      const { rows: pays } = await c.query(
        `SELECT id, method, gateway_ref FROM payments
         WHERE order_id = $1 AND status = 'succeeded' ORDER BY id DESC LIMIT 1`,
        [id]
      );
      const pay = pays[0];
      if (!pay || !pay.gateway_ref) throw new HttpError(500, "Не найден платёж для возврата");
      let ref: string | undefined;
      if (pay.method === "paypal") {
        const r = await refundPayPalCapture(pay.gateway_ref, o.total_kopecks, o.currency, reason);
        if (r.status !== "COMPLETED") throw new HttpError(502, r.reason ?? "PayPal отклонил возврат");
        ref = r.refundId;
      } else {
        const r = await refund(pay.gateway_ref, o.total_kopecks, o.currency, reason);
        if (!r.ok) throw new HttpError(502, r.reason ?? "Шлюз отклонил возврат");
        ref = r.reference;
      }
      await c.query(
        `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, gateway_ref, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, pay.id, pay.method, o.total_kopecks, o.currency, ref ?? null, reason]
      );
      refundedKopecks = o.total_kopecks;
    }

    const { rows: items } = await c.query(
      "SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id",
      [id]
    );
    for (const it of items) {
      await c.query("UPDATE products SET stock = stock + $1 WHERE id = $2", [it.quantity, it.product_id]);
    }
    const { rows } = await c.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3
       WHERE id = $1 RETURNING ${ORDER_COLS}`,
      [id, reason, req.user!.id]
    );
    const { rows: u } = await c.query("SELECT email FROM users WHERE id = $1", [o.user_id]);
    return { order: rows[0], refunded: refundedKopecks, currency: o.currency as string, email: u[0].email as string };
  });

  // Уведомление после коммита; сбой отправки не отменяет уже выполненную отмену.
  const text = refunded
    ? `Заказ №${id} отменён. Причина: ${reason}. Возврат ${(refunded / 100).toFixed(2)} ${currency} отправлен на ваш способ оплаты.`
    : `Заказ №${id} отменён. Причина: ${reason}.`;
  notifyCustomer(email, `Заказ №${id} отменён`, text).catch((e) => console.error("notify failed", e));

  res.json({ ...(await withItems([order]))[0], refundedKopecks: refunded });
});
