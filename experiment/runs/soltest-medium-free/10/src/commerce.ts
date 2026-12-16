import { Pool, PoolClient } from 'pg';
import { User } from './auth';
import { transaction } from './db';
import { DeliveryAddress } from './delivery';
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

interface OrderPayment {
  paymentMethod: PaymentMethod;
  paymentReference: string;
  amountCents: number;
  currency: Currency;
  refund: { provider: PaymentMethod; reference: string; amountCents: number; currency: Currency; reason: string | null } | null;
  refunds: PaymentRefund[];
}

type PaymentRefund = NonNullable<OrderPayment['refund']> & { returnId: string | null };

export interface ReturnLine { productId: string; quantity: number }
interface PricedReturnLine extends ReturnLine { amountCents: number }

interface OrderReturn {
  id: string;
  amountCents: number;
  reason: string;
  completed: boolean;
  items: PricedReturnLine[];
}

interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  deliveryAddress: DeliveryAddress | null;
  assemblyStarted: boolean;
  cancellationReason: string | null;
  cancellationPending: boolean;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  promoCode: typeof salePromoCode | null;
  currency: Currency;
  paidCents: number;
  remainingCents: number;
  refundedCents: number;
  payments: OrderPayment[];
  returns: OrderReturn[];
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  refund: OrderPayment['refund'];
  createdAt: Date;
  items: (Omit<CartLine, 'stock'> & { returnedQuantity: number })[];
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

const refundsQuery = `LEFT JOIN LATERAL (
  SELECT COALESCE(jsonb_agg(jsonb_build_object('provider', p.method, 'reference', r.reference,
    'amountCents', r.amount_cents, 'currency', o.currency, 'reason', r.reason, 'returnId', r.return_id)
    ORDER BY r.reference), '[]'::jsonb) AS details, COALESCE(sum(r.amount_cents), 0) AS total
  FROM payment_refunds r WHERE r.payment_reference = p.reference
) refunds ON true`;

const singleRefund = `CASE WHEN jsonb_array_length(refunds.details) = 1 THEN (refunds.details->0) - 'returnId' END`;

const orderQuery = `
  SELECT o.id, o.user_id AS "userId", o.status, o.total_cents::double precision AS "totalCents", o.currency,
         CASE WHEN o.delivery_region IS NOT NULL THEN jsonb_build_object(
           'region', o.delivery_region, 'line1', o.delivery_line1
         ) END AS "deliveryAddress",
         (o.total_cents + o.discount_cents)::double precision AS "subtotalCents",
         o.discount_cents::double precision AS "discountCents", o.promo_code AS "promoCode",
         o.assembly_started AS "assemblyStarted", o.cancellation_reason AS "cancellationReason",
         (o.pending_cancellation_reason IS NOT NULL) AS "cancellationPending",
         pay.total::double precision AS "paidCents", (o.total_cents - pay.total)::double precision AS "remainingCents",
         pay.refunded::double precision AS "refundedCents",
         COALESCE(pay.payments, '[]'::jsonb) AS payments,
         CASE WHEN pay.count = 1 THEN pay.payments->0->>'paymentMethod' END AS "paymentMethod",
         CASE WHEN pay.count = 1 THEN pay.payments->0->>'paymentReference' END AS "paymentReference",
         CASE WHEN pay.count = 1 THEN pay.payments->0->'refund' END AS refund,
         o.created_at AS "createdAt",
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', rt.id, 'amountCents', rt.amount_cents, 'reason', rt.reason,
           'completed', rt.completed_at IS NOT NULL, 'items', (SELECT jsonb_agg(jsonb_build_object(
             'productId', ri.product_id, 'quantity', ri.quantity, 'amountCents', ri.amount_cents) ORDER BY ri.product_id)
             FROM order_return_items ri WHERE ri.return_id = rt.id)) ORDER BY rt.created_at, rt.id)
           FROM order_returns rt WHERE rt.order_id = o.id), '[]'::jsonb) AS returns,
         (SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name,
           'priceCents', i.price_cents, 'quantity', i.quantity, 'currency', o.currency,
           'returnedQuantity', i.returned_quantity) ORDER BY i.product_id)
          FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o CROSS JOIN LATERAL (
    SELECT count(*) AS count, COALESCE(sum(p.amount_cents), 0) AS total, COALESCE(sum(refunds.total), 0) AS refunded,
           jsonb_agg(jsonb_build_object('paymentMethod', p.method, 'paymentReference', p.reference,
             'amountCents', p.amount_cents, 'currency', o.currency, 'refund', ${singleRefund},
             'refunds', refunds.details) ORDER BY p.reference) AS payments
    FROM order_payments p ${refundsQuery}
    WHERE p.order_id = o.id
  ) pay
`;

