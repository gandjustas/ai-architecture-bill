import type { PoolClient } from 'pg';
import { query, withTransaction } from '../../db';
import { badRequest, conflict, notFound, paymentRequired } from '../../errors';
import type { AuthUser, OrderStatus } from '../../types';
import { gateway, type CardInput } from '../payments/gateway';

export interface OrderItemView {
  productId: number;
  name: string;
  /** Snapshot of the product price at checkout, in kopecks. */
  unitPrice: number;
  quantity: number;
  /** unitPrice * quantity in kopecks. */
  lineTotal: number;
}

export interface PaymentView {
  id: number;
  status: 'succeeded' | 'declined';
  amount: number;
  cardLast4: string;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface OrderView {
  id: number;
  userId: number;
  status: OrderStatus;
  /** Order total in kopecks. */
  total: number;
  items: OrderItemView[];
  payments: PaymentView[];
  createdAt: string;
}

interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  total: number;
  created_at: Date;
}

interface OrderItemRow {
  order_id: number;
  product_id: number;
  product_name: string;
  unit_price: number;
  quantity: number;
}

interface PaymentRow {
  id: number;
  order_id: number;
  status: 'succeeded' | 'declined';
  amount: number;
  card_last4: string;
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

function mapItems(rows: OrderItemRow[], orderId: number): OrderItemView[] {
  return rows
    .filter((row) => row.order_id === orderId)
    .map((row) => ({
      productId: row.product_id,
      name: row.product_name,
      unitPrice: row.unit_price,
      quantity: row.quantity,
      lineTotal: row.unit_price * row.quantity,
    }));
}

function mapPayments(rows: PaymentRow[], orderId: number): PaymentView[] {
  return rows
    .filter((row) => row.order_id === orderId)
    .map((row) => ({
      id: row.id,
      status: row.status,
      amount: row.amount,
      cardLast4: row.card_last4,
      transactionId: row.transaction_id,
      failureReason: row.failure_reason,
      createdAt: row.created_at.toISOString(),
    }));
}

function mapOrders(orderRows: OrderRow[], itemRows: OrderItemRow[], paymentRows: PaymentRow[]): OrderView[] {
  return orderRows.map((order) => ({
    id: order.id,
    userId: order.user_id,
    status: order.status,
    total: order.total,
    items: mapItems(itemRows, order.id),
    payments: mapPayments(paymentRows, order.id),
    createdAt: order.created_at.toISOString(),
  }));
}

async function loadOrderViews(
  client: PoolClient,
  where: string,
  params: unknown[],
): Promise<OrderView[]> {
  const orders = await client.query<OrderRow>(
    `SELECT id, user_id, status, total, created_at FROM orders ${where} ORDER BY id`,
    params as never[],
  );
  if (orders.rows.length === 0) {
    return [];
  }
  const orderIds = orders.rows.map((row) => row.id);
  const items = await client.query<OrderItemRow>(
    'SELECT order_id, product_id, product_name, unit_price, quantity FROM order_items WHERE order_id = ANY($1) ORDER BY id',
    [orderIds],
  );
  const payments = await client.query<PaymentRow>(
    'SELECT id, order_id, status, amount, card_last4, transaction_id, failure_reason, created_at FROM payments WHERE order_id = ANY($1) ORDER BY id',
    [orderIds],
  );
  return mapOrders(orders.rows, items.rows, payments.rows);
}

/** Creates an order from the user's cart: snapshots prices, deducts stock, clears the cart. */
export async function checkout(userId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const cartIdResult = await client.query<{ id: number }>('SELECT id FROM carts WHERE user_id = $1', [userId]);
    const cartId = cartIdResult.rows[0]?.id;

    let cartItems: { product_id: number; quantity: number; name: string; price: number }[] = [];
    if (cartId !== undefined) {
      const items = await client.query<{
        product_id: number;
        quantity: number;
        name: string;
        price: number;
      }>(
        `SELECT ci.product_id, ci.quantity, p.name, p.price
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = $1
         ORDER BY ci.product_id`,
        [cartId],
      );
      cartItems = items.rows;
    }

    if (cartItems.length === 0) {
      throw badRequest('Cart is empty');
    }

    // Lock products in a deterministic (id) order to avoid deadlocks between
    // concurrent checkouts, then verify the stock is still sufficient.
    // Stock is read under the row lock, so it reflects concurrent commits.
    const productIds = cartItems.map((item) => item.product_id);
    const locked = await client.query<{ id: number; stock: number }>(
      'SELECT id, stock FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE',
      [productIds],
    );
    const lockedById = new Map(locked.rows.map((row) => [row.id, row.stock]));
    for (const item of cartItems) {
      const available = lockedById.get(item.product_id);
      if (available === undefined) {
        throw notFound(`Product ${item.product_id} not found`);
      }
      if (item.quantity > available) {
        throw conflict(
          `Insufficient stock for product "${item.name}": requested ${item.quantity}, available ${available}`,
          { productId: item.product_id },
        );
      }
    }

    const total = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const orderResult = await client.query<OrderRow>(
      `INSERT INTO orders (user_id, status, total)
       VALUES ($1, 'pending_payment', $2)
       RETURNING id, user_id, status, total, created_at`,
      [userId, total],
    );
    const order = orderResult.rows[0];

    for (const item of cartItems) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.product_id, item.name, item.price, item.quantity],
      );
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [item.quantity, item.product_id]);
    }

    await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);

    const [view] = await loadOrderViews(client, 'WHERE id = $1', [order.id]);
    return view;
  });
}

