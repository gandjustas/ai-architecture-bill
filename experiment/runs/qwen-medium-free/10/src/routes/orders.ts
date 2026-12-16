import { Router } from 'express';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { authenticate, currentUser, requireRole } from '../middleware/auth';
import { sendOrderCancelledNotification } from '../notifications/notifier';
import { chargeCard, refundCard, validateCardNumber } from '../payments/gateway';
import * as paypal from '../payments/paypal';
import {
  AuthUser,
  Currency,
  OrderItemRow,
  OrderRow,
  RefundRequestRow,
  RefundRow,
  Role,
} from '../types';
import { asId, asInt, asString } from '../validate';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

async function getOrderItems(orderId: number): Promise<OrderItemRow[]> {
  const { rows } = await pool.query<OrderItemRow>(
    'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
    [orderId]
  );
  return rows;
}

async function lockOrder(
  client: PoolClient,
  orderId: number,
  user: AuthUser,
  allowedRoles: Role[] = ['admin']
): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
    [orderId]
  );
  const order = rows[0];
  if (!order) {
    throw new ApiError(404, 'Заказ не найден');
  }
  const staffAllowed =
    allowedRoles.includes(user.role) &&
    order.region !== null &&
    order.region === user.region;
  if (order.user_id !== user.id && !staffAllowed) {
    throw new ApiError(404, 'Заказ не найден');
  }
  return order;
}

const MIN_PAYABLE_AMOUNT_KOPECKS: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

// Эквивалент 5000 RUB по тому же курсу, что и в правиле минимальной суммы (100 RUB = 2 USD/EUR)
const LARGE_ORDER_THRESHOLD_KOPECKS: Record<Currency, number> = {
  RUB: 500_000,
  USD: 10_000,
  EUR: 10_000,
};

const PROMO_DISCOUNT_PERCENT: Record<string, number> = {
  SALE20: 20,
};

const MAX_DISCOUNT_PERCENT = 50;

function assertPayable(order: OrderRow): void {
  if (order.status === 'paid') {
    throw new ApiError(409, 'Заказ уже оплачен');
  }
  if (order.status === 'cancelled') {
    throw new ApiError(409, 'Отменённый заказ нельзя оплатить');
  }
  if (order.status === 'delivered') {
    throw new ApiError(409, 'Доставленный заказ нельзя оплатить');
  }
  const min = MIN_PAYABLE_AMOUNT_KOPECKS[order.currency];
  if (order.total_kopecks < min) {
    throw new ApiError(
      409,
      `Заказ нельзя оплатить: сумма меньше минимальной (${min / 100} ${order.currency})`
    );
  }
}

async function getPaymentSums(
  client: PoolClient,
  orderId: number
): Promise<{ paidKopecks: number; pendingKopecks: number }> {
  const { rows } = await client.query<{ paid: number; pending: number }>(
    `SELECT
       COALESCE(SUM(amount_kopecks) FILTER (WHERE status = 'succeeded'), 0)::bigint AS paid,
       COALESCE(SUM(amount_kopecks) FILTER (WHERE status = 'pending_approval'), 0)::bigint AS pending
     FROM payments
     WHERE order_id = $1`,
    [orderId]
  );
  return { paidKopecks: rows[0].paid, pendingKopecks: rows[0].pending };
}

async function getRefundedTotal(client: PoolClient, orderId: number): Promise<number> {
  const { rows } = await client.query<{ refunded: number }>(
    'SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS refunded FROM refunds WHERE order_id = $1',
    [orderId]
  );
  return rows[0].refunded;
}

