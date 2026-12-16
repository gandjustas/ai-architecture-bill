import bcrypt from 'bcryptjs';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from './auth';
import { can, canInRegion, Permission, Role } from './permissions';
import { ShippingAddress } from './regions';
import { withTransaction } from './db';
import { badRequest, conflict, forbidden, HttpError, notFound, unauthorized } from './errors';
import { Currency, formatMoney, MIN_PAYMENT_AMOUNT } from './currency';
import { CardDetails, PaymentGateway } from './payment';
import { InvalidPromoCodeError, normalizePromoCode, priceOrder, Pricing } from './pricing';
import { Notifier } from './notifier';
import { kopecksToPayPalValue, PayPalApiError, PayPalClient, payPalValueToKopecks } from './paypal';

type Queryable = Pool | PoolClient;

/*
 * Money: every *Kopecks field holds an integer amount in minor units of the
 * accompanying `currency` (kopecks for RUB, cents for USD/EUR).
 */

export interface Product {
  id: number;
  name: string;
  description: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
}

export interface CartLine {
  productId: number;
  name: string;
  priceKopecks: number;
  currency: Currency;
  quantity: number;
  lineTotalKopecks: number;
  available: number;
}

export interface Cart {
  items: CartLine[];
  /** Currency of the cart; null when the cart is empty. */
  currency: Currency | null;
  totalKopecks: number;
}

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
  /** Units already returned by partial refunds. */
  returnedQuantity: number;
}

export interface Order {
  id: number;
  userId: number;
  status: OrderStatus;
  currency: Currency;
  /** Σ price × quantity. */
  subtotalKopecks: number;
  discountKopecks: number;
  discount: Pricing['discount'];
  /** Promo code entered at checkout (null if none). */
  promoCode: string | null;
  /** Amount to pay: subtotal − discount. Payments, refunds and the minimum-amount rule use this. */
  totalKopecks: number;
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  deliveredAt: string | null;
  refundedAt: string | null;
  /** «Сборка начата»: once true, the order can no longer be cancelled. */
  assemblyStarted: boolean;
  assemblyStartedAt: string | null;
  cancelReason: string | null;
  cancelledBy: number | null;
  /** Method of the payments that paid the order: 'mixed' when several methods were used. */
  paymentMethod: PaymentMethod | 'mixed' | null;
  /** Sum of successful (not refunded) payments. */
  paidKopecks: number;
  /** Money returned to the buyer so far (partial refunds and the refund on cancellation). */
  refundedKopecks: number;
  /** Address entered at checkout; null only for orders created before regions existed. */
  shippingAddress: ShippingAddress | null;
  /** Delivery region (from the shipping address); staff access is scoped by it. */
  shippingRegion: string | null;
  /** What is still to be paid (0 once paid; 0 for cancelled orders). */
  remainingKopecks: number;
  items: OrderItem[];
}

const PG_UNIQUE_VIOLATION = '23505';

/* ---------------------------------- users --------------------------------- */

export async function createUser(
  db: Queryable,
  email: string,
  password: string,
  role: Role = 'customer',
  region: string | null = null,
): Promise<AuthUser> {
  const normalized = email.trim().toLowerCase();
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await db.query(
      'INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, email, role, region',
      [normalized, hash, role, region],
    );
    return { id: Number(rows[0].id), email: rows[0].email, role: rows[0].role, region: rows[0].region };
  } catch (err) {
    if ((err as { code?: string }).code === PG_UNIQUE_VIOLATION) {
      throw conflict('User with this email already exists', 'email_taken');
    }
    throw err;
  }
}

export async function verifyCredentials(db: Queryable, email: string, password: string): Promise<AuthUser> {
  const { rows } = await db.query('SELECT id, email, role, region, password_hash FROM users WHERE email = $1', [
    email.trim().toLowerCase(),
  ]);
  const row = rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    throw unauthorized('Invalid email or password');
  }
  return { id: Number(row.id), email: row.email, role: row.role, region: row.region };
}

/** Creates the admin from env on startup if it does not exist yet. */
export async function ensureAdmin(db: Queryable, email?: string, password?: string, region?: string): Promise<void> {
  if (!email || !password) return;
  const { rowCount } = await db.query('SELECT 1 FROM users WHERE email = $1', [email.trim().toLowerCase()]);
  if (!rowCount) await createUser(db, email, password, 'admin', region ? region.trim().toUpperCase() : null);
}

/* -------------------------------- products -------------------------------- */