type OrderScope = { column: 'user_id' | 'delivery_region'; value: string | null };

function orderScope(user: User): OrderScope {
  if (user.role === 'customer') return { column: 'user_id', value: user.id };
  if (user.role === 'manager' || user.role === 'admin') return { column: 'delivery_region', value: user.region };
  throw new HttpError(403, 'Insufficient permissions');
}

export async function listOrders(pool: Pool, user: User): Promise<Order[]> {
  const { column, value } = orderScope(user);
  const { rows } = await pool.query<Order>(
    `${orderQuery} WHERE o.${column} = $1 ORDER BY o.created_at DESC, o.id DESC`, [value],
  );
  return rows;
}

export async function listPayments(pool: Pool, region: string | null) {
  const { rows } = await pool.query(`
    SELECT o.id AS "orderId", p.method AS "paymentMethod", p.reference AS "paymentReference",
           p.amount_cents::double precision AS "amountCents", o.currency, ${singleRefund} AS refund,
           refunds.details AS refunds
    FROM order_payments p JOIN orders o ON o.id = p.order_id
    ${refundsQuery}
    WHERE o.delivery_region = $1
    ORDER BY o.created_at DESC, o.id DESC, p.reference
  `, [region]);
  return rows;
}

export async function getOrder(db: Database, orderId: string, user?: User): Promise<Order> {
  const scope = user && orderScope(user);
  const filter = scope ? `AND o.${scope.column} = $2` : '';
  const params = scope ? [orderId, scope.value] : [orderId];
  const { rows: [order] } = await db.query<Order>(`${orderQuery} WHERE o.id = $1 ${filter}`, params);
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

export async function checkout(pool: Pool, userId: string, address: DeliveryAddress, promoCode?: typeof salePromoCode): Promise<Order> {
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
      `INSERT INTO orders (user_id, total_cents, currency, discount_cents, promo_code, delivery_region, delivery_line1)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [userId, subtotal - discount, currency, discount, promoCode ?? null, address.region, address.line1],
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

async function lockOrder(client: PoolClient, orderId: string, { column, value }: OrderScope) {
  const { rows: [order] } = await client.query<{
    status: OrderStatus;
    assembly_started: boolean;
    pending_cancellation_reason: string | null;
    total_cents: string;
    discount_cents: string;
    currency: Currency;
  }>(`
    SELECT status, assembly_started, pending_cancellation_reason, total_cents, discount_cents, currency FROM orders
    WHERE id = $1 AND ${column} = $2 FOR NO KEY UPDATE
  `, [orderId, value]);
  if (!order) throw new HttpError(404, 'Order not found');
  const { rowCount } = await client.query('SELECT 1 FROM order_returns WHERE order_id = $1 AND completed_at IS NULL', [orderId]);
  return { ...order, return_pending: Boolean(rowCount) };
}

type LockedOrder = Awaited<ReturnType<typeof lockOrder>>;

async function getPayments(client: PoolClient, orderId: string) {
  const { rows } = await client.query<{
    reference: string;
    method: PaymentMethod;
    amount_cents: string;
    checkout_id: string | null;
    idempotency_key: string | null;
    refunded_cents: string;
    refund_count: string;
    cancellation_refunded_cents: string;
  }>(`
    SELECT p.*, refunds.total AS refunded_cents, refunds.count AS refund_count,
           refunds.cancelled AS cancellation_refunded_cents FROM order_payments p
    CROSS JOIN LATERAL (SELECT COALESCE(sum(r.amount_cents), 0) AS total, count(*) AS count,
      COALESCE(sum(r.amount_cents) FILTER (WHERE r.return_id IS NULL), 0) AS cancelled
      FROM payment_refunds r WHERE r.payment_reference = p.reference) refunds
    WHERE p.order_id = $1 ORDER BY p.reference
  `, [orderId]);
  return rows;
}

function payableAmount(order: LockedOrder, paid: number, requested?: number): number {
  if (order.status !== 'pending_payment' || order.pending_cancellation_reason || order.return_pending) {
    throw new HttpError(409, 'Order is no longer awaiting payment');
  }
  const total = Number(order.total_cents);
  const minimum = minimumPaymentCents[order.currency];
  if (total < minimum) {
    throw new HttpError(422, `Minimum order payment is ${formatAmount(String(minimum))} ${order.currency}`);
  }
  const remaining = total - paid;
  const amount = requested ?? remaining;
  if (amount > remaining) throw new HttpError(409, 'Payment exceeds the remaining order amount');
  return amount;
}

export async function startPayPalCheckout(pool: Pool, userId: string, orderId: string, requested?: number) {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, { column: 'user_id', value: userId });
    const payments = await getPayments(client, orderId);
    const paid = payments.reduce((sum, payment) => sum + Number(payment.amount_cents), 0);
    const amount = payableAmount(order, paid, requested);
    const { rows: [existing] } = await client.query<{ id: string }>(`
      SELECT c.id FROM order_paypal_checkouts c LEFT JOIN order_payments p ON p.checkout_id = c.id
      WHERE c.order_id = $1 AND c.amount_cents = $2 AND p.reference IS NULL
    `, [orderId, amount]);
    if (existing) return { checkoutId: existing.id };

    const checkout = paypal.createOrder({
      referenceId: orderId,
      amount: paypalAmount(String(amount), order.currency),
    });
    await client.query('INSERT INTO order_paypal_checkouts (order_id, id, amount_cents) VALUES ($1, $2, $3)',
      [orderId, checkout.id, amount]);
    return { checkoutId: checkout.id };
  });
}

export async function payOrder(pool: Pool, userId: string, orderId: string, payment: PaymentRequest): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, { column: 'user_id', value: userId });
    if (order.status === 'cancelled' || order.status === 'delivered' || order.pending_cancellation_reason || order.return_pending) {
      throw new HttpError(409, 'Order is no longer awaiting payment');
    }
    const payments = await getPayments(client, orderId);
    const replay = payment.method === 'paypal'
      ? payments.find(row => row.checkout_id === payment.checkoutId)
      : payment.idempotencyKey === undefined ? undefined : payments.find(row => row.idempotency_key === payment.idempotencyKey);
    if (replay) {
      if (payment.amountCents !== undefined && payment.amountCents !== Number(replay.amount_cents)) {
        throw new HttpError(409, 'Payment retry amount does not match the original payment');
      }
      return getOrder(client, orderId);
    }
    if (order.status === 'paid') {
      if (payment.method === 'card' && payment.amountCents === undefined && payment.idempotencyKey === undefined
          && payments.length === 1 && payments[0].method === 'card') return getOrder(client, orderId);
      throw new HttpError(409, 'Order is already fully paid');
    }
    const paid = payments.reduce((sum, row) => sum + Number(row.amount_cents), 0);
    let amount = payableAmount(order, paid, payment.amountCents);

    let reference: string;
    if (payment.method === 'card') {
      reference = chargeCard(payment.cardToken, amount, order.currency).chargeId;
    } else {
      const { rows: [checkout] } = await client.query<{ amount_cents: string }>(
        'SELECT amount_cents FROM order_paypal_checkouts WHERE order_id = $1 AND id = $2', [orderId, payment.checkoutId],
      );
      if (!checkout) throw new HttpError(402, 'Invalid PayPal checkout');
      const checkoutAmount = Number(checkout.amount_cents);
      if (payment.amountCents !== undefined && payment.amountCents !== checkoutAmount) {
        throw new HttpError(409, 'Payment amount does not match the PayPal checkout');
      }
      amount = payableAmount(order, paid, checkoutAmount);
      reference = paypal.captureOrder(payment.checkoutId).capture.id;
    }
    await client.query(`
      INSERT INTO order_payments (order_id, reference, method, amount_cents, checkout_id, idempotency_key)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [orderId, reference, payment.method, amount, payment.method === 'paypal' ? payment.checkoutId : null,
      payment.method === 'card' ? payment.idempotencyKey ?? null : null]);
    if (paid + amount === Number(order.total_cents)) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
    }
    return getOrder(client, orderId);
  });
}

