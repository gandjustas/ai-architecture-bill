import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireAdmin, requireBuyer, requireManager, AuthedRequest } from '../middleware/auth.js';
import { badRequest, notFound, forbidden, HttpError } from '../errors.js';
import { processCardPayment, processCardRefund } from '../payments.js';
import { minPaymentUnits, minPaymentMessage } from '../currencies.js';
import { normalizeCouponCode, isKnownCoupon, computeDiscount } from '../discount.js';
import { processPaypalPayment, processPaypalRefund } from '../paypal.js';
import { notifyBuyer } from '../notifications.js';
import { sameRegion, extractRegion } from '../regions.js';
import { distributeRefund, computeRefundAmount } from '../refunds.js';

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

async function getOrderWithItems(orderId: number) {
  const orderResult = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  if (!orderResult.rowCount) return null;
  const order = orderResult.rows[0];
  const itemsResult = await pool.query(
    `SELECT oi.id, oi.product_id, oi.quantity, oi.price_kopecks, p.name
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id = $1
      ORDER BY oi.id`,
    [orderId],
  );
  const paymentResult = await pool.query(
    'SELECT id, method, status, card_last4, provider_order_id, currency, amount_kopecks, created_at FROM payments WHERE order_id = $1 ORDER BY id',
    [orderId],
  );
  const refundResult = await pool.query('SELECT * FROM refunds WHERE order_id = $1 ORDER BY id', [orderId]);
  return {
    order,
    items: itemsResult.rows,
    payments: paymentResult.rows,
    refunds: refundResult.rows,
  };
}

/**
 * Создаёт возвраты по успешным платежам заказа (по одному возврату на платёж,
 * через того же провайдера, с указанной суммой). Позиции возвращаемого товара
 * записываются в refund_items (если переданы).
 */
async function refundPayments(
  client: any,
  orderId: number,
  payments: any[],
  amounts: number[],
  currency: string,
  reason: string | null,
  refundItems: { product_id: number; quantity: number }[] | null,
) {
  const refunds: any[] = [];
  for (let i = 0; i < payments.length; i++) {
    const payment = payments[i];
    const amount = amounts[i] ?? 0;
    if (amount <= 0) continue;
    let refundResult: { status: string; provider_refund_id: string };
    if (payment.method === 'paypal') {
      refundResult = await processPaypalRefund({
        provider_order_id: payment.provider_order_id,
        amount_kopecks: amount,
        currency_code: currency,
      });
    } else {
      refundResult = await processCardRefund({
        amount_kopecks: amount,
        card_last4: payment.card_last4,
        currency_code: currency,
      });
    }
    const refundInsert = await client.query(
      "INSERT INTO refunds (order_id, method, status, amount_kopecks, provider_refund_id, currency, reason) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
      [orderId, payment.method, refundResult.status, amount, refundResult.provider_refund_id, currency, reason],
    );
    refunds.push(refundInsert.rows[0]);
  }
  if (refundItems) {
    for (const item of refundItems) {
      await client.query(
        'INSERT INTO refund_items (order_id, product_id, quantity) VALUES ($1, $2, $3)',
        [orderId, item.product_id, item.quantity],
      );
    }
  }
  return refunds;
}