function mapProduct(r: Record<string, unknown>): Product {
  return {
    id: Number(r.id),
    name: String(r.name),
    description: String(r.description),
    priceKopecks: Number(r.price_kopecks),
    currency: r.currency as Currency,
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
  p: { name: string; description: string; priceKopecks: number; currency: Currency; stock: number },
): Promise<Product> {
  const { rows } = await db.query(
    'INSERT INTO products (name, description, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [p.name, p.description, p.priceKopecks, p.currency, p.stock],
  );
  return mapProduct(rows[0]);
}

export async function updateProduct(
  db: Queryable,
  id: number,
  p: Partial<{ name: string; description: string; priceKopecks: number; currency: Currency; stock: number }>,
): Promise<Product> {
  const { rows } = await db.query(
    `UPDATE products SET
       name = COALESCE($2, name),
       description = COALESCE($3, description),
       price_kopecks = COALESCE($4, price_kopecks),
       stock = COALESCE($5, stock),
       currency = COALESCE($6, currency)
     WHERE id = $1 RETURNING *`,
    [id, p.name ?? null, p.description ?? null, p.priceKopecks ?? null, p.stock ?? null, p.currency ?? null],
  );
  if (!rows[0]) throw notFound('Product not found');
  return mapProduct(rows[0]);
}

/* ---------------------------------- cart ---------------------------------- */

export async function getCart(db: Queryable, userId: number): Promise<Cart> {
  const { rows } = await db.query(
    `SELECT c.product_id, c.quantity, p.name, p.price_kopecks, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
      WHERE c.user_id = $1 ORDER BY c.product_id`,
    [userId],
  );
  const items: CartLine[] = rows.map((r) => ({
    productId: Number(r.product_id),
    name: r.name,
    priceKopecks: Number(r.price_kopecks),
    currency: r.currency,
    quantity: Number(r.quantity),
    lineTotalKopecks: Number(r.price_kopecks) * Number(r.quantity),
    available: Number(r.stock),
  }));
  // A cart normally holds one currency; it can only become mixed if an admin later
  // changes a product's currency. Checkout rejects such a cart.
  const currency = items[0]?.currency ?? null;
  return { items, currency, totalKopecks: items.reduce((s, i) => s + i.lineTotalKopecks, 0) };
}

/**
 * Validates that `quantity` of the product can be put into the user's cart: enough
 * stock, and the same currency as the other items (one order = one currency).
 * Must run inside a transaction; the user row lock serializes cart changes per user.
 */
async function checkCartLine(c: PoolClient, userId: number, productId: number, quantity: number): Promise<void> {
  await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
  const product = await getProduct(c, productId);
  if (quantity > product.stock) {
    throw conflict(
      `Insufficient stock for product ${productId}: requested ${quantity}, available ${product.stock}`,
      'insufficient_stock',
    );
  }
  const { rows } = await c.query(
    `SELECT DISTINCT p.currency FROM cart_items ci JOIN products p ON p.id = ci.product_id
      WHERE ci.user_id = $1 AND ci.product_id <> $2`,
    [userId, productId],
  );
  const other = rows.map((r) => r.currency as Currency).find((cur) => cur !== product.currency);
  if (other) {
    throw conflict(
      `Cannot mix currencies in one order: cart is in ${other}, product is priced in ${product.currency}`,
      'currency_mismatch',
    );
  }
}

const UPSERT_CART_LINE = `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
  ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`;

/** Adds quantity to the cart line (creating it if needed). */
export async function addToCart(pool: Pool, userId: number, productId: number, quantity: number): Promise<Cart> {
  await withTransaction(pool, async (c) => {
    const { rows } = await c.query('SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2', [
      userId,
      productId,
    ]);
    const newQty = (rows[0] ? Number(rows[0].quantity) : 0) + quantity;
    await checkCartLine(c, userId, productId, newQty);
    await c.query(UPSERT_CART_LINE, [userId, productId, newQty]);
  });
  return getCart(pool, userId);
}

/** Sets the exact quantity of a cart line; 0 removes it. */
export async function setCartQuantity(pool: Pool, userId: number, productId: number, quantity: number): Promise<Cart> {
  if (quantity === 0) {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  } else {
    await withTransaction(pool, async (c) => {
      await checkCartLine(c, userId, productId, quantity);
      await c.query(UPSERT_CART_LINE, [userId, productId, quantity]);
    });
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
  const { rows } = await db.query(
    `SELECT orders.*,
            (SELECT COALESCE(SUM(p.amount_kopecks), 0) FROM payments p
              WHERE p.order_id = orders.id AND p.status = 'succeeded')::bigint AS paid_kopecks,
            (SELECT COALESCE(SUM(rf.amount_kopecks), 0) FROM refunds rf
              WHERE rf.order_id = orders.id AND rf.status = 'succeeded')::bigint AS refunded_kopecks
       FROM orders ${where} ORDER BY id DESC`,
    params,
  );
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
      returnedQuantity: Number(it.returned_quantity),
    });
    byOrder.set(Number(it.order_id), list);
  }
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  return rows.map((r) => ({
    id: Number(r.id),
    userId: Number(r.user_id),
    status: r.status,
    currency: r.currency,
    subtotalKopecks: Number(r.subtotal_kopecks),
    discountKopecks: Number(r.discount_kopecks),
    discount: r.discount_type
      ? { type: r.discount_type, percent: Number(r.discount_percent), promoCode: r.discount_type === 'promo' ? r.promo_code : null }
      : null,
    promoCode: r.promo_code ?? null,
    totalKopecks: Number(r.total_kopecks),
    paidKopecks: Number(r.paid_kopecks),
    refundedKopecks: Number(r.refunded_kopecks),
    remainingKopecks: r.status === 'pending' ? Math.max(Number(r.total_kopecks) - Number(r.paid_kopecks), 0) : 0,
    createdAt: iso(r.created_at)!,
    paidAt: iso(r.paid_at),
    cancelledAt: iso(r.cancelled_at),
    deliveredAt: iso(r.delivered_at),
    refundedAt: iso(r.refunded_at),
    assemblyStarted: r.assembly_started_at !== null,
    assemblyStartedAt: iso(r.assembly_started_at),
    cancelReason: r.cancel_reason ?? null,
    cancelledBy: r.cancelled_by === null ? null : Number(r.cancelled_by),
    paymentMethod: r.payment_method ?? null,
    shippingAddress: r.shipping_address ?? null,
    shippingRegion: r.shipping_region ?? null,
    items: byOrder.get(Number(r.id)) ?? [],
  }));
}