async function refundAcrossPayments(
  client: PoolClient,
  order: OrderRow,
  amountKopecks: number,
  reason: string,
  refundRequestId: number
): Promise<RefundRow[]> {
  const { rows: payments } = await client.query(
    `SELECT p.*, COALESCE(r.refunded, 0)::bigint AS refunded_kopecks
     FROM payments p
     LEFT JOIN (
       SELECT payment_id, SUM(amount_kopecks) AS refunded
       FROM refunds
       WHERE order_id = $1
       GROUP BY payment_id
     ) r ON r.payment_id = p.id
     WHERE p.order_id = $1 AND p.status = 'succeeded'
     ORDER BY p.id`,
    [order.id]
  );

  let left = amountKopecks;
  const refunds: RefundRow[] = [];
  for (const payment of payments) {
    if (left === 0) break;
    const capacity = payment.amount_kopecks - payment.refunded_kopecks;
    if (capacity <= 0) continue;
    const portion = Math.min(left, capacity);

    const outcome =
      payment.method === 'paypal'
        ? await paypal.refundPayment({
            paypalPaymentId: payment.provider_payment_id,
            amountKopecks: portion,
            currency: payment.currency,
            reason,
          })
        : await refundCard({
            gatewayReference: payment.gateway_reference,
            amountKopecks: portion,
            currency: payment.currency,
            reason,
          });
    if (outcome.status === 'failed') {
      throw new ApiError(502, 'Платёжный провайдер отклонил возврат, операция отменена');
    }
    const providerRefundId =
      'refundId' in outcome ? outcome.refundId : outcome.refundReference;
    const { rows: refundRows } = await client.query<RefundRow>(
      `INSERT INTO refunds (order_id, payment_id, refund_request_id, amount_kopecks, currency, status, provider_refund_id, reason)
       VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7)
       RETURNING *`,
      [order.id, payment.id, refundRequestId, portion, payment.currency, providerRefundId, reason]
    );
    refunds.push(refundRows[0]);
    left -= portion;
  }
  return refunds;
}

async function markPaidIfCovered(
  client: PoolClient,
  order: OrderRow,
  paidKopecks: number
): Promise<OrderRow> {
  if (paidKopecks < order.total_kopecks) {
    return order;
  }
  const { rows } = await client.query<OrderRow>(
    `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING *`,
    [order.id]
  );
  return rows[0];
}

ordersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);

    const address: unknown = req.body?.delivery_address;
    if (typeof address !== 'object' || address === null || Array.isArray(address)) {
      throw new ApiError(400, 'Поле delivery_address должно быть объектом');
    }
    const region = asString(
      (address as Record<string, unknown>).region,
      'delivery_address.region'
    );

    let promoCode: string | null = null;
    let promoPercent = 0;
    if (req.body?.promo_code !== undefined) {
      promoCode = asString(req.body.promo_code, 'promo_code').toUpperCase();
      const percent = PROMO_DISCOUNT_PERCENT[promoCode];
      if (percent === undefined) {
        throw new ApiError(400, 'Неизвестный промокод');
      }
      promoPercent = percent;
    }

    const order = await withTransaction(async (client) => {
      // Блокируем товары в порядке id, чтобы параллельные заказы не устроили deadlock
      const { rows: items } = await client.query<{
        product_id: number;
        name: string;
        price_kopecks: number;
        currency: Currency;
        stock: number;
        quantity: number;
      }>(
        `SELECT p.id AS product_id, p.name, p.price_kopecks, p.currency, p.stock, ci.quantity
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.user_id = $1
         ORDER BY p.id
         FOR UPDATE OF p`,
        [user.id]
      );
      if (items.length === 0) {
        throw new ApiError(400, 'Корзина пуста');
      }
      const currency = items[0].currency;
      if (items.some((item) => item.currency !== currency)) {
        throw new ApiError(400, 'В одном заказе нельзя смешивать товары в разных валютах');
      }
      for (const item of items) {
        if (item.quantity > item.stock) {
          throw new ApiError(
            409,
            `Недостаточно товара «${item.name}» на складе: доступно ${item.stock}, в корзине ${item.quantity}`
          );
        }
      }

      const subtotalKopecks = items.reduce(
        (sum, item) => sum + item.price_kopecks * item.quantity,
        0
      );
      const volumePercent =
        subtotalKopecks > LARGE_ORDER_THRESHOLD_KOPECKS[currency] ? 10 : 0;
      const percent = Math.min(
        Math.max(volumePercent, promoPercent),
        MAX_DISCOUNT_PERCENT
      );
      const discountKopecks = Math.floor((subtotalKopecks * percent) / 100);
      const totalKopecks = subtotalKopecks - discountKopecks;

      const { rows: orders } = await client.query<OrderRow>(
        `INSERT INTO orders (user_id, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, currency, region, delivery_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [user.id, subtotalKopecks, discountKopecks, totalKopecks, promoCode, currency, region, JSON.stringify(address)]
      );
      const created = orders[0];

      for (const item of items) {
        await client.query(
          'UPDATE products SET stock = stock - $1 WHERE id = $2',
          [item.quantity, item.product_id]
        );
        await client.query(
          `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity)
           VALUES ($1, $2, $3, $4, $5)`,
          [created.id, item.product_id, item.name, item.price_kopecks, item.quantity]
        );
      }
      await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
      return created;
    });

    res.status(201).json({ ...order, items: await getOrderItems(order.id) });
  })
);

ordersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const { rows } =
      user.role === 'admin' || user.role === 'manager'
        ? await pool.query<OrderRow>(
            'SELECT * FROM orders WHERE region = $1 ORDER BY id DESC',
            [user.region]
          )
        : await pool.query<OrderRow>(
            'SELECT * FROM orders WHERE user_id = $1 ORDER BY id DESC',
            [user.id]
          );
    res.json({ orders: rows });
  })
);

ordersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);
    const { rows } = await pool.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1',
      [id]
    );
    const order = rows[0];
    const sameRegionStaff =
      (user.role === 'admin' || user.role === 'manager') &&
      order !== undefined &&
      order.region !== null &&
      order.region === user.region;
    if (!order || (order.user_id !== user.id && !sameRegionStaff)) {
      throw new ApiError(404, 'Заказ не найден');
    }
    res.json({ ...order, items: await getOrderItems(order.id) });
  })
);

ordersRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);
    const method = asString(req.body?.method, 'method');
    if (method !== 'card' && method !== 'paypal') {
      throw new ApiError(400, "Поле method должно быть 'card' или 'paypal'");
    }

    if (method === 'paypal') {
      const result = await withTransaction(async (client) => {
        const order = await lockOrder(client, id, user);
        assertPayable(order);
        const { paidKopecks, pendingKopecks } = await getPaymentSums(client, order.id);
        // Ожидающие подтверждения PayPal-платежи резервируют часть остатка,
        // чтобы сумма созданных платежей не превысила сумму заказа
        const reservable = order.total_kopecks - paidKopecks - pendingKopecks;
        if (reservable < 1) {
          throw new ApiError(409, 'Остаток к оплате уже зарезервирован ожидающими подтверждения платежами');
        }
        const amount =
          req.body?.amount_kopecks === undefined
            ? reservable
            : asInt(req.body.amount_kopecks, 'amount_kopecks', 1, reservable);
        const created = await paypal.createPayment({
          amountKopecks: amount,
          currency: order.currency,
          orderId: order.id,
        });
        const { rows: payments } = await client.query(
          `INSERT INTO payments (order_id, amount_kopecks, currency, status, method, provider_payment_id)
           VALUES ($1, $2, $3, 'pending_approval', 'paypal', $4)
           RETURNING *`,
          [order.id, amount, order.currency, created.paypalPaymentId]
        );
        return {
          order,
          payment: payments[0],
          approval_url: created.approvalUrl,
        };
      });
      res.status(202).json(result);
      return;
    }

    const cardNumber = validateCardNumber(req.body?.card_number);
    const result = await withTransaction(async (client) => {
      const order = await lockOrder(client, id, user);
      assertPayable(order);
      const { paidKopecks } = await getPaymentSums(client, order.id);
      const remaining = order.total_kopecks - paidKopecks;
      const amount =
        req.body?.amount_kopecks === undefined
          ? remaining
          : asInt(req.body.amount_kopecks, 'amount_kopecks', 1, remaining);

      const charge = await chargeCard({
        amountKopecks: amount,
        currency: order.currency,
        cardNumber,
      });
      const { rows: payments } = await client.query(
        `INSERT INTO payments (order_id, amount_kopecks, currency, status, method, card_last4, gateway_reference)
         VALUES ($1, $2, $3, $4, 'card', $5, $6)
         RETURNING *`,
        [order.id, amount, order.currency, charge.status, charge.cardLast4, charge.gatewayReference]
      );

      if (charge.status === 'declined') {
        return { order, payment: payments[0], paid: false, remaining_kopecks: remaining };
      }
      const updated = await markPaidIfCovered(client, order, paidKopecks + amount);
      return {
        order: updated,
        payment: payments[0],
        paid: true,
        remaining_kopecks: order.total_kopecks - paidKopecks - amount,
      };
    });

    res.status(result.paid ? 200 : 402).json(result);
  })
);

ordersRouter.post(
  '/:id/paypal/execute',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);
    const payerId = asString(req.body?.payer_id, 'payer_id');

    const result = await withTransaction(async (client) => {
      const order = await lockOrder(client, id, user);
      assertPayable(order);

      const { rows: payments } = await client.query(
        `SELECT * FROM payments
         WHERE order_id = $1 AND method = 'paypal' AND status = 'pending_approval'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [order.id]
      );
      const payment = payments[0];
      if (!payment) {
        throw new ApiError(409, 'Нет PayPal-платежа, ожидающего подтверждения');
      }

      const { paidKopecks } = await getPaymentSums(client, order.id);
      const remaining = order.total_kopecks - paidKopecks;
      if (payment.amount_kopecks > remaining) {
        const { rows: declined } = await client.query(
          `UPDATE payments SET status = 'declined', payer_id = $1 WHERE id = $2 RETURNING *`,
          [payerId, payment.id]
        );
        return {
          order,
          payment: declined[0],
          paid: false,
          remaining_kopecks: remaining,
          detail: 'Сумма платежа превышает остаток к оплате, платёж отклонён',
        };
      }

      const execution = await paypal.executePayment({
        paypalPaymentId: payment.provider_payment_id,
        payerId,
      });
      const succeeded = execution.status === 'approved';
      const { rows: updatedPayments } = await client.query(
        'UPDATE payments SET status = $1, payer_id = $2 WHERE id = $3 RETURNING *',
        [succeeded ? 'succeeded' : 'declined', payerId, payment.id]
      );

      if (!succeeded) {
        return { order, payment: updatedPayments[0], paid: false, remaining_kopecks: remaining };
      }
      const updated = await markPaidIfCovered(
        client,
        order,
        paidKopecks + payment.amount_kopecks
      );
      return {
        order: updated,
        payment: updatedPayments[0],
        paid: true,
        remaining_kopecks: remaining - payment.amount_kopecks,
      };
    });

    res.status(result.paid ? 200 : 402).json(result);
  })
);