function sendRefund(payment: { method: PaymentMethod; reference: string }, amount: number, currency: Currency, reason: string) {
  return payment.method === 'card'
    ? refundCard(payment.reference, amount, currency, reason).refundId
    : paypal.refundCapture(payment.reference, { amount: paypalAmount(String(amount), currency), noteToPayer: reason }).id;
}

async function storeRefund(
  client: PoolClient, paymentReference: string, reference: string, amount: number, reason: string, returnId: string | null = null,
) {
  await client.query(`
    INSERT INTO payment_refunds (payment_reference, reference, amount_cents, reason, return_id) VALUES ($1, $2, $3, $4, $5)
  `, [paymentReference, reference, amount, reason, returnId]);
}

async function priceReturn(client: PoolClient, orderId: string, order: LockedOrder, items: ReadonlyMap<string, number>) {
  const { rows } = await client.query<{ product_id: string; price_cents: number; quantity: number; returned_quantity: number }>(`
    SELECT product_id, price_cents, quantity, returned_quantity FROM order_items
    WHERE order_id = $1 ORDER BY product_id
  `, [orderId]);
  const discount = BigInt(order.discount_cents);
  const subtotal = BigInt(order.total_cents) + discount;
  // Consecutive units share the original discount, including any rounding remainder.
  const netPrefix = (gross: bigint) => subtotal === 0n ? 0n : gross - gross * discount / subtotal;
  const priced: PricedReturnLine[] = [];
  let grossBeforeLine = 0n;
  for (const row of rows) {
    const price = BigInt(row.price_cents);
    const quantity = items.get(row.product_id);
    if (quantity !== undefined) {
      if (quantity > row.quantity - row.returned_quantity) throw new HttpError(409, 'Return quantity exceeds the remaining order quantity');
      const start = grossBeforeLine + price * BigInt(row.returned_quantity);
      const amountCents = Number(netPrefix(start + price * BigInt(quantity)) - netPrefix(start));
      priced.push({ productId: row.product_id, quantity, amountCents });
    }
    grossBeforeLine += price * BigInt(row.quantity);
  }
  if (priced.length !== items.size) throw new HttpError(409, 'A return item does not belong to the order');
  return priced;
}