/** Who may see orders: shoppers (their own) or staff allowed to read orders (of their region). */
function assertCanSeeOrders(user: AuthUser): void {
  if (!can(user, 'orders:read:any') && !can(user, 'shop')) throw forbidden('Not allowed to view orders');
}

/** Customers: their own orders. Managers/admins: orders shipped to their region (none without a region). */
export async function listOrders(db: Queryable, user: AuthUser): Promise<Order[]> {
  assertCanSeeOrders(user);
  if (can(user, 'orders:read:any')) {
    if (!user.region) return [];
    return loadOrders(db, 'WHERE shipping_region = $1', [user.region]);
  }
  return loadOrders(db, 'WHERE user_id = $1', [user.id]);
}

export async function getOrder(db: Queryable, user: AuthUser, orderId: number): Promise<Order> {
  assertCanSeeOrders(user);
  const [order] = await loadOrders(db, 'WHERE id = $1', [orderId]);
  // Do not reveal existence of other users' orders.
  if (!order || (order.userId !== user.id && !canInRegion(user, 'orders:read:any', order.shippingRegion))) {
    throw notFound('Order not found');
  }
  return order;
}

/**
 * Creates an order from the cart: locks the involved products, checks stock,
 * decrements it, snapshots prices and empties the cart — all in one transaction.
 */
