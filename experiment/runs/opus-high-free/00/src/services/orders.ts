import { randomUUID } from 'node:crypto';
import { AuthUser } from '../auth';
import { pool, Queryable, withTransaction } from '../db';
import { AppError, conflict, notFound } from '../errors';
import { CardDetails, ChargeResult, paymentGateway } from '../payments/gateway';

export type OrderStatus = 'awaiting_payment' | 'payment_processing' | 'paid' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
}

export interface PaymentAttempt {
  id: number;
  status: 'succeeded' | 'declined' | 'error';
  amountKopecks: number;
  cardLast4: string;
  failureReason: string | null;
  createdAt: string;
}

export interface Order {
  id: number;
  userId: number;
  userEmail: string;
  status: OrderStatus;
  totalKopecks: number;
  createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
  items: OrderItem[];
  payments: PaymentAttempt[];
}

const ORDER_SELECT = `
  SELECT o.id,
         o.user_id       AS "userId",
         u.email         AS "userEmail",
         o.status,
         o.total_kopecks AS "totalKopecks",
         o.created_at    AS "createdAt",
         o.updated_at    AS "updatedAt",
         o.paid_at       AS "paidAt",
         o.cancelled_at  AS "cancelledAt",
         COALESCE((
           SELECT json_agg(json_build_object(
                    'productId',        oi.product_id,
                    'name',             oi.product_name,
                    'unitPriceKopecks', oi.unit_price_kopecks,
                    'quantity',         oi.quantity,
                    'lineTotalKopecks', oi.unit_price_kopecks * oi.quantity
                  ) ORDER BY oi.product_id)
             FROM order_items oi
            WHERE oi.order_id = o.id
         ), '[]'::json) AS items,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id',            p.id,
                    'status',        p.status,
                    'amountKopecks', p.amount_kopecks,
                    'cardLast4',     p.card_last4,
                    'failureReason', p.failure_reason,
                    'createdAt',     p.created_at
                  ) ORDER BY p.id)
             FROM payments p
            WHERE p.order_id = o.id
         ), '[]'::json) AS payments
    FROM orders o
    JOIN users u ON u.id = o.user_id`;

/** Customers only see their own orders; for anyone else the order "does not exist". */
function canAccess(order: { userId: number }, actor: AuthUser): boolean {
  return actor.role === 'admin' || order.userId === actor.id;
}

async function fetchOrder(db: Queryable, orderId: number): Promise<Order | undefined> {
  const { rows } = await db.query<Order>(`${ORDER_SELECT} WHERE o.id = $1`, [orderId]);
  return rows[0];
}

export async function getOrder(orderId: number, actor: AuthUser): Promise<Order> {
  const order = await fetchOrder(pool, orderId);
  if (!order || !canAccess(order, actor)) throw notFound('Order not found');
  return order;
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  userId?: number;
  limit: number;
  offset: number;
}

export async function listOrders(actor: AuthUser, filter: ListOrdersFilter): Promise<Order[]> {
  // A customer is always restricted to their own orders, whatever filter they pass.
  const userId = actor.role === 'admin' ? filter.userId ?? null : actor.id;
  const { rows } = await pool.query<Order>(
    `${ORDER_SELECT}
      WHERE ($1::bigint IS NULL OR o.user_id = $1)
        AND ($2::text IS NULL OR o.status = $2)
      ORDER BY o.id DESC
      LIMIT $3 OFFSET $4`,
    [userId, filter.status ?? null, filter.limit, filter.offset],
  );
  return rows;
}

interface CartLine {
  product_id: number;
  quantity: number;
  name: string;
  price_kopecks: number;
  stock: number;
  is_active: boolean;
}

/**
 * Turns the user's cart into an order and reserves stock, atomically.
 * Product rows are locked in id order (same order everywhere) to avoid deadlocks
 * and to make concurrent checkouts of the last items serialize correctly.
 */
