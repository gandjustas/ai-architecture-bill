import { Pool, PoolClient } from 'pg';
import { User } from './auth';
import { transaction } from './db';
import { HttpError } from './http';
import { Currency, formatAmount } from './money';
import { sendCancellationNotice } from './notifications';
import { chargeCard, PaymentMethod, PaymentRequest, paypal, paypalAmount, refundCard } from './payments';

type Database = Pool | PoolClient;
type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

const minimumPaymentCents: Record<Currency, number> = { RUB: 10000, USD: 200, EUR: 200 };
export const salePromoCode = 'SALE20';

interface CartLine {
  productId: string;
  name: string;
  priceCents: number;
  currency: Currency;
  stock: number;
  quantity: number;
}

interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  assemblyStarted: boolean;
  cancellationReason: string | null;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  promoCode: typeof salePromoCode | null;
  currency: Currency;
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  refund: { provider: PaymentMethod; reference: string; amountCents: number; currency: Currency; reason: string | null } | null;
  createdAt: Date;
  items: Omit<CartLine, 'stock'>[];
}

const cartQuery = `
  SELECT p.id AS "productId", p.name, p.price_cents AS "priceCents", p.currency, p.stock, c.quantity
  FROM cart_items c JOIN products p ON p.id = c.product_id
  WHERE c.user_id = $1 ORDER BY p.id
`;

function cartTotal(items: CartLine[]): bigint {
  return items.reduce((total, item) => total + BigInt(item.priceCents) * BigInt(item.quantity), 0n);
}

function commonCurrency(items: CartLine[]): Currency | null {
  const currency = items[0]?.currency ?? null;
  return items.every(item => item.currency === currency) ? currency : null;
}

function totalAsNumber(total: bigint): number {
  if (total > Number.MAX_SAFE_INTEGER) throw new HttpError(422, 'Cart total exceeds the supported limit');
  return Number(total);
}

function discountFor(subtotal: number, currency: Currency, promoCode?: typeof salePromoCode): number {
  const volumeRate = currency === 'RUB' && subtotal > 500000 ? 10 : 0;
  const promoRate = promoCode === salePromoCode ? 20 : 0;
  const discountRate = Math.min(Math.max(volumeRate, promoRate), 50);
  return Number(BigInt(subtotal) * BigInt(discountRate) / 100n);
}

