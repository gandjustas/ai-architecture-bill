import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { pool, Queryable, withTransaction } from '../db';
import { HttpError } from '../errors';
import { CardDetails, chargeCard } from './paymentGateway';

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
}

export interface Order {
  id: number;
  userId: number;
  status: OrderStatus;
  totalKopecks: number;
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  items: OrderItem[];
}

export interface Payment {
  id: number;
  orderId: number;
  amountKopecks: number;
  status: 'succeeded' | 'failed';
  cardLast4: string;
  gatewayReference: string | null;
  failureReason: string | null;
  createdAt: string;
}

const ORDER_SELECT = `
  SELECT o.id, o.user_id, o.status, o.total_kopecks, o.created_at, o.paid_at, o.cancelled_at,
         COALESCE(
           json_agg(json_build_object(
             'productId', i.product_id,
             'name', i.product_name,
             'priceKopecks', i.price_kopecks,
             'quantity', i.quantity
           ) ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL),
           '[]'::json
         ) AS items
  FROM orders o
  LEFT JOIN order_items i ON i.order_id = o.id`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toOrder(row: any): Order {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    totalKopecks: row.total_kopecks,
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    items: row.items,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPayment(row: any): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: row.amount_kopecks,
    status: row.status,
    cardLast4: row.card_last4,
    gatewayReference: row.gateway_reference,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
  };
}

/** Заказ с проверкой доступа: покупатель видит только свои, администратор — любые. */
export async function getOrder(user: AuthUser, orderId: number, db: Queryable = pool): Promise<Order> {
  const { rows } = await db.query(`${ORDER_SELECT} WHERE o.id = $1 GROUP BY o.id`, [orderId]);
  const row = rows[0];
  // Чужой заказ маскируем под 404, чтобы не раскрывать его существование.
  if (!row || (user.role !== 'admin' && row.user_id !== user.id)) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return toOrder(row);
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  userId?: number; // учитывается только для администратора
  limit: number;
  offset: number;
}

