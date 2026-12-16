import { Router } from "express";
import { PoolClient } from "pg";
import { pool, withTransaction } from "../db";
import { requireAuth, loadRegion, requireCustomer, requireRoles, canViewAllOrders, AuthUser, Role } from "../auth";
import { parseDeliveryAddress, staffRegion } from "../region";
import { HttpError, badRequest, conflict, forbidden, idParam, intField, notFound } from "../errors";
import { charge, refund, validateCard } from "../payment-gateway";
import { MIN_PAYMENT_MINOR, Currency } from "../currency";
import { computePricing, normalizePromo } from "../pricing";
import { notifyCustomer } from "../notifications";
import { capturePayPalOrder, createPayPalOrder, refundPayPalCapture } from "../paypal-gateway";

export const ordersRouter = Router();
ordersRouter.use(requireAuth, loadRegion);

const ORDER_COLS = "id, user_id, status, total_kopecks, currency, created_at, paid_at, cancelled_at, delivered_at, picking_started_at, cancel_reason, subtotal_kopecks, discount_kopecks, promo_code, region, delivery_address";

async function withItems(orders: any[]) {
  if (!orders.length) return orders;
  const { rows } = await pool.query(
    `SELECT id, order_id, product_id, name, price_kopecks, quantity, refunded_quantity
     FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id`,
    [orders.map((o) => o.id)]
  );
  const { rows: sums } = await pool.query(
    `SELECT order_id, COALESCE(SUM(amount_kopecks), 0) AS paid
     FROM payments WHERE status = 'succeeded' AND order_id = ANY($1::bigint[]) GROUP BY order_id`,
    [orders.map((o) => o.id)]
  );
  const { rows: refs } = await pool.query(
    `SELECT order_id, COALESCE(SUM(amount_kopecks), 0) AS refunded
     FROM refunds WHERE order_id = ANY($1::bigint[]) GROUP BY order_id`,
    [orders.map((o) => o.id)]
  );
  return orders.map((o) => {
    const paid = Number(sums.find((r) => r.order_id === o.id)?.paid ?? 0);
    const refundedTotal = Number(refs.find((r) => r.order_id === o.id)?.refunded ?? 0);
    // paidKopecks — сумма успешных платежей; remainingKopecks — сколько ещё можно оплатить
    return {
      ...o,
      paidKopecks: paid,
      refundedKopecks: refundedTotal,
      remainingKopecks: o.status === "new" ? Math.max(o.total_kopecks - paid, 0) : 0,
      items: rows.filter((r) => r.order_id === o.id),
    };
  });
}

/**
 * Заказ с блокировкой строки. Владелец допускается всегда; чужой заказ — только ролям из staffRoles.
 * Покупателю чужой заказ не раскрываем (404), остальным ролям без права — 403.
 */