export async function checkout(
  pool: Pool,
  userId: number,
  shippingAddress: ShippingAddress,
  promoCode?: string,
): Promise<Order> {
  const orderId = await withTransaction(pool, async (c) => {
    const cart = await c.query(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id FOR UPDATE',
      [userId],
    );
    if (cart.rows.length === 0) throw badRequest('Cart is empty');

    const productIds = cart.rows.map((r) => Number(r.product_id));
    // Lock in a stable order to avoid deadlocks between concurrent checkouts.
    const prod = await c.query(
      'SELECT id, name, price_kopecks, currency, stock FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE',
      [productIds],
    );
    const products = new Map(prod.rows.map((p) => [Number(p.id), p]));

    // One order = one currency.
    const currencies = [...new Set(prod.rows.map((p) => p.currency as Currency))];
    if (currencies.length > 1) {
      throw conflict(
        `Cannot mix currencies in one order (cart contains ${currencies.sort().join(', ')})`,
        'currency_mismatch',
      );
    }
    const currency = currencies[0];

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

    let pricing;
    try {
      pricing = priceOrder(total, currency, promoCode);
    } catch (err) {
      if (err instanceof InvalidPromoCodeError) throw badRequest(err.message, 'invalid_promo_code');
      throw err;
    }

    const { rows } = await c.query(
      `INSERT INTO orders (user_id, status, currency, subtotal_kopecks, discount_kopecks, total_kopecks,
                           discount_type, discount_percent, promo_code, shipping_address, shipping_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        userId,
        currency,
        pricing.subtotalKopecks,
        pricing.discountKopecks,
        pricing.totalKopecks,
        pricing.discount?.type ?? null,
        pricing.discount?.percent ?? null,
        // Keep the code the buyer entered even if the volume discount won.
        promoCode === undefined ? null : normalizePromoCode(promoCode),
        JSON.stringify(shippingAddress),
        // The order's region is the region of the shipping address.
        shippingAddress.region,
      ],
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

/**
 * Locks an order for a state change. The owner may always act on it; anyone else
 * needs `anyPermission`. Users who can see the order but may not act get 403,
 * everybody else 404 (so other people's orders are not revealed).
 */
export async function lockOrder(c: PoolClient, user: AuthUser, orderId: number, anyPermission: Permission | null) {
  const { rows } = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  const order = rows[0];
  const isOwner = order && Number(order.user_id) === user.id;
  const region = order ? (order.shipping_region as string | null) : null;
  if (order && !isOwner && !(anyPermission && canInRegion(user, anyPermission, region))) {
    // Staff who can see this order (same region) but may not do this get 403; others must not learn it exists.
    if (canInRegion(user, 'orders:read:any', region)) throw forbidden('Not allowed to perform this action on the order');
    throw notFound('Order not found');
  }
  if (!order) throw notFound('Order not found');
  return order as {
    id: string;
    user_id: string;
    status: OrderStatus;
    currency: Currency;
    total_kopecks: number;
    subtotal_kopecks: number;
    shipping_region: string | null;
    assembly_started_at: Date | null;
  };
}

/**
 * Marks that assembly (picking/packing) of an order has started. Possible for
 * paid and not-yet-paid orders; from then on the order can no longer be cancelled.
 */
export async function startAssembly(pool: Pool, actor: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(pool, async (c) => {
    const order = await lockOrder(c, actor, orderId, 'orders:assemble');
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw conflict(`Assembly cannot start for a ${order.status} order`, 'invalid_status');
    }
    if (order.assembly_started_at) throw conflict('Assembly has already started', 'assembly_already_started');
    await c.query('UPDATE orders SET assembly_started_at = now() WHERE id = $1', [orderId]);
  });
  return getOrder(pool, actor, orderId);
}

/** Admin marks a paid order as delivered. Delivered orders can no longer be cancelled. */
export async function markDelivered(pool: Pool, admin: AuthUser, orderId: number): Promise<Order> {
  await withTransaction(pool, async (c) => {
    const order = await lockOrder(c, admin, orderId, 'orders:deliver');
    if (order.status !== 'paid') {
      throw conflict(`Only paid orders can be delivered (status: ${order.status})`, 'invalid_status');
    }
    // A delivered order has necessarily been assembled.
    await c.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now(),
              assembly_started_at = COALESCE(assembly_started_at, now())
        WHERE id = $1`,
      [orderId],
    );
  });
  return getOrder(pool, admin, orderId);
}

export interface PaymentProviders {
  cardGateway: PaymentGateway;
  paypal: PayPalClient;
}

export interface RefundInfo {
  id: number;
  paymentId: number;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  providerRef: string;
  reason: string;
}

export interface CancelResult {
  order: Order;
  /** One refund per successful payment of the order (empty if nothing was paid). */
  refunds: RefundInfo[];
}

export type ProviderRefund = { ok: true; providerRef: string } | { ok: false; reason: string };

/**
 * Refunds `amount` of a succeeded payment through the provider that took it.
 * `key` makes the provider call idempotent; `note` is shown to a PayPal payer.
 */
export async function refundWithProvider(
  providers: PaymentProviders,
  payment: Record<string, unknown>,
  amount: number,
  reason: string,
  key: string,
  note: string,
): Promise<ProviderRefund> {
  if (payment.method === 'card') {
    const r = await providers.cardGateway.refund({
      transactionId: String(payment.transaction_id),
      amountKopecks: amount,
      currency: payment.currency as Currency,
      reason,
      idempotencyKey: key,
    });
    return r.success ? { ok: true, providerRef: r.refundId } : { ok: false, reason: r.reason };
  }
  try {
    const r = await providers.paypal.refundCapture(
      String(payment.transaction_id),
      {
        amount: { currency_code: String(payment.currency), value: kopecksToPayPalValue(amount) },
        // PayPal limits note_to_payer to 255 characters.
        note_to_payer: note.slice(0, 255),
      },
      key,
    );
    if (r.status === 'COMPLETED' || r.status === 'PENDING') return { ok: true, providerRef: r.id };
    return { ok: false, reason: `PayPal refund ${r.status.toLowerCase()}` };
  } catch (err) {
    if (err instanceof PayPalApiError) return { ok: false, reason: `PayPal refund failed: ${err.issue ?? err.name}` };
    throw err;
  }
}

