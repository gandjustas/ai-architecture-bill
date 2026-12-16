import { Router } from 'express';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { authenticate, currentUser, requireRole } from '../middleware/auth';
import { sendOrderCancelledNotification } from '../notifications/notifier';
import { chargeCard, refundCard, validateCardNumber } from '../payments/gateway';
import * as paypal from '../payments/paypal';
import { AuthUser, Currency, OrderItemRow, OrderRow, RefundRow, Role } from '../types';
import { asId, asString } from '../validate';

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
  if (order.user_id !== user.id && !allowedRoles.includes(user.role)) {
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

ordersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);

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
        `INSERT INTO orders (user_id, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, currency)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [user.id, subtotalKopecks, discountKopecks, totalKopecks, promoCode, currency]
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
        ? await pool.query<OrderRow>('SELECT * FROM orders ORDER BY id DESC')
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
    const canViewAll = user.role === 'admin' || user.role === 'manager';
    if (!order || (order.user_id !== user.id && !canViewAll)) {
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
        const created = await paypal.createPayment({
          amountKopecks: order.total_kopecks,
          currency: order.currency,
          orderId: order.id,
        });
        const { rows: payments } = await client.query(
          `INSERT INTO payments (order_id, amount_kopecks, currency, status, method, provider_payment_id)
           VALUES ($1, $2, $3, 'pending_approval', 'paypal', $4)
           RETURNING *`,
          [order.id, order.total_kopecks, order.currency, created.paypalPaymentId]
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

      const charge = await chargeCard({
        amountKopecks: order.total_kopecks,
        currency: order.currency,
        cardNumber,
      });
      const { rows: payments } = await client.query(
        `INSERT INTO payments (order_id, amount_kopecks, currency, status, method, card_last4, gateway_reference)
         VALUES ($1, $2, $3, $4, 'card', $5, $6)
         RETURNING *`,
        [order.id, order.total_kopecks, order.currency, charge.status, charge.cardLast4, charge.gatewayReference]
      );

      if (charge.status === 'declined') {
        return { order, payment: payments[0], paid: false };
      }
      const { rows: updated } = await client.query<OrderRow>(
        `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING *`,
        [order.id]
      );
      return { order: updated[0], payment: payments[0], paid: true };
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
        return { order, payment: updatedPayments[0], paid: false };
      }
      const { rows: updated } = await client.query<OrderRow>(
        `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING *`,
        [order.id]
      );
      return { order: updated[0], payment: updatedPayments[0], paid: true };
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
      if (locked.status === 'paid' && user.role === 'support') {
        throw new ApiError(403, 'Поддержка не может выполнять возврат средств');
      }

      await client.query(
        `UPDATE products p SET stock = p.stock + oi.quantity
         FROM order_items oi
         WHERE oi.order_id = $1 AND p.id = oi.product_id`,
        [locked.id]
      );

      let refund: RefundRow | null = null;
      if (locked.status === 'paid') {
        const { rows: payments } = await client.query(
          `SELECT * FROM payments
           WHERE order_id = $1 AND status = 'succeeded'
           ORDER BY id DESC
           LIMIT 1`,
          [locked.id]
        );
        const payment = payments[0];
        const outcome =
          payment.method === 'paypal'
            ? await paypal.refundPayment({
                paypalPaymentId: payment.provider_payment_id,
                amountKopecks: payment.amount_kopecks,
                currency: payment.currency,
                reason,
              })
            : await refundCard({
                gatewayReference: payment.gateway_reference,
                amountKopecks: payment.amount_kopecks,
                currency: payment.currency,
                reason,
              });
        if (outcome.status === 'failed') {
          throw new ApiError(502, 'Платёжный провайдер отклонил возврат, заказ не отменён');
        }
        const providerRefundId =
          'refundId' in outcome ? outcome.refundId : outcome.refundReference;
        const { rows: refunds } = await client.query<RefundRow>(
          `INSERT INTO refunds (order_id, payment_id, amount_kopecks, currency, status, provider_refund_id, reason)
           VALUES ($1, $2, $3, $4, 'succeeded', $5, $6)
           RETURNING *`,
          [locked.id, payment.id, payment.amount_kopecks, payment.currency, providerRefundId, reason]
        );
        refund = refunds[0];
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
      return { order: rows[0], refund, email: buyers[0].email };
    });

    sendOrderCancelledNotification({
      email: result.email,
      orderId: result.order.id,
      reason,
      refundAmountKopecks: result.refund?.amount_kopecks ?? null,
      currency: result.order.currency,
    });

    res.json({
      ...result.order,
      items: await getOrderItems(result.order.id),
      refund: result.refund,
    });
  })
);
