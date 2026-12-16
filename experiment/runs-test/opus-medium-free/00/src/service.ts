import bcrypt from 'bcryptjs';
import { Pool, PoolClient } from 'pg';
import { AuthUser, Role } from './auth';
import { withTransaction } from './db';
import { badRequest, conflict, forbidden, HttpError, notFound, unauthorized } from './errors';
import { CardDetails, PaymentGateway } from './payment';

type Queryable = Pool | PoolClient;

export interface Product {
  id: number;
  name: string;
  description: string;
  priceKopecks: number;
  stock: number;
}

export interface CartLine {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
  available: number;
}

export interface Cart {
  items: CartLine[];
  totalKopecks: number;
}

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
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

const PG_UNIQUE_VIOLATION = '23505';

/* ---------------------------------- users --------------------------------- */

export async function createUser(db: Queryable, email: string, password: string, role: Role = 'customer'): Promise<AuthUser> {
  const normalized = email.trim().toLowerCase();
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await db.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role',
      [normalized, hash, role],
    );
    return { id: Number(rows[0].id), email: rows[0].email, role: rows[0].role };
  } catch (err) {
    if ((err as { code?: string }).code === PG_UNIQUE_VIOLATION) {
      throw conflict('User with this email already exists', 'email_taken');
    }
    throw err;
  }
}

export async function verifyCredentials(db: Queryable, email: string, password: string): Promise<AuthUser> {
  const { rows } = await db.query('SELECT id, email, role, password_hash FROM users WHERE email = $1', [
    email.trim().toLowerCase(),
  ]);
  const row = rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    throw unauthorized('Invalid email or password');
  }
  return { id: Number(row.id), email: row.email, role: row.role };
}

/** Creates the admin from env on startup if it does not exist yet. */
export async function ensureAdmin(db: Queryable, email?: string, password?: string): Promise<void> {
  if (!email || !password) return;
  const { rowCount } = await db.query('SELECT 1 FROM users WHERE email = $1', [email.trim().toLowerCase()]);
  if (!rowCount) await createUser(db, email, password, 'admin');
}

/* -------------------------------- products -------------------------------- */

function mapProduct(r: Record<string, unknown>): Product {
  return {
    id: Number(r.id),
    name: String(r.name),
    description: String(r.description),
    priceKopecks: Number(r.price_kopecks),
    stock: Number(r.stock),
  };
}

export async function listProducts(db: Queryable): Promise<Product[]> {
  const { rows } = await db.query('SELECT * FROM products ORDER BY id');
  return rows.map(mapProduct);
}

export async function getProduct(db: Queryable, id: number): Promise<Product> {
  const { rows } = await db.query('SELECT * FROM products WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Product not found');
  return mapProduct(rows[0]);
}

export async function createProduct(
  db: Queryable,
  p: { name: string; description: string; priceKopecks: number; stock: number },
): Promise<Product> {
  const { rows } = await db.query(
    'INSERT INTO products (name, description, price_kopecks, stock) VALUES ($1, $2, $3, $4) RETURNING *',
    [p.name, p.description, p.priceKopecks, p.stock],
  );
  return mapProduct(rows[0]);
}

export async function updateProduct(
  db: Queryable,
  id: number,
  p: Partial<{ name: string; description: string; priceKopecks: number; stock: number }>,
): Promise<Product> {
  const { rows } = await db.query(
    `UPDATE products SET
       name = COALESCE($2, name),
       description = COALESCE($3, description),
       price_kopecks = COALESCE($4, price_kopecks),
       stock = COALESCE($5, stock)
     WHERE id = $1 RETURNING *`,
    [id, p.name ?? null, p.description ?? null, p.priceKopecks ?? null, p.stock ?? null],
  );
  if (!rows[0]) throw notFound('Product not found');
  return mapProduct(rows[0]);
}

/* ---------------------------------- cart ---------------------------------- */