ordersRouter.post('/checkout', requireBuyer, async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const cartResult = await client.query(
      `SELECT ci.product_id, ci.quantity, p.price_kopecks, p.stock, p.currency
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = $1
        ORDER BY ci.id
        FOR UPDATE OF p`,
      [req.user!.id],
    );
    if (!cartResult.rowCount) throw badRequest('Корзина пуста');

    // Адрес доставки — покупатель указывает при оформлении; регион берётся из адреса
    const deliveryAddress = typeof req.body?.delivery_address === 'string' ? req.body.delivery_address.trim().replace(/\s+/g, ' ') : '';
    if (!deliveryAddress) throw badRequest('Укажите адрес доставки (delivery_address)');
    if (deliveryAddress.length > 256) throw badRequest('Адрес доставки слишком длинный');
    const deliveryRegion = extractRegion(deliveryAddress);
    if (!deliveryRegion) throw badRequest('Укажите регион в адресе доставки (например, "Москва, ул. Ленина 1")');

    // Промокод — покупатель вводит при оформлении
    const couponCode = normalizeCouponCode(req.body?.coupon_code);
    if (couponCode && !isKnownCoupon(couponCode)) {
      throw badRequest('Неизвестный промокод');
    }

    // В одном заказе нельзя смешивать товары в разных валютах
    const currencies = new Set(cartResult.rows.map((row) => row.currency));
    if (currencies.size > 1) {
      throw badRequest('Нельзя оформить заказ товарами разных валют');
    }
    const orderCurrency = cartResult.rows[0].currency;

    let total = 0;
    const items: { product_id: number; quantity: number; price_kopecks: number }[] = [];
    for (const row of cartResult.rows) {
      const qty = Number(row.quantity);
      const price = Number(row.price_kopecks);
      const stock = Number(row.stock);
      if (stock < qty) {
        throw badRequest(`Недостаточно остатка для товара id=${row.product_id} (доступно ${stock})`);
      }
      const update = await client.query(
        'UPDATE products SET stock = stock - $1, updated_at = now() WHERE id = $2 AND stock >= $1',
        [qty, row.product_id],
      );
      if (!update.rowCount) {
        throw badRequest(`Недостаточно остатка для товара id=${row.product_id}`);
      }
      total += price * qty;
      items.push({ product_id: Number(row.product_id), quantity: qty, price_kopecks: price });
    }

    // Скидка: RUB при сумме > 5000.00 + промокод SALE20 (большая, не складываются, ≤ 50%)
    const subtotal = total;
    const discount = computeDiscount(subtotal, orderCurrency, couponCode);
    const discountedTotal = subtotal - discount.kopecks;

    const orderResult = await client.query(
      `INSERT INTO orders (user_id, status, total_kopecks, subtotal_kopecks, discount_kopecks, discount_percent, coupon_code, currency, delivery_address, delivery_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [req.user!.id, discountedTotal, subtotal, discount.kopecks, discount.percent, discount.coupon_code, orderCurrency, deliveryAddress, deliveryRegion],
    );
    const order = orderResult.rows[0];

    for (const item of items) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)',
        [order.id, item.product_id, item.quantity, item.price_kopecks],
      );
    }

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);

    await client.query('COMMIT');

    const full = await getOrderWithItems(order.id);
    res.status(201).json(full);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

ordersRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    // Покупатель — только свои заказы; персонал — только заказы своего региона
    const isStaff = ['admin', 'manager', 'support'].includes(req.user!.role);
    const region = req.user!.region;
    let whereClause: string;
    let param: string | number;
    if (!isStaff) {
      whereClause = 'WHERE o.user_id = $1';
      param = req.user!.id;
    } else if (!region) {
      res.json({ orders: [] });
      return;
    } else {
      whereClause = 'WHERE lower(o.delivery_region) = lower($1)';
      param = region;
    }
    const result = await pool.query(
      `SELECT o.*, u.email AS user_email, u.name AS user_name,
              (SELECT COALESCE(SUM(oi.quantity * oi.price_kopecks), 0) FROM order_items oi WHERE oi.order_id = o.id) AS items_total
         FROM orders o
         JOIN users u ON u.id = o.user_id
        ${whereClause}
        ORDER BY o.id DESC`,
      [param],
    );
    res.json({ orders: result.rows });
  } catch (err) {
    next(err);
  }
});

ordersRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');
    const full = await getOrderWithItems(id);
    if (!full) throw notFound('Заказ не найден');
    const role = req.user!.role;
    const isOwner = full.order.user_id === req.user!.id;
    if (role === 'buyer') {
      if (!isOwner) throw forbidden('Нет доступа к этому заказу');
    } else if (!sameRegion(full.order.delivery_region, req.user!.region)) {
      // персонал видит заказы только своего региона
      throw forbidden('Нет доступа к этому заказу');
    }
    res.json(full);
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/:id/pay', requireBuyer, async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');

    const method = req.body?.method;
    if (method !== 'card' && method !== 'paypal') {
      throw badRequest('Укажите способ оплаты: method = card или paypal');
    }

    await client.query('BEGIN');
    const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
    if (!orderResult.rowCount) throw notFound('Заказ не найден');
    const order = orderResult.rows[0];
    if (order.user_id !== req.user!.id) throw forbidden('Нет доступа к этому заказу');
    if (order.status === 'delivered') throw new HttpError(409, 'Нельзя оплатить доставленный заказ');
    if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён');

    // Бизнес-правило: заказ нельзя оплатить, если сумма ниже минимальной
    if (Number(order.total_kopecks) < minPaymentUnits(order.currency)) {
      throw badRequest(minPaymentMessage(order.currency));
    }

    // Остаток к оплате = сумма заказа минус успешные платежи
    const paidResult = await client.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1",
      [id],
    );
    const paidSum = Number(paidResult.rows[0].paid);
    const total = Number(order.total_kopecks);
    const remaining = total - paidSum;

    if (remaining <= 0) throw new HttpError(409, 'Заказ уже оплачен');

    // amount_kopecks — необязательно; по умолчанию оплачиваем оставшуюся сумму
    const rawAmount = req.body?.amount_kopecks;
    let amount = remaining;
    if (rawAmount !== undefined && rawAmount !== null && rawAmount !== '') {
      const n = Number(rawAmount);
      if (!Number.isInteger(n) || n <= 0) {
        throw badRequest('Некорректная сумма платежа: должна быть положительным целым числом');
      }
      if (n > remaining) {
        throw badRequest('Сумма платежа превышает оставшуюся сумму заказа');
      }
      amount = n;
    }

    if (method === 'card') {
      const payment = await processCardPayment({
        card_number: req.body?.card_number,
        currency_code: order.currency,
      });
      await client.query(
        "INSERT INTO payments (order_id, method, status, card_last4, currency, amount_kopecks) VALUES ($1, 'card', $2, $3, $4, $5)",
        [id, payment.status, payment.card_last4, order.currency, amount],
      );
    } else {
      const owner = await client.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
      const payerEmail = owner.rows[0]?.email;
      if (!payerEmail) throw new HttpError(500, 'Не удалось определить плательщика заказа');
      const payment = await processPaypalPayment({
        amount_kopecks: amount,
        payer_email: payerEmail,
        currency_code: order.currency,
      });
      await client.query(
        "INSERT INTO payments (order_id, method, status, provider_order_id, currency, amount_kopecks) VALUES ($1, 'paypal', $2, $3, $4, $5)",
        [id, payment.status, payment.provider_order_id, order.currency, amount],
      );
    }

    const newPaidSum = paidSum + amount;
    const fullyPaid = newPaidSum >= total;
    await client.query(
      "UPDATE orders SET status = $1, paid_at = CASE WHEN $2 THEN now() ELSE paid_at END WHERE id = $3",
      [fullyPaid ? 'paid' : 'pending', fullyPaid && order.status !== 'paid', id],
    );
    await client.query('COMMIT');

    const updated = await getOrderWithItems(id);
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});
ordersRouter.post('/:id/cancel', async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');

    await client.query('BEGIN');
    const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
    if (!orderResult.rowCount) throw notFound('Заказ не найден');
    const order = orderResult.rows[0];
    // Владелец-покупатель может отменить свой заказ; менеджер и администратор — только своего региона
    const role = req.user!.role;
    const isOwner = order.user_id === req.user!.id;
    const isStaff = role === 'admin' || role === 'manager';
    const canCancel = (role === 'buyer' && isOwner) || (isStaff && sameRegion(order.delivery_region, req.user!.region));
    if (!canCancel) throw forbidden('Нет доступа к этому заказу');
    if (order.status === 'delivered') throw new HttpError(409, 'Нельзя отменить доставленный заказ');
    if (order.status === 'cancelled') throw new HttpError(409, 'Заказ уже отменён');
    // Сборка начата — заказ нельзя отменить (ни оплаченный, ни неоплаченный)
    if (order.assembly_started) throw new HttpError(409, 'Нельзя отменить заказ, сборка которого начата');

    // Кто отменяет, тот и указывает причину отмены (обязательно)
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) throw badRequest('Укажите причину отмены (reason)');

    // Склад: возвращаем только ещё не возвращённые части позиций (учитываем частичные возвраты)
    const refundedItemsResult = await client.query(
      'SELECT product_id, COALESCE(SUM(quantity), 0) AS q FROM refund_items WHERE order_id = $1 GROUP BY product_id',
      [id],
    );
    const refundedByProduct = new Map(refundedItemsResult.rows.map((r: any) => [Number(r.product_id), Number(r.q)]));
    const itemsResult = await client.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [id]);
    for (const item of itemsResult.rows) {
      const already = refundedByProduct.get(Number(item.product_id)) ?? 0;
      const remaining = Number(item.quantity) - already;
      if (remaining > 0) {
        await client.query('UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2', [
          remaining,
          Number(item.product_id),
        ]);
      }
    }

    // Возврат остатка: вычитаем уже возвращённые суммы (частичные возвраты)
    const alreadyRefundedResult = await client.query(
      'SELECT COALESCE(SUM(amount_kopecks), 0) AS total FROM refunds WHERE order_id = $1',
      [id],
    );
    const alreadyRefunded = Number(alreadyRefundedResult.rows[0].total);
    const paymentResult = await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [id]);
    const paidSum = paymentResult.rows.reduce((sum: number, p: any) => sum + Number(p.amount_kopecks ?? 0), 0);
    const cancellationAmount = paidSum - alreadyRefunded;
    const portions = distributeRefund(
      paymentResult.rows.map((p: any) => ({ ...p, amount_kopecks: Number(p.amount_kopecks ?? 0) })),
      cancellationAmount,
    );
    const refunds = await refundPayments(
      client,
      id,
      paymentResult.rows,
      portions,
      order.currency,
      reason,
      null,
    );

    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [id]);

    const owner = await client.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
    const ownerEmail = owner.rows[0]?.email;
    if (ownerEmail) {
      const totalRefunded = refunds.reduce((sum, r) => sum + Number(r.amount_kopecks), 0);
      const methods = [...new Set(refunds.map((r) => r.method))].join(', ');
      await notifyBuyer(
        {
          order_id: id,
          recipient_email: ownerEmail,
          type: refunds.length ? 'order_cancelled_refunded' : 'order_cancelled',
          message: refunds.length
            ? `Заказ #${id} отменён. Возврат средств ${(totalRefunded / 100).toFixed(2)} ${order.currency} (${methods}). Причина: ${reason}.`
            : `Заказ #${id} отменён. Причина: ${reason}.`,
        },
        client,
      );
    }

    await client.query('COMMIT');

    const full = await getOrderWithItems(id);
    res.json(full);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