export async function returnOrderItems(
  pool: Pool, user: User, orderId: string, items: ReadonlyMap<string, number>, reason: string, idempotencyKey?: string,
): Promise<Order> {
  const result = await transaction(pool, async client => {
    const order = await lockOrder(client, orderId, orderScope(user));
    const key = idempotencyKey ?? null;
    const { rows: [existing] } = await client.query<{ id: string; reason: string; idempotency_key: string | null; completed_at: Date | null }>(`
      SELECT id, reason, idempotency_key, completed_at FROM order_returns
      WHERE order_id = $1 AND (idempotency_key = $2 OR completed_at IS NULL)
      ORDER BY (idempotency_key IS NOT DISTINCT FROM $2) DESC LIMIT 1
    `, [orderId, key]);

    let priced: PricedReturnLine[];
    if (existing) {
      const { rows } = await client.query<PricedReturnLine>(`
        SELECT product_id AS "productId", quantity, amount_cents::double precision AS "amountCents"
        FROM order_return_items WHERE return_id = $1 ORDER BY product_id
      `, [existing.id]);
      if (existing.reason !== reason || existing.idempotency_key !== key || rows.length !== items.size
          || rows.some(item => item.quantity !== items.get(item.productId))) {
        throw new HttpError(409, 'A return is in progress or the idempotency key was already used');
      }
      if (existing.completed_at) return { order: await getOrder(client, orderId) };
      priced = rows;
    } else {
      if (order.status === 'cancelled' || order.pending_cancellation_reason) {
        throw new HttpError(409, 'Order is being cancelled or already cancelled');
      }
      priced = await priceReturn(client, orderId, order, items);
    }

    const payments = await getPayments(client, orderId);
    const amount = priced.reduce((sum, item) => sum + item.amountCents, 0);
    const { rows: [progress] } = await client.query<{ total: string }>(`
      SELECT COALESCE(sum(amount_cents), 0) AS total FROM payment_refunds WHERE return_id = $1
    `, [existing?.id ?? null]);
    const remaining = amount - Number(progress.total);
    const capacity = payments.reduce((sum, payment) => sum + Number(payment.amount_cents) - Number(payment.refunded_cents), 0);
    if (payments.length === 0 || remaining > capacity) throw new HttpError(409, 'Return exceeds the refundable payment balance');

    let returnId = existing?.id;
    if (!returnId) {
      const { rows: [created] } = await client.query<{ id: string }>(`
        INSERT INTO order_returns (order_id, amount_cents, reason, idempotency_key) VALUES ($1, $2, $3, $4) RETURNING id
      `, [orderId, amount, reason, key]);
      returnId = created.id;
      await client.query(`
        INSERT INTO order_return_items (return_id, product_id, quantity, amount_cents)
        SELECT $1, * FROM unnest($2::uuid[], $3::integer[], $4::bigint[])
      `, [returnId, priced.map(item => item.productId), priced.map(item => item.quantity), priced.map(item => item.amountCents)]);
    }

    let outstanding = remaining;
    for (const payment of payments) {
      if (outstanding === 0) break;
      const allocation = Math.min(outstanding, Number(payment.amount_cents) - Number(payment.refunded_cents));
      if (allocation <= 0) continue;
      let reference: string;
      try {
        reference = sendRefund(payment, allocation, order.currency, reason);
      } catch (error) {
        if (!existing && outstanding === remaining) throw error;
        return { error };
      }
      await storeRefund(client, payment.reference, reference, allocation, reason, returnId);
      outstanding -= allocation;
    }

    await client.query(`
      SELECT p.id FROM products p JOIN order_return_items i ON i.product_id = p.id
      WHERE i.return_id = $1 ORDER BY p.id FOR NO KEY UPDATE OF p
    `, [returnId]);
    await client.query(`
      UPDATE products p SET stock = p.stock + i.quantity FROM order_return_items i
      WHERE i.return_id = $1 AND i.product_id = p.id
    `, [returnId]);
    await client.query(`
      UPDATE order_items line SET returned_quantity = line.returned_quantity + i.quantity FROM order_return_items i
      WHERE i.return_id = $1 AND line.order_id = $2 AND line.product_id = i.product_id
    `, [returnId, orderId]);
    await client.query('UPDATE order_returns SET completed_at = now() WHERE id = $1', [returnId]);
    return { order: await getOrder(client, orderId) };
  });
  if ('error' in result) throw result.error;
  return result.order;
}