export class RefundFailedError extends HttpError {
  constructor(reason: string, refunded: number, total: number) {
    super(
      502,
      `Refund failed, order was not cancelled (${refunded} of ${total} payments refunded; retry to refund the rest): ${reason}`,
      'refund_failed',
    );
  }
}

/**
 * Cancels an order whose assembly has not started yet (paid, partially paid or unpaid).
 * Every successful payment is refunded through the provider that took it. The
 * canceller must give a reason; it is stored on the order and the refunds and sent
 * to the buyer. Items are returned to stock and the buyer is notified.
 *
 * If a refund fails, the refunds already made stay recorded (the money has moved),
 * the order is not cancelled and drops back to `pending` if it is no longer fully
 * covered; retrying the cancellation refunds the remaining payments.
 */
export async function cancelOrder(
  pool: Pool,
  providers: PaymentProviders,
  notifier: Notifier,
  user: AuthUser,
  orderId: number,
  reason: string,
): Promise<CancelResult> {
  const outcome = await withTransaction(pool, async (c) => {
    // Owners cancel their own orders; cancelling anyone else's (and refunding it) needs orders:cancel:any.
    const order = await lockOrder(c, user, orderId, 'orders:cancel:any');
    if (order.status === 'delivered') {
      throw conflict('Delivered orders cannot be cancelled', 'already_delivered');
    }
    if (order.status === 'cancelled') {
      throw conflict('Order is already cancelled', 'invalid_status');
    }
    if (order.assembly_started_at) {
      throw conflict('Order cannot be cancelled after assembly has started', 'assembly_started');
    }

    // What is left of each payment after earlier partial refunds goes back to the buyer.
    const payments = await lockRefundablePayments(c, orderId);
    const refunds: RefundInfo[] = [];
    for (const payment of payments) {
      const amount = payment.remaining;
      if (amount === 0) {
        // Already returned in full by partial refunds.
        await c.query("UPDATE payments SET status = 'refunded', updated_at = now() WHERE id = $1", [payment.id]);
        continue;
      }
      const result = await refundWithProvider(
        providers,
        payment,
        amount,
        reason,
        `${payment.idempotency_key}-refund`,
        `Order cancelled: ${reason}`,
      );
      if (!result.ok) {
        await c.query(
          `INSERT INTO refunds (payment_id, order_id, method, amount_kopecks, currency, status, error, reason)
           VALUES ($1, $2, $3, $4, $5, 'failed', $6, $7)`,
          [payment.id, orderId, payment.method, amount, payment.currency, result.reason, reason],
        );
        if (refunds.length > 0) {
          // Keep the invariant "paid ⇔ successful payments cover the total".
          await c.query("UPDATE orders SET status = 'pending', paid_at = NULL, payment_method = NULL WHERE id = $1", [
            orderId,
          ]);
        }
        return { failed: result.reason, refunded: refunds.length, total: payments.length } as const;
      }
      const ins = await c.query(
        `INSERT INTO refunds (payment_id, order_id, method, amount_kopecks, currency, status, provider_ref, reason)
         VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7) RETURNING id`,
        [payment.id, orderId, payment.method, amount, payment.currency, result.providerRef, reason],
      );
      await c.query("UPDATE payments SET status = 'refunded', updated_at = now() WHERE id = $1", [payment.id]);
      refunds.push({
        id: Number(ins.rows[0].id),
        paymentId: Number(payment.id),
        method: payment.method as PaymentMethod,
        amountKopecks: amount,
        currency: payment.currency as Currency,
        providerRef: result.providerRef,
        reason,
      });
    }

    // Items returned earlier by partial refunds are already back in stock.
    const items = await c.query(
      'SELECT product_id, quantity - returned_quantity AS qty FROM order_items WHERE order_id = $1 ORDER BY product_id',
      [orderId],
    );
    for (const it of items.rows) {
      if (Number(it.qty) > 0) await c.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [it.product_id, it.qty]);
    }
    // Partial refunds left unfinished by a provider failure are settled by the refunds above.
    await c.query(
      "UPDATE order_returns SET status = 'completed', completed_at = now() WHERE order_id = $1 AND status = 'failed'",
      [orderId],
    );
    const anyRefunded = await c.query(
      "SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'succeeded' LIMIT 1",
      [orderId],
    );
    await c.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3,
              refunded_at = CASE WHEN $4 THEN now() ELSE refunded_at END
        WHERE id = $1`,
      [orderId, reason, user.id, (anyRefunded.rowCount ?? 0) > 0],
    );
    // Abandon unfinished payment attempts (e.g. a PayPal checkout awaiting approval).
    await c.query(
      "UPDATE payments SET status = 'cancelled', updated_at = now() WHERE order_id = $1 AND status = 'pending'",
      [orderId],
    );
    return { refunds, ownerId: Number(order.user_id) } as const;
  });
  if ('failed' in outcome) throw new RefundFailedError(outcome.failed!, outcome.refunded!, outcome.total!);

  const order = await getOrder(pool, user, orderId);
  await notifyCancelled(pool, notifier, outcome.ownerId, order, outcome.refunds);
  return { order, refunds: outcome.refunds };
}

/**
 * Locks the order's successful payments and returns them with what is still refundable
 * on each (amount − successful refunds so far), oldest first.
 */
export async function lockRefundablePayments(c: PoolClient, orderId: number) {
  const { rows } = await c.query(
    `SELECT p.*,
            p.amount_kopecks - (SELECT COALESCE(SUM(rf.amount_kopecks), 0) FROM refunds rf
                                 WHERE rf.payment_id = p.id AND rf.status = 'succeeded')::bigint AS remaining
       FROM payments p
      WHERE p.order_id = $1 AND p.status = 'succeeded'
      ORDER BY p.id FOR UPDATE`,
    [orderId],
  );
  return rows.map((r) => ({ ...r, remaining: Number(r.remaining) })) as Array<Record<string, unknown> & {
    id: string;
    method: PaymentMethod;
    currency: Currency;
    idempotency_key: string;
    remaining: number;
  }>;
}

export const methodText = (m: PaymentMethod) => (m === 'card' ? 'на карту' : 'через PayPal');

/** Notification is best effort: a failure to notify must not undo a completed cancellation. */
async function notifyCancelled(pool: Pool, notifier: Notifier, userId: number, order: Order, refunds: RefundInfo[]) {
  try {
    const { rows } = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
    if (!rows[0]) return;
    const refundedTotal = refunds.reduce((s, r) => s + r.amountKopecks, 0);
    const refundText =
      refunds.length === 0
        ? ''
        : ` Возврат ${formatMoney(refundedTotal, order.currency)} оформлен: ` +
          refunds.map((r) => `${formatMoney(r.amountKopecks, r.currency)} ${methodText(r.method)}`).join(', ') +
          '.';
    await notifier.send({
      userId,
      email: rows[0].email,
      type: 'order_cancelled',
      subject: `Заказ #${order.id} отменён`,
      body:
        `Ваш заказ #${order.id} на сумму ${formatMoney(order.totalKopecks, order.currency)} отменён. ` +
        `Причина: ${order.cancelReason}.${refundText}`,
      data: {
        orderId: order.id,
        reason: order.cancelReason,
        totalKopecks: order.totalKopecks,
        currency: order.currency,
        refundedKopecks: refundedTotal,
        refunds: refunds.map((r) => ({
          method: r.method,
          amountKopecks: r.amountKopecks,
          currency: r.currency,
          reason: r.reason,
        })),
      },
    });
  } catch (err) {
    console.error(`Failed to send cancellation notification for order ${order.id}`, err);
  }
}