export async function listOrders(
  user: AuthUser,
  filter: ListOrdersFilter,
): Promise<{ items: Order[]; total: number; limit: number; offset: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  const ownerId = user.role === 'admin' ? filter.userId : user.id;
  if (ownerId !== undefined) {
    params.push(ownerId);
    conditions.push(`o.user_id = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    conditions.push(`o.status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await pool.query(`SELECT count(*) AS total FROM orders o ${where}`, params);
  const total: number = countRes.rows[0].total;

  const pageParams = [...params, filter.limit, filter.offset];
  const { rows } = await pool.query(
    `${ORDER_SELECT} ${where} GROUP BY o.id ORDER BY o.id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    pageParams,
  );
  return { items: rows.map(toOrder), total, limit: filter.limit, offset: filter.offset };
}

/**
 * Оформление заказа из корзины покупателя.
 * В одной транзакции: проверка остатков, создание заказа, списание остатков, очистка корзины.
 */
export async function createOrderFromCart(user: AuthUser): Promise<Order> {
  const orderId = await withTransaction(async (c) => {
    // Сериализуем параллельные оформления одного и того же покупателя (двойной клик и т.п.):
    // вторая транзакция дождётся первой и увидит уже пустую корзину.
    await c.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);

    // Блокируем строки товаров в порядке id — единый порядок блокировок исключает взаимные блокировки.
    const { rows: lines } = await c.query(
      `SELECT p.id, p.name, p.price_kopecks, p.stock, p.is_active, ci.quantity
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY p.id
       FOR UPDATE OF p`,
      [user.id],
    );

    if (lines.length === 0) {
      throw new HttpError(409, 'cart_empty', 'Корзина пуста');
    }

    const problems = lines
      .filter((l) => !l.is_active || l.stock < l.quantity)
      .map((l) => ({
        productId: l.id,
        name: l.name,
        requested: l.quantity,
        available: l.is_active ? l.stock : 0,
      }));
    if (problems.length > 0) {
      throw new HttpError(409, 'insufficient_stock', 'Некоторых товаров нет в нужном количестве', problems);
    }

    const total = lines.reduce((sum, l) => sum + l.price_kopecks * l.quantity, 0);

    const orderRes = await c.query(
      `INSERT INTO orders (user_id, status, total_kopecks) VALUES ($1, 'pending', $2) RETURNING id`,
      [user.id, total],
    );
    const id: number = orderRes.rows[0].id;

    await c.query(
      `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity)
       SELECT $1, p.id, p.name, p.price_kopecks, ci.quantity
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $2
       ORDER BY p.id`,
      [id, user.id],
    );

    // Строки товаров уже заблокированы выше. Условие stock >= quantity — дополнительная страховка.
    const upd = await c.query(
      `UPDATE products p
       SET stock = p.stock - ci.quantity, updated_at = now()
       FROM cart_items ci
       WHERE ci.user_id = $1 AND ci.product_id = p.id AND p.stock >= ci.quantity`,
      [user.id],
    );
    if (upd.rowCount !== lines.length) {
      throw new HttpError(409, 'insufficient_stock', 'Остатки изменились, повторите оформление');
    }

    await c.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return id;
  });

  return getOrder(user, orderId);
}

/** Блокирует заказ на время транзакции и проверяет доступ. */
async function lockOrder(c: PoolClient, user: AuthUser, orderId: number) {
  const { rows } = await c.query(
    `SELECT id, user_id, status, total_kopecks FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  const row = rows[0];
  if (!row || (user.role !== 'admin' && row.user_id !== user.id)) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return row as { id: number; user_id: number; status: OrderStatus; total_kopecks: number };
}

/**
 * Отмена неоплаченного заказа с возвратом остатков на склад.
 * Покупатель отменяет свои заказы, администратор — любые.
 */
export async function cancelOrder(user: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId);

    if (order.status === 'paid') {
      throw new HttpError(409, 'order_already_paid', 'Оплаченный заказ отменить нельзя');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_already_cancelled', 'Заказ уже отменён');
    }

    // Единый порядок блокировок товаров (по id) — как и при оформлении заказа.
    await c.query(
      `SELECT id FROM products
       WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1)
       ORDER BY id
       FOR UPDATE`,
      [orderId],
    );
    await c.query(
      `UPDATE products p
       SET stock = p.stock + i.quantity, updated_at = now()
       FROM order_items i
       WHERE i.order_id = $1 AND i.product_id = p.id`,
      [orderId],
    );
    await c.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [orderId]);
  });

  return getOrder(user, orderId);
}

export type PayResult =
  | { ok: true; order: Order; payment: Payment }
  | { ok: false; payment: Payment; message: string };

/**
 * Оплата заказа картой через (заглушку) платёжного шлюза.
 * Оплачивать может только владелец заказа. Строка заказа заблокирована на время транзакции,
 * поэтому параллельная оплата или отмена того же заказа невозможны.
 * Отказ шлюза фиксируется в таблице payments, заказ остаётся неоплаченным.
 */
export async function payOrder(user: AuthUser, orderId: number, card: CardDetails): Promise<PayResult> {
  const result = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId);

    if (order.user_id !== user.id) {
      throw new HttpError(403, 'forbidden', 'Оплатить заказ может только его владелец');
    }
    if (order.status === 'paid') {
      throw new HttpError(409, 'order_already_paid', 'Заказ уже оплачен');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён, оплата невозможна');
    }

    const charge = await chargeCard({ orderId, amountKopecks: order.total_kopecks, card });
    const last4 = card.number.slice(-4);

    const payRes = await c.query(
      `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, gateway_reference, failure_reason)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        orderId,
        order.total_kopecks,
        charge.success ? 'succeeded' : 'failed',
        last4,
        charge.success ? charge.reference : null,
        charge.success ? null : charge.reason,
      ],
    );
    const payment = toPayment(payRes.rows[0]);

    if (!charge.success) {
      return { ok: false as const, payment, message: charge.message };
    }
    await c.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
    return { ok: true as const, payment };
  });

  if (!result.ok) return result;
  return { ok: true, payment: result.payment, order: await getOrder(user, orderId) };
}
