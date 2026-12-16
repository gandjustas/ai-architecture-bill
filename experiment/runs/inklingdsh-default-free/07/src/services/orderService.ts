import { PoolClient } from 'pg';
import { query, withTransaction } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { CANCEL_ROLES, Currency, Order, OrderItem, OrderStatus, PaymentMethod } from '../types';
import { normalizeCurrency, assertMinimumPayment } from '../utils/currency';
import { computeOrderTotal, normalizePromoCode } from '../utils/discount';
import { chargeCard, refundCard } from './paymentGateway';
import { payViaPaypal, refundPaypalCapture } from './paypalGateway';
import { sendNotification } from './notificationService';

export interface OrderWithItems extends Order {
  items: OrderItem[];
}

/** Roles that may view any order (full or payment view, the route decides). */
function isAnyViewer(role: string): boolean {
  return role === 'admin' || role === 'manager' || role === 'support';
}

/** Payment-centric view of an order — what support staff may see.
 *  No line items (product names, quantities, prices) are included. */
export interface SupportOrderView {
  id: number;
  user_id: number;
  status: OrderStatus;
  total_kopecks: number;
  discount_kopecks: number;
  promo_code: string | null;
  currency: Currency;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  refunded_at: Date | null;
  refund_transaction_id: string | null;
  payment_method: PaymentMethod | null;
  payment_transaction_id: string | null;
  /** Derived payment state: unpaid | paid | delivered | refunded | cancelled */
  payment_status: 'unpaid' | 'paid' | 'delivered' | 'refunded' | 'cancelled';
}

export function toSupportView(order: Order): SupportOrderView {
  let payment_status: SupportOrderView['payment_status'];
  if (order.status === 'cancelled' && order.refunded_at) payment_status = 'refunded';
  else if (order.status === 'cancelled') payment_status = 'cancelled';
  else if (order.status === 'delivered') payment_status = 'delivered';
  else if (order.status === 'paid') payment_status = 'paid';
  else payment_status = 'unpaid';
  return {
    id: order.id,
    user_id: order.user_id,
    status: order.status,
    total_kopecks: order.total_kopecks,
    discount_kopecks: order.discount_kopecks,
    promo_code: order.promo_code,
    currency: order.currency,
    created_at: order.created_at,
    updated_at: order.updated_at,
    paid_at: order.paid_at,
    assembly_started_at: order.assembly_started_at,
    delivered_at: order.delivered_at,
    cancelled_at: order.cancelled_at,
    cancel_reason: order.cancel_reason,
    refunded_at: order.refunded_at,
    refund_transaction_id: order.refund_transaction_id,
    payment_method: order.payment_method,
    payment_transaction_id: order.payment_transaction_id,
    payment_status,
  };
}

function normalizeOrder(row: any): Order {
  return {
    ...row,
    total_kopecks: Number(row.total_kopecks),
    discount_kopecks: Number(row.discount_kopecks ?? 0),
  };
}

function normalizeItem(row: any): OrderItem {
  return {
    ...row,
    price_kopecks: Number(row.price_kopecks),
    line_total_kopecks: Number(row.line_total_kopecks),
  };
}

async function attachItems(
  orders: Order[],
  client: PoolClient | null = null
): Promise<OrderWithItems[]> {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const { rows } = client
    ? await client.query(
        'SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id ASC',
        [ids]
      )
    : await query(
        'SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id ASC',
        [ids]
      );
  const byOrder = new Map<number, OrderItem[]>();
  for (const row of rows) {
    const item = normalizeItem(row);
    const list = byOrder.get(item.order_id) ?? [];
    list.push(item);
    byOrder.set(item.order_id, list);
  }
  return orders.map((o) => ({ ...o, items: byOrder.get(o.id) ?? [] }));
}

/**
 * Creates an order from the user's cart inside a transaction:
 * locks products -> checks stock -> decrements -> creates order + items -> clears cart.
 * An optional promo code is applied — the order total is the discounted amount.
 */