/* -------------------------------- payments -------------------------------- */

/*
 * Partial payments: an order may be paid by several payments, possibly with
 * different methods. Each payment is for `amountKopecks` (default: the remaining
 * balance) and may not exceed the remaining balance — overpayment is refused.
 * The order becomes `paid` once its successful payments add up to the total.
 * All checks run under the order row lock, so concurrent payments cannot overpay.
 */

export type PaymentMethod = 'card' | 'paypal';

export class PaymentDeclinedError extends HttpError {
  constructor(reason: string) {
    super(402, reason, 'payment_declined');
  }
}

/** Sum of successful payments of the order. */
async function paidAmount(c: PoolClient, orderId: number): Promise<number> {
  const { rows } = await c.query(
    "SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
    [orderId],
  );
  return Number(rows[0].paid);
}

/** Locks the order and checks that the caller (its owner) may pay for it now. */
async function lockPayableOrder(c: PoolClient, user: AuthUser, orderId: number) {
  const order = await lockOrder(c, user, orderId, null);
  if (Number(order.user_id) !== user.id) throw forbidden('Only the order owner can pay for it');
  if (order.status !== 'pending') {
    throw conflict(`Order cannot be paid (status: ${order.status})`, 'invalid_status');
  }
  const min = MIN_PAYMENT_AMOUNT[order.currency];
  if (Number(order.total_kopecks) < min) {
    throw new HttpError(
      422,
      `Order total ${formatMoney(Number(order.total_kopecks), order.currency)} is below the minimum payable amount ${formatMoney(min, order.currency)}`,
      'amount_below_minimum',
    );
  }
  const remaining = Number(order.total_kopecks) - (await paidAmount(c, orderId));
  return { order, remaining };
}

