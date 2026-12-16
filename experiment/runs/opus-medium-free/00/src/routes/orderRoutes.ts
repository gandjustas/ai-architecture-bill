import { randomUUID } from 'crypto';
import { Router } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, withTransaction } from '../db';
import { asyncHandler, badRequest, conflict, forbidden, HttpError, notFound } from '../errors';
import { AuthedRequest, AuthUser, requireAuth, requireRole } from '../auth';
import { paymentGateway } from '../paymentGateway';

const router = Router();
router.use(requireAuth);

const orderIdParam = z.coerce.number().int().positive();

const listQuery = z.object({
  status: z.enum(['pending_payment', 'paid', 'cancelled']).optional(),
  userId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const paySchema = z.object({
  card: z.object({
    number: z.string().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^\d{12,19}$/)),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int().min(2000).max(2100),
    cvc: z.string().regex(/^\d{3,4}$/),
    holder: z.string().max(100).optional(),
  }),
});

type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

interface OrderRow {
  id: number;
  userId: number;
  status: OrderStatus;
  totalKopecks: number;
  createdAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
}

const SELECT_ORDER = `
  SELECT id, user_id AS "userId", status, total_kopecks AS "totalKopecks",
         created_at AS "createdAt", paid_at AS "paidAt", cancelled_at AS "cancelledAt"
  FROM orders`;

async function attachItems(db: Pick<PoolClient, 'query'>, orders: OrderRow[]) {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const items = await db.query<{
    orderId: number;
    productId: number;
    productName: string;
    unitPriceKopecks: number;
    quantity: number;
  }>(
    `SELECT order_id AS "orderId", product_id AS "productId", product_name AS "productName",
            unit_price_kopecks AS "unitPriceKopecks", quantity
     FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY order_id, product_id`,
    [ids],
  );
  return orders.map((o) => ({
    ...o,
    items: items.rows
      .filter((i) => i.orderId === o.id)
      .map(({ orderId: _orderId, ...rest }) => ({ ...rest, lineTotalKopecks: rest.unitPriceKopecks * rest.quantity })),
  }));
}

/** Загружает заказ под блокировкой строки и проверяет право доступа. */
async function lockOrderForUser(client: PoolClient, orderId: number, user: AuthUser): Promise<OrderRow> {
  const result = await client.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1 FOR UPDATE`, [orderId]);
  const order = result.rows[0];
  // Чужой заказ для покупателя неотличим от несуществующего.
  if (!order || (user.role !== 'admin' && order.userId !== user.id)) throw notFound('Order not found');
  return order;
}

/**
 * Оформление заказа из корзины. В одной транзакции:
 * блокируем пользователя (защита от двойного оформления), блокируем товары в порядке id
 * (защита от дедлоков), проверяем остатки, списываем их, создаём заказ, очищаем корзину.
 */
router.post(
  '/',
  requireRole('customer'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const userId = req.user.id;
    const orderId = await withTransaction(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);

      const cart = await client.query<{
        productId: number;
        name: string;
        priceKopecks: number;
        stock: number;
        isActive: boolean;
        quantity: number;
      }>(
        `SELECT p.id AS "productId", p.name, p.price_kopecks AS "priceKopecks", p.stock,
                p.is_active AS "isActive", c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1
         ORDER BY p.id
         FOR UPDATE OF p`,
        [userId],
      );
      if (cart.rows.length === 0) throw badRequest('Cart is empty');

      const problems = cart.rows
        .filter((i) => !i.isActive || i.stock < i.quantity)
        .map((i) => ({
          productId: i.productId,
          requested: i.quantity,
          available: i.isActive ? i.stock : 0,
        }));
      if (problems.length > 0) throw conflict('Insufficient stock for some products', problems);

      const productIds = cart.rows.map((i) => i.productId);
      const quantities = cart.rows.map((i) => i.quantity);
      await client.query(
        `UPDATE products p SET stock = p.stock - x.qty, updated_at = now()
         FROM unnest($1::bigint[], $2::int[]) AS x(id, qty)
         WHERE p.id = x.id`,
        [productIds, quantities],
      );

      const total = cart.rows.reduce((sum, i) => sum + i.priceKopecks * i.quantity, 0);
      if (!Number.isSafeInteger(total)) throw badRequest('Order total is too large');

      const order = await client.query<{ id: number }>(
        `INSERT INTO orders (user_id, status, total_kopecks) VALUES ($1, 'pending_payment', $2) RETURNING id`,
        [userId, total],
      );
      const newOrderId = order.rows[0].id;

      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
         SELECT $1, x.product_id, x.name, x.price, x.qty
         FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::int[]) AS x(product_id, name, price, qty)`,
        [
          newOrderId,
          productIds,
          cart.rows.map((i) => i.name),
          cart.rows.map((i) => i.priceKopecks),
          quantities,
        ],
      );

      await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
      return newOrderId;
    });

    const created = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [orderId]);
    const [order] = await attachItems(pool, created.rows);
    res.status(201).json(order);
  }),
);