ordersRouter.post('/:id/refund', requireManager, async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');

    await client.query('BEGIN');
    const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
    if (!orderResult.rowCount) throw notFound('Заказ не найден');
    const order = orderResult.rows[0];

    // персонал — только заказы своего региона
    if (!sameRegion(order.delivery_region, req.user!.region)) throw forbidden('Нет доступа к этому заказу');

    if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён — возврат уже произведён');

    // Позиции для возврата
    const bodyItems = req.body?.items;
    if (!Array.isArray(bodyItems) || bodyItems.length === 0) throw badRequest('Укажите позиции для возврата (items)');
    const requested = new Map<number, number>();
    for (const entry of bodyItems) {
      const productId = Number(entry?.product_id);
      const qty = Number(entry?.quantity);
      if (!Number.isInteger(productId) || productId <= 0) throw badRequest('Некорректный product_id в позиции возврата');
      if (!Number.isInteger(qty) || qty <= 0) throw badRequest('Количество позиции для возврата должно быть > 0');
      requested.set(productId, (requested.get(productId) ?? 0) + qty);
    }

    const itemsResult = await client.query(
      'SELECT product_id, quantity, price_kopecks FROM order_items WHERE order_id = $1',
      [id],
    );
    const orderItemsByProduct = new Map<number, any>();
    for (const row of itemsResult.rows) orderItemsByProduct.set(Number(row.product_id), row);

    const refundedItemsResult = await client.query(
      'SELECT product_id, COALESCE(SUM(quantity), 0) AS q FROM refund_items WHERE order_id = $1 GROUP BY product_id',
      [id],
    );
    const alreadyRefundedByProduct = new Map(refundedItemsResult.rows.map((r: any) => [Number(r.product_id), Number(r.q)]));

    // Валидация: позиции заказаны и ещё не возвращены
    let raw = 0;
    const refundItems: { product_id: number; quantity: number }[] = [];
    for (const [productId, qty] of requested) {
      const orderItem = orderItemsByProduct.get(productId);
      if (!orderItem) throw badRequest(`Товар id=${productId} не входит в заказ #${id}`);
      const already = alreadyRefundedByProduct.get(productId) ?? 0;
      const remaining = Number(orderItem.quantity) - already;
      if (qty > remaining) throw badRequest(`Возможно вернуть не больше ${remaining} шт. товара id=${productId} (позиция: ${orderItem.quantity}, уже возвращено: ${already})`);
      raw += Number(orderItem.price_kopecks) * qty;
      refundItems.push({ product_id: productId, quantity: qty });
    }

    // Сумма возврата с учётом скидки заказа
    const refundAmount = computeRefundAmount(raw, Number(order.subtotal_kopecks ?? 0), Number(order.discount_kopecks ?? 0));
    if (refundAmount <= 0) throw badRequest('Нечего возвращать');

    const alreadyRefundedResult = await client.query(
      'SELECT COALESCE(SUM(amount_kopecks), 0) AS total FROM refunds WHERE order_id = $1',
      [id],
    );
    const alreadyRefunded = Number(alreadyRefundedResult.rows[0].total);
    const paymentResult = await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [id]);
    const paidSum = paymentResult.rows.reduce((sum: number, p: any) => sum + Number(p.amount_kopecks ?? 0), 0);
    const remainingRefundable = paidSum - alreadyRefunded;
    if (refundAmount > remainingRefundable) {
      throw badRequest(`Сумма возврата (${refundAmount}) превышает оплаченную сумму заказа (${remainingRefundable})`);
    }

    // На склад возвращаются возвращённые позиции
    for (const item of refundItems) {
      await client.query('UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2', [
        item.quantity,
        item.product_id,
      ]);
    }

    // Распределение по успешным платежам
    const portions = distributeRefund(
      paymentResult.rows.map((p: any) => ({ ...p, amount_kopecks: Number(p.amount_kopecks ?? 0) })),
      refundAmount,
    );
    await refundPayments(client, id, paymentResult.rows, portions, order.currency, null, refundItems);

    await client.query('COMMIT');

    const full = await getOrderWithItems(id);
    res.json(full);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