function overpayment(amount: number, remaining: number, currency: Currency): HttpError {
  return conflict(
    `Payment of ${formatMoney(amount, currency)} exceeds the remaining balance ${formatMoney(remaining, currency)}`,
    'overpayment',
  );
}

/** Resolves the amount of a new payment: defaults to the remaining balance, never more. */
function paymentAmount(requested: number | undefined, remaining: number, currency: Currency): number {
  const amount = requested ?? remaining;
  if (amount > remaining) throw overpayment(amount, remaining, currency);
  return amount;
}

/**
 * Marks the order paid if successful payments now cover the total; abandons any
 * other pending attempt (e.g. an unfinished PayPal checkout) in that case.
 */
async function settleIfFullyPaid(c: PoolClient, orderId: number, total: number): Promise<void> {
  if ((await paidAmount(c, orderId)) < total) return;
  const { rows } = await c.query(
    "SELECT DISTINCT method FROM payments WHERE order_id = $1 AND status = 'succeeded'",
    [orderId],
  );
  const method = rows.length === 1 ? rows[0].method : 'mixed';
  await c.query("UPDATE orders SET status = 'paid', paid_at = now(), payment_method = $2 WHERE id = $1", [
    orderId,
    method,
  ]);
  await c.query(
    "UPDATE payments SET status = 'cancelled', updated_at = now() WHERE order_id = $1 AND status = 'pending'",
    [orderId],
  );
}

/**
 * Pays (part of) a pending order by card via the card gateway. The order row is
 * locked for the duration of the charge, so concurrent pay/cancel requests cannot interleave.
 */
export async function payOrderByCard(
  pool: Pool,
  gateway: PaymentGateway,
  user: AuthUser,
  orderId: number,
  card: CardDetails,
  amountKopecks?: number,
): Promise<Order> {
  const declined = await withTransaction(pool, async (c) => {
    const { order, remaining } = await lockPayableOrder(c, user, orderId);
    const amount = paymentAmount(amountKopecks, remaining, order.currency);
    const result = await gateway.charge({
      amountKopecks: amount,
      currency: order.currency,
      card,
      description: `Order #${orderId}`,
    });
    const last4 = card.number.slice(-4);
    if (!result.success) {
      await c.query(
        `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, card_last4, error)
         VALUES ($1, 'card', $2, $3, 'declined', $4, $5)`,
        [orderId, amount, order.currency, last4, result.reason],
      );
      return result.reason;
    }
    await c.query(
      `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, transaction_id, card_last4)
       VALUES ($1, 'card', $2, $3, 'succeeded', $4, $5)`,
      [orderId, amount, order.currency, result.transactionId, last4],
    );
    await settleIfFullyPaid(c, orderId, Number(order.total_kopecks));
    return null;
  });
  if (declined) throw new PaymentDeclinedError(declined);
  return getOrder(pool, user, orderId);
}

export interface PayPalCheckout {
  paymentId: number;
  paypalOrderId: string;
  approveUrl: string;
  amountKopecks: number;
  status: 'pending';
}

function paypalFailure(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  const issue = err instanceof PayPalApiError ? err.issue : undefined;
  return new HttpError(502, `PayPal request failed${issue ? `: ${issue}` : ''}`, 'payment_provider_error');
}

/**
 * PayPal step 1: creates a PayPal order for (part of) the balance and returns the URL
 * where the buyer approves it. A repeated call for the same amount while that checkout
 * is pending returns the same checkout.
 */