export async function checkout(userId: number, promoCode?: unknown): Promise<OrderWithItems> {
  // Validate the promo code up-front so a typo fails fast (before locking).
  normalizePromoCode(promoCode);

  return withTransaction(async (client) => {
    const { rows: cartRows } = await client.query(
      `SELECT ci.product_id, ci.quantity, p.name, p.price_kopecks, p.currency, p.stock
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY ci.product_id`,
      [userId]
    );

    if (cartRows.length === 0) {
      throw badRequest('Cart is empty');
    }

    // A single order may not mix products from different currencies.
    const currencies = new Set(cartRows.map((r: any) => r.currency as string));
    if (currencies.size > 1) {
      const details = cartRows.map((r: any) => ({
        product_id: r.product_id,
        name: r.name,
        currency: r.currency,
      }));
      throw conflict('Order cannot mix products from different currencies', {
        currencies: [...currencies],
        products: details,
      });
    }
    const orderCurrency = normalizeCurrency([...currencies][0]);

    // Lock products in id order to avoid deadlocks.
    const ids = cartRows.map((r: any) => r.product_id);
    await client.query('SELECT id FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);

    let total = 0;
    const lines: {
      product_id: number;
      product_name: string;
      price_kopecks: number;
      quantity: number;
      line_total_kopecks: number;
    }[] = [];

    for (const row of cartRows) {
      const price = Number(row.price_kopecks);
      const qty = Number(row.quantity);
      // Re-read stock after lock to be safe.
      const { rows: stockRows } = await client.query('SELECT stock FROM products WHERE id = $1', [row.product_id]);
      const stock = Number(stockRows[0].stock);
      if (stock < qty) {
        throw conflict(`Insufficient stock for "${row.name}"`, {
          product_id: row.product_id,
          required: qty,
          available: stock,
        });
      }
      await client.query('UPDATE products SET stock = stock - $1, updated_at = now() WHERE id = $2', [qty, row.product_id]);
      const lineTotal = price * qty;
      total += lineTotal;
      lines.push({
        product_id: row.product_id,
        product_name: row.name,
        price_kopecks: price,
        quantity: qty,
        line_total_kopecks: lineTotal,
      });
    }

    // Apply the buyer discount rules to the subtotal (promo code + 10% threshold).
    const calc = computeOrderTotal(total, orderCurrency, promoCode);

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (user_id, status, total_kopecks, discount_kopecks, promo_code, currency)
       VALUES ($1, 'pending', $2, $3, $4, $5)
       RETURNING *`,
      [userId, calc.total_kopecks, calc.discount_kopecks, calc.promo_code, orderCurrency]
    );
    const order = normalizeOrder(orderRows[0]);

    for (const line of lines) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity, line_total_kopecks)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [order.id, line.product_id, line.product_name, line.price_kopecks, line.quantity, line.line_total_kopecks]
      );
    }

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);

    const [withItems] = await attachItems([order], client);
    return withItems;
  });
}

/** Lists orders for the given user (owner) or all users (admin). */
export async function listOrders(
  userId: number | null,
  limit = 100,
  offset = 0,
  status?: string
): Promise<OrderWithItems[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (userId !== null) {
    params.push(userId);
    conditions.push(`user_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);
  const limitIdx = params.length - 1;
  const offsetIdx = params.length;

  const { rows } = await query<Order>(
    `SELECT * FROM orders ${where} ORDER BY created_at DESC, id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return attachItems(rows.map(normalizeOrder));
}

/** Gets one order by id. Owner-or-privileged-viewer access. */
export async function getOrder(id: number, userId: number, role: string): Promise<OrderWithItems> {
  const { rows } = await query<Order>('SELECT * FROM orders WHERE id = $1', [id]);
  if (rows.length === 0) throw notFound('Order not found');
  const order = normalizeOrder(rows[0]);
  if (order.user_id !== userId && !isAnyViewer(role)) throw notFound('Order not found');
  const [withItems] = await attachItems([order]);
  return withItems;
}

/**
 * Payment input. `method` selects the gateway; omitted method means 'card'.
 * Card fields are only used with the card gateway, payerEmail only with PayPal.
 */
export type PaymentMethod = 'card' | 'paypal';

export interface CardPaymentInput {
  method?: 'card';
  cardNumber: string;
  expMonth: string;
  expYear: string;
  cvv: string;
}

export interface PaypalPaymentInput {
  method: 'paypal';
  payerEmail: string;
}

export type PaymentInput = CardPaymentInput | PaypalPaymentInput;

export interface PaymentResult {
  success: boolean;
  method: PaymentMethod;
  currency: Currency;
  transactionId?: string;
  error?: string;
  paypalOrderId?: string;
}

/** Pays a pending order through the selected gateway (card or PayPal). */
export async function payOrder(
  orderId: number,
  userId: number,
  role: string,
  payment: PaymentInput
): Promise<{ order: OrderWithItems; payment: PaymentResult }> {
  const method: PaymentMethod = payment.method === 'paypal' ? 'paypal' : 'card';

  return withTransaction(async (client) => {
    // Lock the order row so concurrent payments cannot both succeed.
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (rows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(rows[0]);
    if (role !== 'customer' && role !== 'admin') {
      throw forbidden('Your role cannot pay orders');
    }
    if (order.user_id !== userId && role !== 'admin') throw notFound('Order not found');
    if (order.status !== 'pending') {
      throw conflict(`Order is already ${order.status}`);
    }

    const currency = normalizeCurrency(order.currency);

    // Business rule: an order below the minimum payable amount cannot be paid.
    assertMinimumPayment(order.total_kopecks, currency);

    let result: { success: boolean; transactionId?: string; error?: string; paypalOrderId?: string };
    if (method === 'paypal') {
      result = await payViaPaypal({
        amountKopecks: order.total_kopecks,
        payerEmail: (payment as PaypalPaymentInput).payerEmail,
        currency,
      });
    } else {
      const card = payment as CardPaymentInput;
      result = await chargeCard({
        cardNumber: card.cardNumber,
        expMonth: card.expMonth,
        expYear: card.expYear,
        cvv: card.cvv,
        amountKopecks: order.total_kopecks,
        currency,
      });
    }

    if (!result.success) {
      throw badRequest('Payment failed', { method, reason: result.error, paypalOrderId: result.paypalOrderId });
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now(),
         payment_method = $2, payment_transaction_id = $3
       WHERE id = $1 RETURNING *`,
      [order.id, method, result.transactionId ?? null]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const [withItems] = await attachItems([updated], client);
    return {
      order: withItems,
      payment: {
        success: true,
        method,
        currency,
        transactionId: result.transactionId,
        paypalOrderId: result.paypalOrderId,
      },
    };
  });
}

export interface CancellationResult {
  order: OrderWithItems;
  refund: { success: true; transactionId: string; method: PaymentMethod; currency: Currency; reason: string } | null;
  notification: { success: boolean; id?: string; error?: string } | null;
}

/**
 * Refunds a paid order through the same gateway it was paid with.
 * Throws an HttpError if the refund cannot be completed.
 */
async function refundOrder(
  order: Order,
  reason: string
): Promise<{ transactionId: string; method: PaymentMethod; currency: Currency; reason: string }> {
  const method: PaymentMethod = order.payment_method ?? 'card';
  const currency = normalizeCurrency(order.currency);
  const transactionId = order.payment_transaction_id;
  if (!transactionId) {
    throw badRequest('Cannot refund: order has no payment transaction');
  }

  let refund: { success: boolean; transactionId?: string; error?: string };
  if (method === 'paypal') {
    refund = await refundPaypalCapture({ captureId: transactionId, amountKopecks: order.total_kopecks, currency });
  } else {
    refund = await refundCard({ transactionId, amountKopecks: order.total_kopecks, currency });
  }
  if (!refund.success || !refund.transactionId) {
    throw badRequest('Refund failed', { method, reason: refund.error });
  }
  return { transactionId: refund.transactionId, method, currency, reason };
}

/**
 * Cancels an order and returns reserved stock to the warehouse.
 *  - anything with assembly started: 409 (paid AND unpaid)
 *  - pending: restock only, no refund
 *  - paid:    refund via the original gateway + restock
 *  - delivered/cancelled: 409
 *  - reason is required and recorded on the order, in the refund and in the
 *    notification sent to the buyer.
 * The notification is best-effort: a failure never rolls back the cancellation.
 */
export async function cancelOrder(
  orderId: number,
  userId: number,
  role: string,
  reason: string
): Promise<CancellationResult> {
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason) {
    throw badRequest('reason is required (cancellation reason)');
  }
  if (trimmedReason.length > 500) {
    throw badRequest('reason must be at most 500 characters');
  }

  const { withItems, refund, buyerEmail } = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (orderRows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(orderRows[0]);
    if (!(CANCEL_ROLES as readonly string[]).includes(role)) {
      throw forbidden('Your role cannot cancel orders');
    }
    if (order.user_id !== userId && role !== 'admin') throw notFound('Order not found');

    if (order.status === 'delivered') {
      throw conflict('Delivered orders cannot be cancelled');
    }
    if (order.status === 'cancelled') {
      throw conflict('Order is already cancelled');
    }
    if (order.assembly_started_at) {
      throw conflict('Order cannot be cancelled: assembly has started');
    }

    const { rows: buyerRows } = await client.query(
      'SELECT email FROM users WHERE id = $1',
      [order.user_id]
    );
    const email = buyerRows[0]?.email;

    // Refund a paid order first; fail fast before mutating anything.
    let refund: { transactionId: string; method: PaymentMethod; currency: Currency; reason: string } | null = null;
    if (order.status === 'paid') {
      refund = await refundOrder(order, trimmedReason);
    }

    const { rows: items } = await client.query('SELECT * FROM order_items WHERE order_id = $1', [order.id]);
    for (const item of items) {
      await client.query(
        'UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2',
        [Number(item.quantity), item.product_id]
      );
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now(),
         cancel_reason = $2, refunded_at = $3, refund_transaction_id = $4
       WHERE id = $1 RETURNING *`,
      [order.id, trimmedReason, refund ? new Date() : null, refund?.transactionId ?? null]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const withItems = (await attachItems([updated], client))[0];

    return { withItems, refund, buyerEmail: email as string | undefined };
  });

  // Send the notification only after the cancellation is committed.
  let notification: CancellationResult['notification'] = null;
  if (buyerEmail) {
    const subject = refund ? `Order #${orderId} cancelled, refund processed` : `Order #${orderId} cancelled`;
    const orderCurrency = withItems.currency;
    const amount = withItems.total_kopecks / 100;
    const body = refund
      ? `Your order #${orderId} has been cancelled. Reason: ${withItems.cancel_reason}. A refund of ${amount} ${orderCurrency} was processed via ${refund.method} (${refund.transactionId}).`
      : `Your order #${orderId} has been cancelled. Reason: ${withItems.cancel_reason}. The goods were not paid for, no refund is required.`;
    notification = await sendNotification({ to: buyerEmail, subject, body });
  }

  return {
    order: withItems,
    refund: refund
      ? {
          success: true as const,
          transactionId: refund.transactionId,
          method: refund.method,
          currency: refund.currency,
          reason: refund.reason,
        }
      : null,
    notification,
  };
}

/**
 * Marks a paid order as delivered (admin action). Delivered orders can no
 * longer be cancelled.
 */
export async function deliverOrder(orderId: number): Promise<OrderWithItems> {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (rows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(rows[0]);
    if (order.status !== 'paid') {
      throw conflict(`Order cannot be delivered from status "${order.status}" (must be "paid")`);
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
      [order.id]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const [withItems] = await attachItems([updated], client);
    return withItems;
  });
}

/**
 * Marks an order as assembled (admin/warehouse action). Once assembly has
 * started an order can no longer be cancelled — neither paid nor unpaid.
 * One-way flag: it cannot be unset here.
 */
export async function startAssembly(orderId: number): Promise<OrderWithItems> {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (rows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(rows[0]);
    if (order.assembly_started_at) {
      throw conflict('Assembly has already started');
    }
    if (order.status === 'cancelled') {
      throw conflict('Cancelled orders cannot be assembled');
    }
    if (order.status === 'delivered') {
      throw conflict('Delivered orders cannot be assembled');
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET assembly_started_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
      [order.id]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const [withItems] = await attachItems([updated], client);
    return withItems;
  });
}

// Re-export the payment input types so routes can import them from one place.
export type { CardPaymentInput, PaypalPaymentInput, PaymentInput, PaymentMethod, PaymentResult };