ordersRouter.post('/:id/assemble', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      if (!orderResult.rowCount) throw notFound('Заказ не найден');
      const order = orderResult.rows[0];

      if (!sameRegion(order.delivery_region, req.user!.region)) throw forbidden('Нет доступа к этому заказу');

      if (order.assembly_started) throw new HttpError(409, 'Сборка уже начата');
      if (order.status === 'cancelled') throw new HttpError(409, 'Нельзя начать сборку отменённого заказа');
      if (order.status === 'delivered') throw new HttpError(409, 'Нельзя начать сборку доставленного заказа');
      if (order.status === 'pending') throw new HttpError(409, 'Сборку можно начать только для оплаченного заказа');

      await client.query('UPDATE orders SET assembly_started = TRUE WHERE id = $1', [id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    const full = await getOrderWithItems(id);
    res.json(full);
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/:id/deliver', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id заказа');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      if (!orderResult.rowCount) throw notFound('Заказ не найден');
      const order = orderResult.rows[0];

      if (!sameRegion(order.delivery_region, req.user!.region)) throw forbidden('Нет доступа к этому заказу');

      if (order.status === 'delivered') throw new HttpError(409, 'Заказ уже доставлен');
      if (order.status === 'cancelled') throw new HttpError(409, 'Нельзя отметить отменённый заказ как доставленный');
      if (order.status === 'pending') throw new HttpError(409, 'Доставленным можно отметить только оплаченный заказ');

      await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    const full = await getOrderWithItems(id);
    res.json(full);
  } catch (err) {
    next(err);
  }
});