async function lockOrder(c: PoolClient, id: number, user: AuthUser, staffRoles: Role[] = []) {
  const { rows } = await c.query(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 FOR UPDATE`, [id]);
  const o = rows[0];
  if (!o) throw notFound("Заказ не найден");
  if (o.user_id !== user.id) {
    if (!staffRoles.includes(user.role)) {
      if (user.role === "customer") throw notFound("Заказ не найден");
      throw forbidden("Недостаточно прав для этой операции");
    }
    // Сотрудник работает только с заказами своего региона; чужой регион не раскрываем (404).
    if (!user.region || o.region !== user.region) throw notFound("Заказ не найден");
  }
  return o;
}

// Оформление заказа из корзины: списание остатков, очистка корзины.
ordersRouter.post("/", requireCustomer, async (req, res) => {
  const userId = req.user!.id;
  const promoCode = normalizePromo(req.body?.promoCode);
  const { address, region } = parseDeliveryAddress(req.body?.deliveryAddress);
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
      `INSERT INTO orders (user_id, status, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, currency, region, delivery_address)
       VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8) RETURNING ${ORDER_COLS}`,
      [userId, pricing.subtotal, pricing.discount, pricing.total, pricing.promoCode, currency, region, JSON.stringify(address)]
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
    vals.push(staffRegion(user)); // менеджер/админ — только заказы своего региона
    conds.push(`region = $${vals.length}`);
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
  const visible = o && (o.user_id === user.id || (canViewAllOrders(user.role) && !!user.region && o.region === user.region));
  if (!visible) throw notFound("Заказ не найден");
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

// Оплата заказа может быть частичной: несколько платежей, в том числе разными способами.
// amountKopecks — сумма этого платежа (по умолчанию весь остаток). Переплата запрещена.
// Заказ становится paid, когда сумма успешных платежей >= суммы заказа.
ordersRouter.post("/:id/pay", requireCustomer, async (req, res) => {
  const id = idParam(req.params.id);
  const attempt = parsePayment(req.body);
  const requested = req.body?.amountKopecks === undefined ? null : intField(req.body.amountKopecks, "amountKopecks", 1);

  const result = await withTransaction(async (c) => {
    // Блокировка заказа сериализует платежи по заказу: нет гонки платежей между собой и с отменой.
    const o = await lockOrder(c, id, req.user!);
    if (o.status === "paid") throw conflict("Заказ уже оплачен");
    if (o.status === "cancelled") throw conflict("Заказ отменён");
    if (o.status !== "new") throw conflict(`Заказ нельзя оплатить (статус: ${o.status})`);
    const min = MIN_PAYMENT_MINOR[o.currency as Currency];
    if (o.total_kopecks < min) {
      throw new HttpError(422, `Заказ нельзя оплатить: сумма меньше минимальной (${(min / 100).toFixed(2)} ${o.currency})`);
    }
    const { rows: sum } = await c.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
      [id]
    );
    const paidBefore = Number(sum[0].paid);
    const remaining = o.total_kopecks - paidBefore;
    const amount = requested ?? remaining;
    if (amount > remaining) {
      throw new HttpError(422, `Переплата запрещена: к оплате осталось ${remaining} (в минимальных единицах ${o.currency})`);
    }
    const r = await attempt.run(amount, o.currency, id);
    await c.query(
      `INSERT INTO payments (order_id, amount_kopecks, currency, status, gateway_ref, card_last4, method, payer_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, amount, o.currency, r.ok ? "succeeded" : "declined", r.reference ?? null, attempt.last4, attempt.method, attempt.payerEmail]
    );
    if (!r.ok) return { declined: r.reason ?? "Платёж отклонён" };
    if (paidBefore + amount >= o.total_kopecks) {
      const { rows } = await c.query(
        `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING ${ORDER_COLS}`,
        [id]
      );
      return { order: rows[0] };
    }
    return { order: o };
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

// Отмена заказа: возвращаются остатки и все успешные платежи (каждый — тем же провайдером).
// Доставленный и уже отменённый заказ отменить нельзя. Если возврат не прошёл — вся отмена откатывается.
/** Успешные платежи заказа с остатком, ещё не возвращённым (left > 0); новые платежи — первыми. */
async function refundablePayments(c: PoolClient, orderId: number, newestFirst = false) {
  const { rows } = await c.query(
    `SELECT p.id, p.method, p.gateway_ref, p.currency,
            (p.amount_kopecks - COALESCE((SELECT SUM(r.amount_kopecks) FROM refunds r WHERE r.payment_id = p.id), 0))::bigint AS "left"
     FROM payments p WHERE p.order_id = $1 AND p.status = 'succeeded'
     ORDER BY p.id ${newestFirst ? "DESC" : "ASC"}`,
    [orderId]
  );
  return rows.filter((r) => r.left > 0);
}

