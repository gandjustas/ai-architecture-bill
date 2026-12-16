import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { User } from './auth';
import { transaction } from './db';
import { HttpError } from './http';

type Database = Pool | PoolClient;
type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

interface CartLine {
  productId: string;
  name: string;
  priceCents: number;
  stock: number;
  quantity: number;
}

interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  totalCents: number;
  paymentReference: string | null;
  createdAt: Date;
  items: Omit<CartLine, 'stock'>[];
}

const cartQuery = `
  SELECT p.id AS "productId", p.name, p.price_cents AS "priceCents", p.stock, c.quantity
  FROM cart_items c JOIN products p ON p.id = c.product_id
  WHERE c.user_id = $1 ORDER BY p.id
`;

function cartTotal(items: CartLine[]): bigint {
  return items.reduce((total, item) => total + BigInt(item.priceCents) * BigInt(item.quantity), 0n);
}

function totalAsNumber(total: bigint): number {
  if (total > Number.MAX_SAFE_INTEGER) throw new HttpError(422, 'Cart total exceeds the supported limit');
  return Number(total);
}

export async function getCart(pool: Pool, userId: string) {
  const { rows: items } = await pool.query<CartLine>(cartQuery, [userId]);
  return { items, totalCents: totalAsNumber(cartTotal(items)) };
}

async function lockCart(client: PoolClient, userId: string) {
  await client.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
}

export async function changeCart(pool: Pool, userId: string, productId: string, quantity: number) {
  await transaction(pool, async client => {
    await lockCart(client, userId);
    if (quantity === 0) {
      await client.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
      return;
    }
    const { rows: [product] } = await client.query<{ stock: number }>(
      'SELECT stock FROM products WHERE id = $1', [productId],
    );
    if (!product) throw new HttpError(404, 'Product not found');
    if (quantity > product.stock) throw new HttpError(409, 'Insufficient stock');
    await client.query(`
      INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity
    `, [userId, productId, quantity]);
  });
}

const orderQuery = `
  SELECT o.id, o.user_id AS "userId", o.status, o.total_cents::double precision AS "totalCents",
         o.payment_reference AS "paymentReference", o.created_at AS "createdAt",
         (SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name,
           'priceCents', i.price_cents, 'quantity', i.quantity) ORDER BY i.product_id)
          FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o
`;

export async function listOrders(pool: Pool, user: User): Promise<Order[]> {
  const filter = user.role === 'admin' ? '' : 'WHERE o.user_id = $1';
  const values = user.role === 'admin' ? [] : [user.id];
  const { rows } = await pool.query<Order>(`${orderQuery} ${filter} ORDER BY o.created_at DESC, o.id DESC`, values);
  return rows;
}

export async function getOrder(db: Database, orderId: string, user?: User): Promise<Order> {
  const ownOrdersOnly = user?.role === 'customer';
  const filter = ownOrdersOnly ? 'AND o.user_id = $2' : '';
  const params = ownOrdersOnly ? [orderId, user.id] : [orderId];
  const { rows: [order] } = await db.query<Order>(`${orderQuery} WHERE o.id = $1 ${filter}`, params);
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

export async function checkout(pool: Pool, userId: string): Promise<Order> {
  return transaction(pool, async client => {
    await lockCart(client, userId);
    const { rows: items } = await client.query<CartLine>(`${cartQuery} FOR NO KEY UPDATE OF p`, [userId]);
    if (items.length === 0) throw new HttpError(409, 'Cart is empty');
    if (items.some(item => item.quantity > item.stock)) throw new HttpError(409, 'Insufficient stock');

    const total = totalAsNumber(cartTotal(items));
    const { rows: [order] } = await client.query<{ id: string }>(
      'INSERT INTO orders (user_id, total_cents) VALUES ($1, $2) RETURNING id', [userId, total],
    );
    await client.query(`
      INSERT INTO order_items (order_id, product_id, name, price_cents, quantity)
      SELECT $2, p.id, p.name, p.price_cents, c.quantity
      FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.user_id = $1
    `, [userId, order.id]);
    await client.query(`
      UPDATE products p SET stock = p.stock - i.quantity
      FROM order_items i WHERE i.order_id = $1 AND p.id = i.product_id
    `, [order.id]);
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    return getOrder(client, order.id);
  });
}

function chargeCard(cardToken: string): string {
  if (cardToken !== 'tok_visa') throw new HttpError(402, 'Card payment declined');
  return randomUUID();
}

export async function changeOrderStatus(
  pool: Pool, userId: string, orderId: string,
  action: { status: 'paid'; cardToken: string } | { status: 'cancelled' },
): Promise<Order> {
  return transaction(pool, async client => {
    const { rows: [order] } = await client.query<{ status: OrderStatus }>(
      'SELECT status FROM orders WHERE id = $1 AND user_id = $2 FOR NO KEY UPDATE', [orderId, userId],
    );
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status === action.status) return getOrder(client, orderId);
    if (order.status !== 'pending_payment') throw new HttpError(409, 'Order is no longer awaiting payment');

    if (action.status === 'paid') {
      const reference = chargeCard(action.cardToken);
      await client.query("UPDATE orders SET status = 'paid', payment_reference = $2 WHERE id = $1", [orderId, reference]);
    } else {
      await client.query(`
        SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
        WHERE i.order_id = $1 ORDER BY p.id FOR NO KEY UPDATE OF p
      `, [orderId]);
      await client.query(`
        UPDATE products p SET stock = p.stock + i.quantity
        FROM order_items i WHERE i.order_id = $1 AND p.id = i.product_id
      `, [orderId]);
      await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    }
    return getOrder(client, orderId);
  });
}