export async function checkout(user: AuthUser): Promise<Order> {
  return withTransaction(async (client) => {
    const { rows: lines } = await client.query<CartLine>(
      `SELECT ci.product_id, ci.quantity, p.name, p.price_kopecks, p.stock, p.is_active
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = $1
        ORDER BY p.id
          FOR UPDATE`,
      [user.id],
    );

    if (lines.length === 0) {
      throw conflict('cart_empty', 'Cart is empty');
    }

    const problems = lines
      .filter((l) => !l.is_active || l.stock < l.quantity)
      .map((l) => ({
        productId: l.product_id,
        name: l.name,
        requested: l.quantity,
        available: l.is_active ? l.stock : 0,
      }));
    if (problems.length > 0) {
      throw conflict('insufficient_stock', 'Some items are not available in the requested quantity', problems);
    }

    const total = lines.reduce((sum, l) => sum + l.price_kopecks * l.quantity, 0);
    if (!Number.isSafeInteger(total)) {
      throw new AppError(422, 'order_too_large', 'Order total is too large');
    }

    const { rows: orderRows } = await client.query<{ id: number }>(
      `INSERT INTO orders (user_id, status, total_kopecks)
       VALUES ($1, 'awaiting_payment', $2)
       RETURNING id`,
      [user.id, total],
    );
    const orderId = orderRows[0].id;

    const productIds = lines.map((l) => l.product_id);
    const quantities = lines.map((l) => l.quantity);

    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
       SELECT $1, t.product_id, t.name, t.price, t.quantity
         FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::int[])
              AS t(product_id, name, price, quantity)`,
      [orderId, productIds, lines.map((l) => l.name), lines.map((l) => l.price_kopecks), quantities],
    );

    await client.query(
      `UPDATE products p
          SET stock = p.stock - v.quantity,
              updated_at = now()
         FROM unnest($1::bigint[], $2::int[]) AS v(product_id, quantity)
        WHERE p.id = v.product_id`,
      [productIds, quantities],
    );

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);

    return (await fetchOrder(client, orderId))!;
  });
}

function statusConflict(status: OrderStatus): AppError {
  switch (status) {
    case 'paid':
      return conflict('order_already_paid', 'Order is already paid');
    case 'cancelled':
      return conflict('order_cancelled', 'Order is cancelled');
    case 'payment_processing':
      return conflict('payment_in_progress', 'A payment for this order is in progress');
    default:
      return conflict('invalid_order_state', `Order is in state ${status}`);
  }
}

/** Cancels an unpaid order and returns its items to stock. Owner or admin only. */
export async function cancelOrder(orderId: number, actor: AuthUser): Promise<Order> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ userId: number; status: OrderStatus }>(
      `SELECT user_id AS "userId", status FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const order = rows[0];
    if (!order || !canAccess(order, actor)) throw notFound('Order not found');
    if (order.status !== 'awaiting_payment') throw statusConflict(order.status);

    // Lock products in id order, consistent with checkout.
    await client.query(
      `SELECT p.id
         FROM products p
         JOIN order_items oi ON oi.product_id = p.id
        WHERE oi.order_id = $1
        ORDER BY p.id
          FOR UPDATE OF p`,
      [orderId],
    );
    await client.query(
      `UPDATE products p
          SET stock = p.stock + oi.quantity,
              updated_at = now()
         FROM order_items oi
        WHERE oi.order_id = $1
          AND oi.product_id = p.id`,
      [orderId],
    );
    await client.query(
      `UPDATE orders
          SET status = 'cancelled', cancelled_at = now(), updated_at = now()
        WHERE id = $1`,
      [orderId],
    );

    return (await fetchOrder(client, orderId))!;
  });
}

type PaymentOutcome =
  | { status: 'succeeded'; providerPaymentId: string }
  | { status: 'declined'; providerPaymentId: string; reason: string }
  | { status: 'error'; reason: string };

/**
 * Pays an order by card through the gateway.
 *
 * The order is first moved to `payment_processing` with a conditional UPDATE,
 * so a concurrent second payment or a cancellation cannot slip in while the
 * gateway call is in flight. No DB transaction or row lock is held during the
 * external call.
 */
export async function payOrder(orderId: number, actor: AuthUser, card: CardDetails): Promise<Order> {
  const { rows: claimed } = await pool.query<{ totalKopecks: number }>(
    `UPDATE orders
        SET status = 'payment_processing', updated_at = now()
      WHERE id = $1 AND user_id = $2 AND status = 'awaiting_payment'
      RETURNING total_kopecks AS "totalKopecks"`,
    [orderId, actor.id],
  );

  if (!claimed[0]) {
    const { rows } = await pool.query<{ userId: number; status: OrderStatus }>(
      'SELECT user_id AS "userId", status FROM orders WHERE id = $1',
      [orderId],
    );
    const existing = rows[0];
    // Only the buyer pays for their order; to anyone else it does not exist.
    if (!existing || existing.userId !== actor.id) throw notFound('Order not found');
    throw statusConflict(existing.status);
  }

  const amountKopecks = claimed[0].totalKopecks;
  let outcome: PaymentOutcome;
  try {
    const result: ChargeResult = await paymentGateway.charge({
      amountKopecks,
      currency: 'RUB',
      card,
      idempotencyKey: `order-${orderId}-${randomUUID()}`,
      description: `Order #${orderId}`,
    });
    outcome = result;
  } catch (err) {
    console.error(`Payment gateway error for order ${orderId}:`, (err as Error).message);
    outcome = { status: 'error', reason: 'gateway_unavailable' };
  }

  const order = await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO payments (order_id, amount_kopecks, status, provider_payment_id, card_last4, failure_reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        orderId,
        amountKopecks,
        outcome.status,
        'providerPaymentId' in outcome ? outcome.providerPaymentId : null,
        card.number.slice(-4),
        outcome.status === 'succeeded' ? null : outcome.reason,
      ],
    );
    const succeeded = outcome.status === 'succeeded';
    await client.query(
      `UPDATE orders
          SET status = $2,
              paid_at = CASE WHEN $3::boolean THEN now() ELSE paid_at END,
              updated_at = now()
        WHERE id = $1 AND status = 'payment_processing'`,
      [orderId, succeeded ? 'paid' : 'awaiting_payment', succeeded],
    );
    return (await fetchOrder(client, orderId))!;
  });

  if (outcome.status === 'declined') {
    throw new AppError(402, 'payment_declined', 'Payment was declined', { reason: outcome.reason, order });
  }
  if (outcome.status === 'error') {
    throw new AppError(502, 'payment_gateway_error', 'Payment gateway is unavailable, try again later', { order });
  }
  return order;
}
