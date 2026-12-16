import { Router } from 'express';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { authenticate, currentUser } from '../middleware/auth';
import { chargeCard, validateCardNumber } from '../payments/gateway';
import { AuthUser, OrderItemRow, OrderRow } from '../types';
import { asId } from '../validate';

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
  user: AuthUser
): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
    [orderId]
  );
  const order = rows[0];
  if (!order) {
    throw new ApiError(404, 'Заказ не найден');
  }
  if (order.user_id !== user.id && user.role !== 'admin') {
    throw new ApiError(404, 'Заказ не найден');
  }
  return order;
}

ordersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const order = await withTransaction(async (client) => {
      // Блокируем товары в порядке id, чтобы параллельные заказы не устроили deadlock
      const { rows: items } = await client.query<{
        product_id: number;
        name: string;
        price_kopecks: number;
        stock: number;
        quantity: number;
      }>(
        `SELECT p.id AS product_id, p.name, p.price_kopecks, p.stock, ci.quantity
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
      for (const item of items) {
        if (item.quantity > item.stock) {
          throw new ApiError(
            409,
            `Недостаточно товара «${item.name}» на складе: доступно ${item.stock}, в корзине ${item.quantity}`
          );
        }
      }

      const totalKopecks = items.reduce(
        (sum, item) => sum + item.price_kopecks * item.quantity,
        0
      );
      const { rows: orders } = await client.query<OrderRow>(
        `INSERT INTO orders (user_id, total_kopecks)
         VALUES ($1, $2)
         RETURNING *`,
        [user.id, totalKopecks]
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
      user.role === 'admin'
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
    if (!order || (order.user_id !== user.id && user.role !== 'admin')) {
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
    const cardNumber = validateCardNumber(req.body?.card_number);

    const result = await withTransaction(async (client) => {
      const order = await lockOrder(client, id, user);
      if (order.status === 'paid') {
        throw new ApiError(409, 'Заказ уже оплачен');
      }
      if (order.status === 'cancelled') {
        throw new ApiError(409, 'Отменённый заказ нельзя оплатить');
      }

      const charge = await chargeCard({
        amountKopecks: order.total_kopecks,
        cardNumber,
      });
      const { rows: payments } = await client.query(
        `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, gateway_reference)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [order.id, order.total_kopecks, charge.status, charge.cardLast4, charge.gatewayReference]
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
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const id = asId(req.params.id);

    const order = await withTransaction(async (client) => {
      const locked = await lockOrder(client, id, user);
      if (locked.status === 'cancelled') {
        throw new ApiError(409, 'Заказ уже отменён');
      }
      if (locked.status === 'paid') {
        throw new ApiError(409, 'Оплаченный заказ нельзя отменить');
      }

      await client.query(
        `UPDATE products p SET stock = p.stock + oi.quantity
         FROM order_items oi
         WHERE oi.order_id = $1 AND p.id = oi.product_id`,
        [locked.id]
      );
      const { rows } = await client.query<OrderRow>(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now()
         WHERE id = $1 RETURNING *`,
        [locked.id]
      );
      return rows[0];
    });

    res.json({ ...order, items: await getOrderItems(order.id) });
  })
);