/**
 * Customers see only their own orders, admins see all orders.
 */
export async function listOrders(user: AuthUser): Promise<OrderView[]> {
  return withTransaction(async (client) => {
    if (user.role === 'admin') {
      return loadOrderViews(client, '', []);
    }
    return loadOrderViews(client, 'WHERE user_id = $1', [user.id]);
  });
}

/** Returns the order if the user is allowed to see it, otherwise throws 404. */
export async function getOrderForUser(user: AuthUser, orderId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const where = user.role === 'admin' ? 'WHERE id = $1' : 'WHERE id = $1 AND user_id = $2';
    const params = user.role === 'admin' ? [orderId] : [orderId, user.id];
    const [view] = await loadOrderViews(client, where, params);
    if (!view) {
      throw notFound('Order not found');
    }
    return view;
  });
}

/** Ensures the order exists and belongs to the user (owners only may modify orders). */
async function getOwnedOrder(client: PoolClient, userId: number, orderId: number): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    'SELECT id, user_id, status, total, created_at FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const order = rows[0];
  if (!order || order.user_id !== userId) {
    throw notFound('Order not found');
  }
  return order;
}

export interface PayOrderResult {
  order: OrderView;
  payment: PaymentView;
}

/**
 * Charges the order total through the payment gateway.
 * Only unpaid orders can be paid. Declined attempts are recorded
 * and reported with HTTP 402; the order stays pending so the buyer can retry.
 */
export async function payOrder(userId: number, orderId: number, card: CardInput): Promise<PayOrderResult> {
  return withTransaction<PayOrderResult | { declined: { order: OrderView; payment: PaymentView } }>(
    async (client) => {
      const order = await getOwnedOrder(client, userId, orderId);
      if (order.status !== 'pending_payment') {
        throw conflict(`Order is not awaiting payment (current status: ${order.status})`);
      }

      const charge = gateway.charge(order.total, card);
      const last4 = card.cardNumber.replace(/\s+/g, '').slice(-4);
      const paymentResult = await client.query<PaymentRow>(
        `INSERT INTO payments (order_id, status, amount, card_last4, transaction_id, failure_reason)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, order_id, status, amount, card_last4, transaction_id, failure_reason, created_at`,
        [orderId, charge.status, order.total, last4, charge.transactionId ?? null, charge.failureReason ?? null],
      );
      const payment = mapPayments(paymentResult.rows, orderId)[0];

      const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
      if (!view) {
        throw notFound('Order not found');
      }

      if (charge.status === 'declined') {
        return { declined: { order: view, payment } };
      }

      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
      const [paid] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
      if (!paid) {
        throw notFound('Order not found');
      }
      return { order: paid, payment };
    },
  ).then((result) => {
    if ('declined' in result) {
      throw paymentRequired('Payment declined by gateway', {
        order: result.declined.order,
        payment: result.declined.payment,
      });
    }
    return result;
  });
}

/**
 * Cancels an unpaid order and returns the reserved stock to the warehouse.
 */
export async function cancelOrder(userId: number, orderId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const order = await getOwnedOrder(client, userId, orderId);
    if (order.status !== 'pending_payment') {
      throw conflict(`Only unpaid orders can be cancelled (current status: ${order.status})`);
    }

    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);

    const items = await client.query<{ product_id: number; quantity: number }>(
      'SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
      [orderId],
    );
    for (const item of items.rows) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.quantity, item.product_id]);
    }

    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }
    return view;
  });
}
