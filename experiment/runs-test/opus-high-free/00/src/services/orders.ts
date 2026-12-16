import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../errors';
import type { CardDetails, PaymentGateway } from '../payment/gateway';

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  quantity: number;
  priceKopecks: number;
  subtotalKopecks: number;
}

export interface Order {
  id: number;
  userId: number;
  userEmail: string;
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
  status: 'succeeded' | 'declined';
  cardLast4: string;
  transactionId: string | null;
  declineReason: string | null;
  createdAt: string;
}

interface OrderRow {
  id: number;
  user_id: number;
  email: string;
  status: OrderStatus;
  total_kopecks: number;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
}

interface PaymentRow {
  id: number;
  order_id: number;
  amount_kopecks: number;
  status: 'succeeded' | 'declined';
  card_last4: string;
  transaction_id: string | null;
  decline_reason: string | null;
  created_at: Date;
}

const toPayment = (r: PaymentRow): Payment => ({
  id: r.id,
  orderId: r.order_id,
  amountKopecks: r.amount_kopecks,
  status: r.status,
  cardLast4: r.card_last4,
  transactionId: r.transaction_id,
  declineReason: r.decline_reason,
  createdAt: r.created_at.toISOString(),
});

type Queryable = Pool | PoolClient;

async function loadOrders(db: Queryable, where: string, params: unknown[]): Promise<Order[]> {
  const { rows } = await db.query<OrderRow>(
    `SELECT o.*, u.email FROM orders o JOIN users u ON u.id = o.user_id
     ${where}
     ORDER BY o.id DESC`,
    params,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const items = await db.query<{
    order_id: number;
    product_id: number;
    product_name: string;
    quantity: number;
    price_kopecks: number;
  }>('SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY order_id, product_id', [ids]);
  const byOrder = new Map<number, OrderItem[]>();
  for (const it of items.rows) {
    const list = byOrder.get(it.order_id) ?? [];
    list.push({
      productId: it.product_id,
      name: it.product_name,
      quantity: it.quantity,
      priceKopecks: it.price_kopecks,
      subtotalKopecks: it.price_kopecks * it.quantity,
    });
    byOrder.set(it.order_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userEmail: r.email,
    status: r.status,
    totalKopecks: r.total_kopecks,
    createdAt: r.created_at.toISOString(),
    paidAt: r.paid_at ? r.paid_at.toISOString() : null,
    cancelledAt: r.cancelled_at ? r.cancelled_at.toISOString() : null,
    items: byOrder.get(r.id) ?? [],
  }));
}

/** Customers see only their own orders; administrators see all. */
export async function listOrders(pool: Pool, user: AuthUser, status?: OrderStatus): Promise<Order[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    params.push(user.id);
    conds.push(`o.user_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conds.push(`o.status = $${params.length}`);
  }
  return loadOrders(pool, conds.length ? `WHERE ${conds.join(' AND ')}` : '', params);
}

/** Returns the order if the user may see it; a foreign order is reported as not found. */
export async function getOrder(pool: Pool, user: AuthUser, orderId: number): Promise<Order & { payments: Payment[] }> {
  const [order] = await loadOrders(pool, 'WHERE o.id = $1', [orderId]);
  if (!order || (user.role !== 'admin' && order.userId !== user.id)) {
    throw notFound('Order not found');
  }
  const payments = await pool.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [orderId]);
  return { ...order, payments: payments.rows.map(toPayment) };
}

/**
 * Creates an order from the user's cart. Within one transaction the cart lines and
 * product rows are locked (in product id order, to avoid deadlocks), stock is checked
 * and decremented, prices are snapshotted into the order and the cart is emptied.
 */
export async function placeOrder(pool: Pool, user: AuthUser): Promise<Order> {
  const orderId = await withTransaction(pool, async (client) => {
    const { rows: lines } = await client.query<{
      product_id: number;
      quantity: number;
      name: string;
      price_kopecks: number;
      stock: number;
    }>(
      `SELECT c.product_id, c.quantity, p.name, p.price_kopecks, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1
       ORDER BY p.id
       FOR UPDATE`,
      [user.id],
    );
    if (lines.length === 0) {
      throw badRequest('Cart is empty');
    }

    const shortages = lines
      .filter((l) => l.quantity > l.stock)
      .map((l) => ({ productId: l.product_id, name: l.name, requested: l.quantity, available: l.stock }));
    if (shortages.length > 0) {
      throw conflict('insufficient_stock', 'Not enough stock for some products', shortages);
    }

    const total = lines.reduce((s, l) => s + l.price_kopecks * l.quantity, 0);
    if (!Number.isSafeInteger(total)) {
      throw badRequest('Order total is too large');
    }

    for (const l of lines) {
      await client.query('UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1', [
        l.product_id,
        l.quantity,
      ]);
    }

    const { rows: [order] } = await client.query<{ id: number }>(
      `INSERT INTO orders (user_id, status, total_kopecks) VALUES ($1, 'pending', $2) RETURNING id`,
      [user.id, total],
    );
    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, quantity, price_kopecks)
       SELECT $1, * FROM UNNEST($2::bigint[], $3::text[], $4::int[], $5::bigint[])`,
      [
        order.id,
        lines.map((l) => l.product_id),
        lines.map((l) => l.name),
        lines.map((l) => l.quantity),
        lines.map((l) => l.price_kopecks),
      ],
    );
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return order.id;
  });
  const [order] = await loadOrders(pool, 'WHERE o.id = $1', [orderId]);
  return order;
}