/** Возврат суммы одним платежом через его провайдера; при отказе — исключение (откат транзакции). */
async function refundViaProvider(pay: any, amount: number, reason: string): Promise<string | undefined> {
  if (!pay.gateway_ref) throw new HttpError(500, "Нет ссылки шлюза для возврата платежа " + pay.id);
  if (pay.method === "paypal") {
    const r = await refundPayPalCapture(pay.gateway_ref, amount, pay.currency, reason);
    if (r.status !== "COMPLETED") throw new HttpError(502, r.reason ?? "PayPal отклонил возврат");
    return r.refundId;
  }
  const r = await refund(pay.gateway_ref, amount, pay.currency, reason);
  if (!r.ok) throw new HttpError(502, r.reason ?? "Шлюз отклонил возврат");
  return r.reference;
}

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
    throw badRequest("Нужно указать причину (reason, 1–500 символов)");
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

    // Возвращаем все успешные платежи (заказ может быть оплачен частично или частями разными способами),
    // каждый — тем же провайдером и в той же валюте, которыми он был проведён.
    let refundedKopecks = 0;
    // К возврату по каждому платежу — его остаток (платёж мог быть уже частично возвращён).
    const pays = await refundablePayments(c, id);
    for (const pay of pays) {
      const left: number = pay.left;
      const ref = await refundViaProvider(pay, left, reason);
      await c.query(
        `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, gateway_ref, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, pay.id, pay.method, left, pay.currency, ref ?? null, reason]
      );
      refundedKopecks += left;
    }

    const { rows: items } = await c.query(
      "SELECT product_id, quantity - refunded_quantity AS quantity FROM order_items WHERE order_id = $1 ORDER BY product_id",
      [id]
    );
    for (const it of items) {
      if (it.quantity > 0) await c.query("UPDATE products SET stock = stock + $1 WHERE id = $2", [it.quantity, it.product_id]);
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
    ? `Заказ №${id} отменён. Причина: ${reason}. Возвращено ${(refunded / 100).toFixed(2)} ${currency} (все успешные платежи, теми же способами оплаты).`
    : `Заказ №${id} отменён. Причина: ${reason}.`;
  notifyCustomer(email, `Заказ №${id} отменён`, text).catch((e) => console.error("notify failed", e));

  res.json({ ...(await withItems([order]))[0], refundedKopecks: refunded });
});

// Возврат денег за часть позиций без отмены заказа (менеджер/админ своего региона).
// Тело: { reason, items: [{ itemId, quantity }] }, itemId — id позиции заказа (items[].id).
// Сумма = доля скидочной суммы заказа, соответствующая возвращаемым позициям. Считается накопительно:
//   target(k) = floor(k * total / subtotal), k — стоимость всех возвращённых позиций без скидки;
//   возврат = target(после) - target(до). Так сумма всех возвратов никогда не превысит оплаченное,
//   а возврат всех позиций даёт ровно сумму заказа (без накопления ошибок округления).
// Возвращённые позиции возвращаются на склад. Сумма распределяется по платежам (новые — первыми).
ordersRouter.post("/:id/refund", requireRoles("manager", "admin"), async (req, res) => {
  const id = idParam(req.params.id);
  const reason = reasonField(req.body?.reason);
  const reqItems = req.body?.items;
  if (!Array.isArray(reqItems) || !reqItems.length || reqItems.length > 100) {
    throw badRequest("items: непустой массив [{itemId, quantity}]");
  }
  const wanted = new Map<number, number>();
  for (const it of reqItems) {
    const itemId = intField(it?.itemId, "itemId", 1);
    const qty = intField(it?.quantity, "quantity", 1);
    if (wanted.has(itemId)) throw badRequest(`Позиция ${itemId} указана дважды`);
    wanted.set(itemId, qty);
  }

  const out = await withTransaction(async (c) => {
    const o = await lockOrder(c, id, req.user!, ["manager", "admin"]);
    if (o.status !== "paid" && o.status !== "delivered") {
      throw conflict(`Вернуть деньги можно только за оплаченный или доставленный заказ (статус: ${o.status})`);
    }
    const { rows: items } = await c.query(
      `SELECT id, product_id, price_kopecks, quantity, refunded_quantity
       FROM order_items WHERE order_id = $1 ORDER BY id FOR UPDATE`,
      [id]
    );
    let cumBefore = 0n;
    let cumAfter = 0n;
    for (const it of items) {
      cumBefore += BigInt(it.price_kopecks) * BigInt(it.refunded_quantity);
      cumAfter += BigInt(it.price_kopecks) * BigInt(it.refunded_quantity + (wanted.get(it.id) ?? 0));
    }
    for (const [itemId, qty] of wanted) {
      const it = items.find((x: any) => x.id === itemId);
      if (!it) throw notFound(`Позиция ${itemId} не найдена в заказе`);
      if (qty > it.quantity - it.refunded_quantity) {
        throw new HttpError(422, `По позиции ${itemId} можно вернуть не более ${it.quantity - it.refunded_quantity} шт.`);
      }
    }
    const subtotal = BigInt(o.subtotal_kopecks);
    const total = BigInt(o.total_kopecks);
    if (subtotal === 0n) throw new HttpError(422, "Нечего возвращать: сумма заказа нулевая");
    const amount = Number((cumAfter * total) / subtotal - (cumBefore * total) / subtotal);
    if (amount <= 0) throw new HttpError(422, "Сумма возврата равна нулю");

    const { rows: agg } = await c.query(
      `SELECT
         (SELECT COALESCE(SUM(amount_kopecks), 0) FROM payments WHERE order_id = $1 AND status = 'succeeded')::bigint AS paid,
         (SELECT COALESCE(SUM(amount_kopecks), 0) FROM refunds WHERE order_id = $1)::bigint AS refunded`,
      [id]
    );
    if (agg[0].refunded + amount > agg[0].paid) {
      throw new HttpError(422, "Сумма возвратов не может превышать оплаченное по заказу");
    }

    const { rows: ret } = await c.query(
      `INSERT INTO order_returns (order_id, amount_kopecks, currency, reason, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, amount, o.currency, reason, req.user!.id]
    );
    const returnId: number = ret[0].id;
    for (const [itemId, qty] of wanted) {
      const it = items.find((x: any) => x.id === itemId);
      await c.query("INSERT INTO order_return_items (return_id, order_item_id, quantity) VALUES ($1, $2, $3)", [returnId, itemId, qty]);
      await c.query("UPDATE order_items SET refunded_quantity = refunded_quantity + $1 WHERE id = $2", [qty, itemId]);
      await c.query("UPDATE products SET stock = stock + $1 WHERE id = $2", [qty, it.product_id]);
    }

    // Распределение суммы по платежам: сначала самые новые.
    let rest = amount;
    const parts: { paymentId: number; method: string; amountKopecks: number; gatewayRef: string | null }[] = [];
    for (const pay of await refundablePayments(c, id, true)) {
      if (rest === 0) break;
      const part = Math.min(pay.left as number, rest);
      const ref = await refundViaProvider(pay, part, reason);
      await c.query(
        `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, gateway_ref, reason, return_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, pay.id, pay.method, part, pay.currency, ref ?? null, reason, returnId]
      );
      parts.push({ paymentId: pay.id, method: pay.method, amountKopecks: part, gatewayRef: ref ?? null });
      rest -= part;
    }
    if (rest !== 0) throw new HttpError(500, "Не удалось распределить возврат по платежам");

    const { rows: orderRows } = await c.query(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1`, [id]);
    const { rows: u } = await c.query("SELECT email FROM users WHERE id = $1", [o.user_id]);
    return { returnId, amount, currency: o.currency as string, parts, order: orderRows[0], email: u[0].email as string };
  });

  notifyCustomer(
    out.email,
    `Возврат по заказу №${id}`,
    `По заказу №${id} возвращено ${(out.amount / 100).toFixed(2)} ${out.currency}. Причина: ${reason}.`
  ).catch((e) => console.error("notify failed", e));

  res.status(201).json({
    returnId: out.returnId,
    amountKopecks: out.amount,
    currency: out.currency,
    refunds: out.parts,
    order: (await withItems([out.order]))[0],
  });
});