export async function getCart(pool: Pool, userId: string) {
  const { rows: items } = await pool.query<CartLine>(cartQuery, [userId]);
  const currency = commonCurrency(items);
  const totalCents = items.length > 0 && currency === null ? null : totalAsNumber(cartTotal(items));
  return { items, currency, totalCents };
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

const refundJson = `CASE WHEN r.order_id IS NOT NULL THEN jsonb_build_object(
  'provider', r.provider, 'reference', r.reference, 'amountCents', r.amount_cents, 'currency', o.currency,
  'reason', o.cancellation_reason
) END AS refund`;

const orderQuery = `
  SELECT o.id, o.user_id AS "userId", o.status, o.total_cents::double precision AS "totalCents", o.currency,
         (o.total_cents + o.discount_cents)::double precision AS "subtotalCents",
         o.discount_cents::double precision AS "discountCents", o.promo_code AS "promoCode",
         o.assembly_started AS "assemblyStarted", o.cancellation_reason AS "cancellationReason",
         o.payment_method AS "paymentMethod",
         o.payment_reference AS "paymentReference", o.created_at AS "createdAt",
         ${refundJson},
         (SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name,
           'priceCents', i.price_cents, 'quantity', i.quantity, 'currency', o.currency) ORDER BY i.product_id)
          FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o LEFT JOIN order_refunds r ON r.order_id = o.id
`;

export async function listOrders(pool: Pool, user: User): Promise<Order[]> {
  const ownOrdersOnly = user.role === 'customer';
  const filter = ownOrdersOnly ? 'WHERE o.user_id = $1' : '';
  const values = ownOrdersOnly ? [user.id] : [];
  const { rows } = await pool.query<Order>(`${orderQuery} ${filter} ORDER BY o.created_at DESC, o.id DESC`, values);
  return rows;
}

export async function listPayments(pool: Pool) {
  const { rows } = await pool.query(`
    SELECT o.id AS "orderId", o.payment_method AS "paymentMethod", o.payment_reference AS "paymentReference",
           o.total_cents::double precision AS "amountCents", o.currency, ${refundJson}
    FROM orders o LEFT JOIN order_refunds r ON r.order_id = o.id
    WHERE o.payment_reference IS NOT NULL ORDER BY o.created_at DESC, o.id DESC
  `);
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

export async function checkout(pool: Pool, userId: string, promoCode?: typeof salePromoCode): Promise<Order> {
  return transaction(pool, async client => {
    await lockCart(client, userId);
    const { rows: items } = await client.query<CartLine>(`${cartQuery} FOR NO KEY UPDATE OF p`, [userId]);
    if (items.length === 0) throw new HttpError(409, 'Cart is empty');
    const currency = commonCurrency(items);
    if (!currency) throw new HttpError(409, 'Order items must use the same currency');
    if (items.some(item => item.quantity > item.stock)) throw new HttpError(409, 'Insufficient stock');

    const subtotal = totalAsNumber(cartTotal(items));
    const discount = discountFor(subtotal, currency, promoCode);
    const { rows: [order] } = await client.query<{ id: string }>(
      `INSERT INTO orders (user_id, total_cents, currency, discount_cents, promo_code)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [userId, subtotal - discount, currency, discount, promoCode ?? null],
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

async function lockOrder(client: PoolClient, orderId: string, userId: string | null = null) {
  const { rows: [order] } = await client.query<{
    status: OrderStatus;
    assembly_started: boolean;
    payment_method: PaymentMethod | null;
    payment_reference: string | null;
    paypal_checkout_id: string | null;
    total_cents: string;
    currency: Currency;
  }>(`
    SELECT status, assembly_started, payment_method, payment_reference, paypal_checkout_id, total_cents, currency FROM orders
    WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2) FOR NO KEY UPDATE
  `, [orderId, userId]);
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

function payableAmount(order: { status: OrderStatus; total_cents: string; currency: Currency }): number {
  if (order.status !== 'pending_payment') throw new HttpError(409, 'Order is no longer awaiting payment');
  const total = Number(order.total_cents);
  const minimum = minimumPaymentCents[order.currency];
  if (total < minimum) {
    throw new HttpError(422, `Minimum order payment is ${formatAmount(String(minimum))} ${order.currency}`);
  }
  return total;
}

export async function startPayPalCheckout(pool: Pool, userId: string, orderId: string) {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, userId);
    payableAmount(order);
    if (order.paypal_checkout_id) return { checkoutId: order.paypal_checkout_id };

    const checkout = paypal.createOrder({
      referenceId: orderId,
      amount: paypalAmount(order.total_cents, order.currency),
    });
    await client.query('UPDATE orders SET paypal_checkout_id = $2 WHERE id = $1', [orderId, checkout.id]);
    return { checkoutId: checkout.id };
  });
}

export async function payOrder(pool: Pool, userId: string, orderId: string, payment: PaymentRequest): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, userId);
    if (order.status === 'paid') {
      if (order.payment_method !== payment.method) {
        throw new HttpError(409, 'Order was paid using a different method');
      }
      return getOrder(client, orderId);
    }
    const amount = payableAmount(order);

    let reference: string;
    if (payment.method === 'card') {
      reference = chargeCard(payment.cardToken, amount, order.currency).chargeId;
    } else {
      if (payment.checkoutId !== order.paypal_checkout_id) throw new HttpError(402, 'Invalid PayPal checkout');
      reference = paypal.captureOrder(payment.checkoutId).capture.id;
    }
    await client.query(`
      UPDATE orders SET status = 'paid', payment_reference = $2, payment_method = $3 WHERE id = $1
    `, [orderId, reference, payment.method]);
    return getOrder(client, orderId);
  });
}

export async function cancelOrder(pool: Pool, user: User, orderId: string, reason: string): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, user.role === 'admin' ? null : user.id);
    if (order.status === 'cancelled') return getOrder(client, orderId);
    if (order.status === 'delivered') throw new HttpError(409, 'Delivered orders cannot be cancelled');
    if (order.assembly_started) throw new HttpError(409, 'Orders cannot be cancelled after assembly starts');

    let refundedCents = null;
    if (order.payment_method && order.payment_reference) {
      refundedCents = order.total_cents;
      const reference = order.payment_method === 'card'
        ? refundCard(order.payment_reference, Number(refundedCents), order.currency, reason).refundId
        : paypal.refundCapture(order.payment_reference, {
          amount: paypalAmount(refundedCents, order.currency), noteToPayer: reason,
        }).id;
      await client.query(`
        INSERT INTO order_refunds (order_id, provider, reference, amount_cents) VALUES ($1, $2, $3, $4)
      `, [orderId, order.payment_method, reference, refundedCents]);
    }

    await client.query(`
      SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
      WHERE i.order_id = $1 ORDER BY p.id FOR NO KEY UPDATE OF p
    `, [orderId]);
    await client.query(`
      UPDATE products p SET stock = p.stock + i.quantity
      FROM order_items i WHERE i.order_id = $1 AND p.id = i.product_id
    `, [orderId]);
    await client.query("UPDATE orders SET status = 'cancelled', cancellation_reason = $2 WHERE id = $1", [orderId, reason]);
    await sendCancellationNotice(client, orderId, refundedCents, order.currency, reason);
    return getOrder(client, orderId);
  });
}

export async function startAssembly(pool: Pool, orderId: string): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId);
    if (order.status !== 'pending_payment' && order.status !== 'paid') {
      throw new HttpError(409, 'Only active orders can start assembly');
    }
    if (!order.assembly_started) {
      await client.query('UPDATE orders SET assembly_started = true WHERE id = $1', [orderId]);
    }
    return getOrder(client, orderId);
  });
}

export async function deliverOrder(pool: Pool, orderId: string): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId);
    if (order.status === 'delivered') return getOrder(client, orderId);
    if (order.status !== 'paid') throw new HttpError(409, 'Order must be paid before delivery');
    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
    return getOrder(client, orderId);
  });
}