async function lockOrder(client: PoolClient, orderId: number): Promise<{ id: number; user_id: number; status: OrderStatus; total_kopecks: number } | null> {
  const { rows } = await client.query<{ id: number; user_id: number; status: OrderStatus; total_kopecks: number }>(
    'SELECT id, user_id, status, total_kopecks FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  return rows[0] ?? null;
}

function assertTransition(status: OrderStatus, action: 'pay' | 'cancel'): void {
  if (status === 'paid') {
    throw conflict('order_already_paid', action === 'pay' ? 'Order is already paid' : 'A paid order cannot be cancelled');
  }
  if (status === 'cancelled') {
    throw conflict('order_cancelled', 'Order is cancelled');
  }
}

export class PaymentDeclinedError extends HttpError {
  constructor(public readonly payment: Payment) {
    super(402, 'payment_declined', 'Payment was declined', { reason: payment.declineReason, paymentId: payment.id });
  }
}

/**
 * Pays a pending order with a card. The order row stays locked for the duration of the
 * gateway call, so the order cannot be paid twice or cancelled while being paid.
 * A declined attempt is recorded and the order stays pending.
 */
export async function payOrder(
  pool: Pool,
  gateway: PaymentGateway,
  user: AuthUser,
  orderId: number,
  card: CardDetails,
): Promise<{ order: Order; payment: Payment }> {
  const payment = await withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (!order || (order.user_id !== user.id && user.role !== 'admin')) {
      throw notFound('Order not found');
    }
    if (order.user_id !== user.id) {
      throw forbidden('Only the customer who placed the order can pay for it');
    }
    assertTransition(order.status, 'pay');

    const result = await gateway.charge({ orderId, amountKopecks: order.total_kopecks, card });
    const { rows: [row] } = await client.query<PaymentRow>(
      `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, transaction_id, decline_reason)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        orderId,
        order.total_kopecks,
        result.status,
        card.number.slice(-4),
        result.status === 'succeeded' ? result.transactionId : null,
        result.status === 'declined' ? result.reason : null,
      ],
    );
    if (result.status === 'succeeded') {
      await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
    }
    return toPayment(row);
  });

  if (payment.status === 'declined') {
    throw new PaymentDeclinedError(payment);
  }
  const [order] = await loadOrders(pool, 'WHERE o.id = $1', [orderId]);
  return { order, payment };
}

/** Cancels a pending order and returns its items to stock. Owner or admin only. */
export async function cancelOrder(pool: Pool, user: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (!order || (order.user_id !== user.id && user.role !== 'admin')) {
      throw notFound('Order not found');
    }
    assertTransition(order.status, 'cancel');

    // Lock product rows in id order, same as placeOrder, then restore stock.
    await client.query(
      `SELECT p.id FROM products p JOIN order_items oi ON oi.product_id = p.id
       WHERE oi.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [orderId],
    );
    await client.query(
      `UPDATE products p SET stock = p.stock + oi.quantity, updated_at = now()
       FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
      [orderId],
    );
    await client.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [orderId]);
  });
  const [order] = await loadOrders(pool, 'WHERE o.id = $1', [orderId]);
  return order;
}