export async function startPayPalPayment(
  pool: Pool,
  paypal: PayPalClient,
  user: AuthUser,
  orderId: number,
  urls: { returnUrl?: string; cancelUrl?: string } = {},
  amountKopecks?: number,
): Promise<PayPalCheckout> {
  return withTransaction(pool, async (c) => {
    const { order, remaining } = await lockPayableOrder(c, user, orderId);
    const amount = paymentAmount(amountKopecks, remaining, order.currency);

    const existing = await c.query(
      `SELECT id, provider_ref, redirect_url FROM payments
        WHERE order_id = $1 AND method = 'paypal' AND status = 'pending' AND provider_ref IS NOT NULL
          AND amount_kopecks = $2
        ORDER BY id DESC LIMIT 1`,
      [orderId, amount],
    );
    if (existing.rows[0]) {
      const r = existing.rows[0];
      return {
        paymentId: Number(r.id),
        paypalOrderId: r.provider_ref,
        approveUrl: r.redirect_url,
        amountKopecks: amount,
        status: 'pending',
      };
    }

    const { rows } = await c.query(
      `INSERT INTO payments (order_id, method, amount_kopecks, currency, status)
       VALUES ($1, 'paypal', $2, $3, 'pending') RETURNING id, idempotency_key`,
      [orderId, amount, order.currency],
    );
    const paymentId = Number(rows[0].id);
    const idemKey = String(rows[0].idempotency_key);

    let ppOrder;
    try {
      ppOrder = await paypal.createOrder(
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: String(orderId),
              description: `Order #${orderId}`,
              amount: { currency_code: order.currency, value: kopecksToPayPalValue(amount) },
            },
          ],
          application_context: { return_url: urls.returnUrl, cancel_url: urls.cancelUrl },
        },
        `${idemKey}-create`,
      );
    } catch (err) {
      throw paypalFailure(err);
    }
    const approveUrl = ppOrder.links.find((l) => l.rel === 'approve')?.href;
    if (!approveUrl) throw new HttpError(502, 'PayPal did not return an approval link', 'payment_provider_error');

    await c.query('UPDATE payments SET provider_ref = $2, redirect_url = $3, updated_at = now() WHERE id = $1', [
      paymentId,
      ppOrder.id,
      approveUrl,
    ]);
    return { paymentId, paypalOrderId: ppOrder.id, approveUrl, amountKopecks: amount, status: 'pending' };
  });
}

/**
 * PayPal step 2: once the buyer approved the PayPal order, captures the funds. If other
 * payments meanwhile reduced the balance below this checkout's amount, the checkout is
 * abandoned without capturing (no overpayment).
 */
export async function capturePayPalPayment(
  pool: Pool,
  paypal: PayPalClient,
  user: AuthUser,
  orderId: number,
  paypalOrderId: string,
): Promise<Order> {
  const failure = await withTransaction(pool, async (c) => {
    const { order, remaining } = await lockPayableOrder(c, user, orderId);
    const { rows } = await c.query(
      "SELECT * FROM payments WHERE order_id = $1 AND method = 'paypal' AND provider_ref = $2 FOR UPDATE",
      [orderId, paypalOrderId],
    );
    const payment = rows[0];
    if (!payment) throw notFound('PayPal payment not found for this order');
    if (payment.status !== 'pending') {
      throw conflict(`PayPal payment is ${payment.status}`, 'invalid_payment_status');
    }
    if (payment.currency !== order.currency) {
      throw conflict('Payment currency does not match the order currency', 'amount_mismatch');
    }
    const amount = Number(payment.amount_kopecks);
    if (amount > remaining) {
      await c.query(
        "UPDATE payments SET status = 'cancelled', error = $2, updated_at = now() WHERE id = $1",
        [payment.id, 'Abandoned: amount exceeds the remaining balance'],
      );
      return overpayment(amount, remaining, order.currency);
    }

    let capture;
    try {
      capture = await paypal.captureOrder(paypalOrderId, `${payment.idempotency_key}-capture`);
    } catch (err) {
      if (err instanceof PayPalApiError && err.issue === 'ORDER_NOT_APPROVED') {
        throw conflict('The buyer has not approved the PayPal payment yet', 'paypal_not_approved');
      }
      if (err instanceof PayPalApiError && err.issue === 'INSTRUMENT_DECLINED') {
        const reason = 'PayPal declined the funding source';
        await c.query("UPDATE payments SET status = 'declined', error = $2, updated_at = now() WHERE id = $1", [
          payment.id,
          reason,
        ]);
        return new PaymentDeclinedError(reason);
      }
      throw paypalFailure(err);
    }

    const cap = capture.purchase_units[0]?.payments.captures[0];
    if (capture.status !== 'COMPLETED' || !cap || cap.status !== 'COMPLETED') {
      throw new HttpError(502, 'PayPal capture was not completed', 'payment_provider_error');
    }
    if (cap.amount.currency_code !== payment.currency || payPalValueToKopecks(cap.amount.value) !== amount) {
      throw new HttpError(502, 'PayPal captured an unexpected amount', 'payment_provider_error');
    }
    await c.query("UPDATE payments SET status = 'succeeded', transaction_id = $2, updated_at = now() WHERE id = $1", [
      payment.id,
      cap.id,
    ]);
    await settleIfFullyPaid(c, orderId, Number(order.total_kopecks));
    return null;
  });
  // Errors returned (not thrown) from the transaction are raised only after their state change is committed.
  if (failure) throw failure;
  return getOrder(pool, user, orderId);
}