export async function getCart(db: Queryable, userId: number): Promise<Cart> {
  const { rows } = await db.query(
    `SELECT c.product_id, c.quantity, p.name, p.price_kopecks, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
      WHERE c.user_id = $1 ORDER BY c.product_id`,
    [userId],
  );
  const items: CartLine[] = rows.map((r) => ({
    productId: Number(r.product_id),
    name: r.name,
    priceKopecks: Number(r.price_kopecks),
    quantity: Number(r.quantity),
    lineTotalKopecks: Number(r.price_kopecks) * Number(r.quantity),
    available: Number(r.stock),
  }));
  return { items, totalKopecks: items.reduce((s, i) => s + i.lineTotalKopecks, 0) };
}

async function ensureStock(db: Queryable, productId: number, quantity: number): Promise<void> {
  const product = await getProduct(db, productId);
  if (quantity > product.stock) {
    throw conflict(`Insufficient stock for product ${productId}: requested ${quantity}, available ${product.stock}`, 'insufficient_stock');
  }
}

/** Adds quantity to the cart line (creating it if needed). */
export async function addToCart(pool: Pool, userId: number, productId: number, quantity: number): Promise<Cart> {
  await withTransaction(pool, async (c) => {
    const { rows } = await c.query('SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2 FOR UPDATE', [
      userId,
      productId,
    ]);
    const newQty = (rows[0] ? Number(rows[0].quantity) : 0) + quantity;
    await ensureStock(c, productId, newQty);
    await c.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, newQty],
    );
  });
  return getCart(pool, userId);
}

/** Sets the exact quantity of a cart line; 0 removes it. */
export async function setCartQuantity(pool: Pool, userId: number, productId: number, quantity: number): Promise<Cart> {
  if (quantity === 0) {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  } else {
    await ensureStock(pool, productId, quantity);
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
  }
  return getCart(pool, userId);
}

export async function removeFromCart(pool: Pool, userId: number, productId: number): Promise<Cart> {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  return getCart(pool, userId);
}

export async function clearCart(pool: Pool, userId: number): Promise<Cart> {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  return getCart(pool, userId);
}

/* --------------------------------- orders --------------------------------- */

async function loadOrders(db: Queryable, where: string, params: unknown[]): Promise<Order[]> {
  const { rows } = await db.query(`SELECT * FROM orders ${where} ORDER BY id DESC`, params);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const items = await db.query(
    'SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY order_id, product_id',
    [ids],
  );
  const byOrder = new Map<number, OrderItem[]>();
  for (const it of items.rows) {
    const list = byOrder.get(Number(it.order_id)) ?? [];
    list.push({
      productId: Number(it.product_id),
      name: it.product_name,
      priceKopecks: Number(it.price_kopecks),
      quantity: Number(it.quantity),
      lineTotalKopecks: Number(it.price_kopecks) * Number(it.quantity),
    });
    byOrder.set(Number(it.order_id), list);
  }
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  return rows.map((r) => ({
    id: Number(r.id),
    userId: Number(r.user_id),
    status: r.status,
    totalKopecks: Number(r.total_kopecks),
    createdAt: iso(r.created_at)!,
    paidAt: iso(r.paid_at),
    cancelledAt: iso(r.cancelled_at),
    items: byOrder.get(Number(r.id)) ?? [],
  }));
}

export async function listOrders(db: Queryable, user: AuthUser): Promise<Order[]> {
  return user.role === 'admin' ? loadOrders(db, '', []) : loadOrders(db, 'WHERE user_id = $1', [user.id]);
}

export async function getOrder(db: Queryable, user: AuthUser, orderId: number): Promise<Order> {
  const [order] = await loadOrders(db, 'WHERE id = $1', [orderId]);
  // Do not reveal existence of other users' orders.
  if (!order || (user.role !== 'admin' && order.userId !== user.id)) throw notFound('Order not found');
  return order;
}

/**
 * Creates an order from the cart: locks the involved products, checks stock,
 * decrements it, snapshots prices and empties the cart — all in one transaction.
 */