ordersRouter.post(
  '/:id/start-assembly',
  requireRole('manager', 'admin'),
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);

    const order = await withTransaction(async (client) => {
      const locked = await lockOrder(client, id, user, ['manager', 'admin']);
      if (locked.status === 'cancelled' || locked.status === 'delivered') {
        throw new ApiError(409, 'Сборку нельзя начать для отменённого или доставленного заказа');
      }
      if (locked.assembly_started_at !== null) {
        throw new ApiError(409, 'Сборка уже начата');
      }
      const { rows } = await client.query<OrderRow>(
        'UPDATE orders SET assembly_started_at = now() WHERE id = $1 RETURNING *',
        [locked.id]
      );
      return rows[0];
    });

    res.json({ ...order, items: await getOrderItems(order.id) });
  })
);

ordersRouter.post(
  '/:id/deliver',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);

    const order = await withTransaction(async (client) => {
      const locked = await lockOrder(client, id, user);
      if (locked.status !== 'paid') {
        throw new ApiError(409, 'Доставить можно только оплаченный заказ');
      }
      const { rows } = await client.query<OrderRow>(
        `UPDATE orders SET status = 'delivered', delivered_at = now()
         WHERE id = $1 RETURNING *`,
        [locked.id]
      );
      return rows[0];
    });

    res.json({ ...order, items: await getOrderItems(order.id) });
  })
);