export async function cancelOrder(pool: Pool, user: User, orderId: string, reason: string): Promise<Order> {
  const result = await transaction(pool, async client => {
    const order = await lockOrder(client, orderId, orderScope(user));
    if (order.status === 'cancelled') return { order: await getOrder(client, orderId) };
    if (order.status === 'delivered') throw new HttpError(409, 'Delivered orders cannot be cancelled');
    if (order.assembly_started) throw new HttpError(409, 'Orders cannot be cancelled after assembly starts');
    if (order.return_pending) throw new HttpError(409, 'An item return is in progress');

    const cancellationReason = order.pending_cancellation_reason ?? reason;
    const payments = await getPayments(client, orderId);
    let refundedCents = payments.reduce((sum, payment) => sum + Number(payment.cancellation_refunded_cents), 0);
    let hasRefund = false;
    for (const payment of payments) {
      const amount = Number(payment.amount_cents) - Number(payment.refunded_cents);
      if (amount === 0 && payment.refund_count !== '0') continue;
      let reference: string;
      try {
        reference = sendRefund(payment, amount, order.currency, cancellationReason);
      } catch (error) {
        if (hasRefund && !order.pending_cancellation_reason) {
          await client.query('UPDATE orders SET pending_cancellation_reason = $2 WHERE id = $1', [orderId, cancellationReason]);
        }
        return { error };
      }
      await storeRefund(client, payment.reference, reference, amount, cancellationReason);
      refundedCents += amount;
      hasRefund = true;
    }

    await client.query(`
      SELECT p.id FROM products p JOIN order_items i ON i.product_id = p.id
      WHERE i.order_id = $1 ORDER BY p.id FOR NO KEY UPDATE OF p
    `, [orderId]);
    await client.query(`
      UPDATE products p SET stock = p.stock + (i.quantity - i.returned_quantity)
      FROM order_items i WHERE i.order_id = $1 AND p.id = i.product_id
    `, [orderId]);
    await client.query(`
      UPDATE orders SET status = 'cancelled', cancellation_reason = $2, pending_cancellation_reason = NULL WHERE id = $1
    `, [orderId, cancellationReason]);
    await sendCancellationNotice(client, orderId, refundedCents > 0 ? String(refundedCents) : null, order.currency, cancellationReason);
    return { order: await getOrder(client, orderId) };
  });
  if ('error' in result) throw result.error;
  return result.order;
}

export async function startAssembly(pool: Pool, orderId: string, user: User): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, orderScope(user));
    if (order.pending_cancellation_reason || order.return_pending || (order.status !== 'pending_payment' && order.status !== 'paid')) {
      throw new HttpError(409, 'Only active orders can start assembly');
    }
    if (!order.assembly_started) {
      await client.query('UPDATE orders SET assembly_started = true WHERE id = $1', [orderId]);
    }
    return getOrder(client, orderId);
  });
}

export async function deliverOrder(pool: Pool, orderId: string, user: User): Promise<Order> {
  return transaction(pool, async client => {
    const order = await lockOrder(client, orderId, orderScope(user));
    if (order.status === 'delivered') return getOrder(client, orderId);
    if (order.status !== 'paid' || order.pending_cancellation_reason || order.return_pending) throw new HttpError(409, 'Order cannot be delivered');
    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
    return getOrder(client, orderId);
  });
}