export async function checkout(pool: Pool, userId: number): Promise<Order> {
  const orderId = await withTransaction(pool, async (c) => {
    const cart = await c.query(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id FOR UPDATE',
      [userId],
    );
    if (cart.rows.length === 0) throw badRequest('Cart is empty');

    const productIds = cart.rows.map((r) => Number(r.product_id));
    // Lock in a stable order to avoid deadlocks between concurrent checkouts.
    const prod = await c.query(
      'SELECT id, name, price_kopecks, stock FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE',
      [productIds],
    );
    const products = new Map(prod.rows.map((p) => [Number(p.id), p]));

    let total = 0;
    for (const line of cart.rows) {
      const p = products.get(Number(line.product_id));
      const qty = Number(line.quantity);
      if (!p) throw conflict(`Product ${line.product_id} no longer exists`, 'product_unavailable');
      if (Number(p.stock) < qty) {
        throw conflict(
          `Insufficient stock for "${p.name}": requested ${qty}, available ${p.stock}`,
          'insufficient_stock',
        );
      }
      total += Number(p.price_kopecks) * qty;
    }

    const { rows } = await c.query(
      "INSERT INTO orders (user_id, status, total_kopecks) VALUES ($1, 'pending', $2) RETURNING id",
      [userId, total],
    );
    const id = Number(rows[0].id);

    for (const line of cart.rows) {
      const p = products.get(Number(line.product_id))!;
      const qty = Number(line.quantity);
      await c.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [p.id, qty]);
      await c.query(
        'INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity) VALUES ($1, $2, $3, $4, $5)',
        [id, p.id, p.name, p.price_kopecks, qty],
      );
    }
    await c.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    return id;
  });
  const [order] = await loadOrders(pool, 'WHERE id = $1', [orderId]);
  return order;
}

async function lockOrder(c: PoolClient, user: AuthUser, orderId: number) {
  const { rows } = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  const order = rows[0];
  if (!order || (user.role !== 'admin' && Number(order.user_id) !== user.id)) throw notFound('Order not found');
  return order as { id: string; user_id: string; status: OrderStatus; total_kopecks: number };
}

/** Cancels a pending order and returns its items to stock. */
export async function cancelOrder(pool: Pool, user: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(pool, async (c) => {
    const order = await lockOrder(c, user, orderId);
    if (order.status !== 'pending') {
      throw conflict(`Only unpaid orders can be cancelled (status: ${order.status})`, 'invalid_status');
    }
    const items = await c.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id', [
      orderId,
    ]);
    for (const it of items.rows) {
      await c.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [it.product_id, it.quantity]);
    }
    await c.query("UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [orderId]);
  });
  return getOrder(pool, user, orderId);
}

export class PaymentDeclinedError extends HttpError {
  constructor(reason: string) {
    super(402, reason, 'payment_declined');
  }
}

/**
 * Pays a pending order by card via the gateway. The order row is locked for the
 * duration of the charge, so concurrent pay/cancel requests cannot interleave.
 */
export async function payOrder(
  pool: Pool,
  gateway: PaymentGateway,
  user: AuthUser,
  orderId: number,
  card: CardDetails,
): Promise<Order> {
  const declined = await withTransaction(pool, async (c) => {
    const order = await lockOrder(c, user, orderId);
    if (Number(order.user_id) !== user.id) throw forbidden('Only the order owner can pay for it');
    if (order.status !== 'pending') {
      throw conflict(`Order cannot be paid (status: ${order.status})`, 'invalid_status');
    }
    const amount = Number(order.total_kopecks);
    const result = await gateway.charge({
      amountKopecks: amount,
      currency: 'RUB',
      card,
      description: `Order #${orderId}`,
    });
    const last4 = card.number.slice(-4);
    if (!result.success) {
      await c.query(
        "INSERT INTO payments (order_id, amount_kopecks, status, card_last4, error) VALUES ($1, $2, 'declined', $3, $4)",
        [orderId, amount, last4, result.reason],
      );
      return result.reason;
    }
    await c.query(
      "INSERT INTO payments (order_id, amount_kopecks, status, transaction_id, card_last4) VALUES ($1, $2, 'succeeded', $3, $4)",
      [orderId, amount, result.transactionId, last4],
    );
    await c.query("UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1", [orderId]);
    return null;
  });
  if (declined) throw new PaymentDeclinedError(declined);
  return getOrder(pool, user, orderId);
}