ordersRouter.post(
  '/:id/refund',
  requireRole('manager', 'admin'),
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);
    const reason = asString(req.body?.reason, 'reason');
    const itemsInput: unknown = req.body?.items;
    if (!Array.isArray(itemsInput) || itemsInput.length === 0) {
      throw new ApiError(400, 'Поле items должно быть непустым массивом');
    }
    const requested = new Map<number, number>();
    for (const entry of itemsInput) {
      const itemId = asId(entry?.order_item_id, 'order_item_id');
      const quantity = asInt(entry?.quantity, 'quantity', 1);
      requested.set(itemId, (requested.get(itemId) ?? 0) + quantity);
    }

    const result = await withTransaction(async (client) => {
      const order = await lockOrder(client, id, user, ['manager', 'admin']);
      if (order.status !== 'paid' && order.status !== 'delivered') {
        throw new ApiError(409, 'Возврат возможен только для оплаченного или доставленного заказа');
      }

      const { rows: orderItems } = await client.query<OrderItemRow>(
        'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
        [order.id]
      );
      const lines: { item: OrderItemRow; quantity: number }[] = [];
      let grossReturned = 0;
      for (const [itemId, quantity] of requested) {
        const item = orderItems.find((oi) => oi.id === itemId);
        if (!item) {
          throw new ApiError(400, `Позиция ${itemId} не принадлежит заказу`);
        }
        const available = item.quantity - item.returned_quantity;
        if (quantity > available) {
          throw new ApiError(409, `Позиция ${itemId}: доступно к возврату ${available}`);
        }
        lines.push({ item, quantity });
        grossReturned += item.price_kopecks * quantity;
      }

      // Пропорциональная доля скидки: возврат по net-цене позиции
      const amount = Math.floor(
        (grossReturned * order.total_kopecks) / order.subtotal_kopecks
      );
      if (amount < 1) {
        throw new ApiError(409, 'Сумма возврата равна нулю');
      }
      const { paidKopecks } = await getPaymentSums(client, order.id);
      const refundedKopecks = await getRefundedTotal(client, order.id);
      if (refundedKopecks + amount > paidKopecks) {
        throw new ApiError(409, 'Сумма возвратов превышает оплаченную сумму');
      }

      const { rows: requests } = await client.query<RefundRequestRow>(
        `INSERT INTO refund_requests (order_id, reason, amount_kopecks, currency, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [order.id, reason, amount, order.currency, user.id]
      );
      const request = requests[0];

      for (const { item, quantity } of lines) {
        await client.query(
          'INSERT INTO refund_items (refund_request_id, order_item_id, quantity) VALUES ($1, $2, $3)',
          [request.id, item.id, quantity]
        );
        await client.query(
          'UPDATE order_items SET returned_quantity = returned_quantity + $1 WHERE id = $2',
          [quantity, item.id]
        );
        await client.query(
          'UPDATE products SET stock = stock + $1 WHERE id = $2',
          [quantity, item.product_id]
        );
      }

      const refunds = await refundAcrossPayments(client, order, amount, reason, request.id);
      return { request, refunds };
    });

    res.status(201).json({
      refund_request: result.request,
      refunds: result.refunds,
      items: await getOrderItems(id),
    });
  })
);

ordersRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);
    const reason = asString(req.body?.reason, 'reason');

    const result = await withTransaction(async (client) => {
      const locked = await lockOrder(client, id, user);
      if (locked.status === 'cancelled') {
        throw new ApiError(409, 'Заказ уже отменён');
      }
      if (locked.status === 'delivered') {
        throw new ApiError(409, 'Доставленный заказ нельзя отменить');
      }
      if (locked.assembly_started_at !== null) {
        throw new ApiError(409, 'Заказ нельзя отменить: сборка уже начата');
      }
      const { paidKopecks } = await getPaymentSums(client, locked.id);
      const refundedKopecks = await getRefundedTotal(client, locked.id);
      const remainingKopecks = paidKopecks - refundedKopecks;
      if (user.role === 'support' && remainingKopecks > 0) {
        throw new ApiError(403, 'Поддержка не может выполнять возврат средств');
      }

      await client.query(
        `UPDATE products p SET stock = p.stock + (oi.quantity - oi.returned_quantity)
         FROM order_items oi
         WHERE oi.order_id = $1 AND p.id = oi.product_id`,
        [locked.id]
      );
      await client.query(
        'UPDATE order_items SET returned_quantity = quantity WHERE order_id = $1',
        [locked.id]
      );

      let refunds: RefundRow[] = [];
      if (remainingKopecks > 0) {
        const { rows: requests } = await client.query<RefundRequestRow>(
          `INSERT INTO refund_requests (order_id, reason, amount_kopecks, currency, created_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [locked.id, reason, remainingKopecks, locked.currency, user.id]
        );
        refunds = await refundAcrossPayments(
          client,
          locked,
          remainingKopecks,
          reason,
          requests[0].id
        );
      }

      const { rows } = await client.query<OrderRow>(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2
         WHERE id = $1 RETURNING *`,
        [locked.id, reason]
      );
      const { rows: buyers } = await client.query<{ email: string }>(
        'SELECT email FROM users WHERE id = $1',
        [locked.user_id]
      );
      return { order: rows[0], refunds, email: buyers[0].email };
    });

    sendOrderCancelledNotification({
      email: result.email,
      orderId: result.order.id,
      reason,
      refundAmountKopecks:
        result.refunds.length > 0
          ? result.refunds.reduce((sum, refund) => sum + refund.amount_kopecks, 0)
          : null,
      currency: result.order.currency,
    });

    res.json({
      ...result.order,
      items: await getOrderItems(result.order.id),
      refunds: result.refunds,
    });
  })
);