// Покупатель видит только свои заказы, администратор — все (с фильтрами).
router.get(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const q = listQuery.parse(req.query);
    const where: string[] = [];
    const values: unknown[] = [];
    if (req.user.role === 'admin') {
      if (q.userId !== undefined) {
        values.push(q.userId);
        where.push(`user_id = $${values.length}`);
      }
    } else {
      values.push(req.user.id);
      where.push(`user_id = $${values.length}`);
    }
    if (q.status) {
      values.push(q.status);
      where.push(`status = $${values.length}`);
    }
    values.push(q.limit, q.offset);
    const sql = `${SELECT_ORDER} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`;
    const result = await pool.query<OrderRow>(sql, values);
    res.json({ items: await attachItems(pool, result.rows) });
  }),
);

router.get(
  '/:id',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const result = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [id]);
    const order = result.rows[0];
    if (!order || (req.user.role !== 'admin' && order.userId !== req.user.id)) throw notFound('Order not found');
    const [withItems] = await attachItems(pool, [order]);
    const payments = await pool.query(
      `SELECT id, amount_kopecks AS "amountKopecks", status, card_last4 AS "cardLast4",
              gateway_transaction_id AS "transactionId", decline_reason AS "declineReason",
              created_at AS "createdAt"
       FROM payments WHERE order_id = $1 ORDER BY id`,
      [id],
    );
    res.json({ ...withItems, payments: payments.rows });
  }),
);

/**
 * Оплата заказа картой. Заказ блокируется на время обращения к шлюзу, поэтому
 * параллельные оплата/отмена одного заказа сериализуются. Для реального шлюза
 * с сетевыми задержками стоит перейти на промежуточный статус и вызов вне транзакции.
 */
router.post(
  '/:id/pay',
  requireRole('customer'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const { card } = paySchema.parse(req.body);
    const headerKey = req.header('Idempotency-Key');
    const idempotencyKey = `order-${id}-${headerKey && headerKey.length <= 100 ? headerKey : randomUUID()}`;

    const outcome = await withTransaction(async (client) => {
      const order = await lockOrderForUser(client, id, req.user);
      if (order.userId !== req.user.id) throw forbidden();
      if (order.status === 'paid') throw conflict('Order is already paid');
      if (order.status === 'cancelled') throw conflict('Order is cancelled');

      const charge = await paymentGateway.charge({
        amountKopecks: order.totalKopecks,
        currency: 'RUB',
        card,
        description: `Order #${order.id}`,
        idempotencyKey,
      });

      const last4 = card.number.slice(-4);
      if (charge.status === 'succeeded') {
        await client.query(
          `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, gateway_transaction_id)
           VALUES ($1, $2, 'succeeded', $3, $4)`,
          [order.id, order.totalKopecks, last4, charge.transactionId],
        );
        await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [order.id]);
      } else {
        await client.query(
          `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, decline_reason)
           VALUES ($1, $2, 'declined', $3, $4)`,
          [order.id, order.totalKopecks, last4, charge.reason],
        );
      }
      return charge;
    });

    if (outcome.status === 'declined') {
      throw new HttpError(402, 'payment_declined', 'Payment was declined', { reason: outcome.reason });
    }
    const result = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [id]);
    const [order] = await attachItems(pool, result.rows);
    res.json({ order, transactionId: outcome.transactionId });
  }),
);

/** Отмена неоплаченного заказа с возвратом остатков. Доступна владельцу и администратору. */
router.post(
  '/:id/cancel',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    await withTransaction(async (client) => {
      const order = await lockOrderForUser(client, id, req.user);
      if (order.status === 'paid') throw conflict('Paid order cannot be cancelled');
      if (order.status === 'cancelled') throw conflict('Order is already cancelled');

      // Блокируем товары в порядке id, как и при оформлении, чтобы избежать дедлоков.
      await client.query(
        `SELECT p.id FROM products p JOIN order_items oi ON oi.product_id = p.id
         WHERE oi.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
        [id],
      );
      await client.query(
        `UPDATE products p SET stock = p.stock + oi.quantity, updated_at = now()
         FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
        [id],
      );
      await client.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);
    });

    const result = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [id]);
    const [order] = await attachItems(pool, result.rows);
    res.json(order);
  }),
);

export default router;
