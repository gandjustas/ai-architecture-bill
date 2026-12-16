import { PoolClient } from 'pg';
import { query, withTransaction } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { CANCEL_ROLES, Currency, Order, OrderItem, OrderPayment, OrderRefund, OrderRefundAllocation, OrderRefundItem, OrderStatus, PaymentMethod } from '../types';
import { normalizeCurrency, assertMinimumPayment } from '../utils/currency';
import { computeOrderTotal, normalizePromoCode } from '../utils/discount';
import { normalizeDeliveryAddress } from '../utils/region';
import { chargeCard, refundCard } from './paymentGateway';
import { payViaPaypal, refundPaypalCapture } from './paypalGateway';
import { sendNotification } from './notificationService';

export interface OrderWithItems extends Order {
  items: OrderItem[];
  payments: OrderPayment[];
  refunds: OrderRefund[];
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
  /** every successful payment for the order (partial payments included) */
  payments: OrderPayment[];
  /** sum of successful payments */
  paid_amount_kopecks: number;
  /** amount still missing to reach `total_kopecks` (0 once paid) */
  remaining_kopecks: number;
  /** sum of partial refunds issued for the order (0 when none) */
  refunded_amount_kopecks: number;
  /** Derived payment state: unpaid | partial | paid | delivered | refunded | cancelled */
  payment_status: 'unpaid' | 'partial' | 'paid' | 'delivered' | 'refunded' | 'cancelled';
}

export function toSupportView(order: OrderWithItems): SupportOrderView {
  const paid = order.payments.reduce((sum, p) => sum + p.amount_kopecks, 0);
  const remaining = Math.max(0, order.total_kopecks - paid);
  const refundedAmount = order.refunds.reduce((sum, r) => sum + r.amount_kopecks, 0);
  let payment_status: SupportOrderView['payment_status'];
  if (order.status === 'cancelled' && order.refunded_at) payment_status = 'refunded';
  else if (order.status === 'cancelled') payment_status = 'cancelled';
  else if (order.status === 'delivered') payment_status = 'delivered';
  else if (order.status === 'paid' || paid >= order.total_kopecks) payment_status = 'paid';
  else if (paid > 0) payment_status = 'partial';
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
    payments: order.payments,
    paid_amount_kopecks: paid,
    remaining_kopecks: remaining,
    refunded_amount_kopecks: refundedAmount,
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

function normalizePayment(row: any): OrderPayment {
  return {
    ...row,
    amount_kopecks: Number(row.amount_kopecks),
  };
}

/** Parses a JSONB column that may arrive as a parsed object or a string. */
function parseJsonArray(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeRefundItem(raw: any): OrderRefundItem {
  return {
    product_id: Number(raw.product_id),
    quantity: Number(raw.quantity),
    line_total_kopecks: Number(raw.line_total_kopecks),
  };
}

function normalizeRefundAllocation(raw: any): OrderRefundAllocation {
  return {
    payment_id: Number(raw.payment_id),
    method: raw.method as PaymentMethod,
    original_transaction_id: String(raw.original_transaction_id),
    transaction_id: String(raw.transaction_id),
    amount_kopecks: Number(raw.amount_kopecks),
  };
}

function normalizeRefund(row: any): OrderRefund {
  return {
    id: Number(row.id),
    order_id: Number(row.order_id),
    amount_kopecks: Number(row.amount_kopecks),
    reason: String(row.reason),
    items: parseJsonArray(row.items).map(normalizeRefundItem),
    allocations: parseJsonArray(row.allocations).map(normalizeRefundAllocation),
    created_at: new Date(row.created_at),
  };
}

async function attachItemsAndPayments(
  orders: Order[],
  client: PoolClient | null = null
): Promise<OrderWithItems[]> {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const queries = [
    client
      ? client.query('SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids])
      : query('SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids]),
    client
      ? client.query('SELECT * FROM order_payments WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids])
      : query('SELECT * FROM order_payments WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids]),
    client
      ? client.query('SELECT * FROM order_refunds WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids])
      : query('SELECT * FROM order_refunds WHERE order_id = ANY($1::int[]) ORDER BY id ASC', [ids]),
  ] as [any, any, any];
  const [{ rows: itemRows }, { rows: paymentRows }, { rows: refundRows }] = await Promise.all(queries);

  const itemsByOrder = new Map<number, OrderItem[]>();
  for (const row of itemRows) {
    const item = normalizeItem(row);
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }

  const paymentsByOrder = new Map<number, OrderPayment[]>();
  for (const row of paymentRows) {
    const payment = normalizePayment(row);
    const list = paymentsByOrder.get(payment.order_id) ?? [];
    list.push(payment);
    paymentsByOrder.set(payment.order_id, list);
  }

  const refundsByOrder = new Map<number, OrderRefund[]>();
  for (const row of refundRows) {
    const refund = normalizeRefund(row);
    const list = refundsByOrder.get(refund.order_id) ?? [];
    list.push(refund);
    refundsByOrder.set(refund.order_id, list);
  }

  return orders.map((o) => ({
    ...o,
    items: itemsByOrder.get(o.id) ?? [],
    payments: paymentsByOrder.get(o.id) ?? [],
    refunds: refundsByOrder.get(o.id) ?? [],
  }));
}

/**
 * Creates an order from the user's cart inside a transaction:
 * locks products -> checks stock -> decrements -> creates order + items -> clears cart.
 * An optional promo code is applied — the order total is the discounted amount.
 * A delivery address is required — it is stored on the order and its
 * normalized region scopes the order for ops teams.
 */
export async function checkout(
  userId: number,
  promoCode?: unknown,
  deliveryAddress?: unknown
): Promise<OrderWithItems> {
  // Validate the promo code and the delivery address up-front (fail fast, before locking).
  normalizePromoCode(promoCode);
  const { address, region: deliveryRegion } = normalizeDeliveryAddress(deliveryAddress);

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
      `INSERT INTO orders (user_id, status, total_kopecks, discount_kopecks, promo_code, currency, delivery_address, delivery_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [userId, calc.total_kopecks, calc.discount_kopecks, calc.promo_code, orderCurrency, address, deliveryRegion]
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

    const [withItems] = await attachItemsAndPayments([order], client);
    return withItems;
  });
}

/** Viewer scope: a customer (owner filter) or an ops role (region filter). */
export interface OrderViewer {
  /** set for customers — only own orders */
  userId: number | null;
  /** set for ops roles — orders in this region only; null means "nothing visible" */
  region: string | null;
}

/** Lists orders visible to the viewer: own orders (customer) or orders in
 *  the viewer's region (manager/admin/support). */
export async function listOrders(
  viewer: OrderViewer,
  limit = 100,
  offset = 0,
  status?: string
): Promise<OrderWithItems[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (viewer.userId !== null) {
    params.push(viewer.userId);
    conditions.push(`user_id = $${params.length}`);
  } else {
    // Ops roles: region-scoped. A missing region renders everything invisible.
    if (!viewer.region) return [];
    params.push(viewer.region);
    conditions.push(`delivery_region = $${params.length}`);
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
  return attachItemsAndPayments(rows.map(normalizeOrder));
}

/** Gets one order by id. Customer: own orders (region-independent). All other
 *  roles: orders in the viewer's region only — cross-region access is a 404. */
export async function getOrder(
  id: number,
  viewer: { userId: number; role: string; region: string | null }
): Promise<OrderWithItems> {
  const { rows } = await query<Order>('SELECT * FROM orders WHERE id = $1', [id]);
  if (rows.length === 0) throw notFound('Order not found');
  const order = normalizeOrder(rows[0]);
  if (viewer.role === 'customer') {
    if (order.user_id !== viewer.userId) throw notFound('Order not found');
  } else {
    if (!viewer.region || viewer.region !== order.delivery_region) throw notFound('Order not found');
  }
  const [withItems] = await attachItemsAndPayments([order]);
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
  /** optional amount in minor units — defaults to the remaining balance */
  amount_kopecks?: number;
}

export interface PaypalPaymentInput {
  method: 'paypal';
  payerEmail: string;
  /** optional amount in minor units — defaults to the remaining balance */
  amount_kopecks?: number;
}

export type PaymentInput = CardPaymentInput | PaypalPaymentInput;

export interface PaymentResult {
  success: boolean;
  method: PaymentMethod;
  currency: Currency;
  /** amount charged for this payment */
  amount_kopecks: number;
  transactionId?: string;
  error?: string;
  paypalOrderId?: string;
  /** true when this payment completed the order */
  completed: boolean;
}

/** Pays a pending (partially paid or unpaid) order through the selected gateway.
 *  Partial payments are allowed — the buyer can pay in several parts, any mix
 *  of gateways. Overpayment is forbidden, the order becomes paid when the
 *  sum of successful payments reaches the order total. */
export async function payOrder(
  orderId: number,
  userId: number,
  role: string,
  region: string | null,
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
    if (role === 'admin' && (!region || region !== order.delivery_region)) throw notFound('Order not found');
    if (order.status !== 'pending') {
      throw conflict(`Order is already ${order.status}`);
    }

    const currency = normalizeCurrency(order.currency);

    // Business rule: an order below the minimum payable amount cannot be paid.
    assertMinimumPayment(order.total_kopecks, currency);

    // Sum of successful payments so far.
    const { rows: paidRows } = await client.query(
      'SELECT amount_kopecks FROM order_payments WHERE order_id = $1',
      [order.id]
    );
    const paidSum = paidRows.reduce((sum, r) => sum + Number(r.amount_kopecks), 0);
    const remaining = order.total_kopecks - paidSum;
    if (remaining <= 0) {
      throw conflict('Order is already fully paid', { paid_amount_kopecks: paidSum, total_kopecks: order.total_kopecks });
    }

    const requested = (payment as { amount_kopecks?: number }).amount_kopecks;
    const amount = requested === undefined ? remaining : requested;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw badRequest('amount_kopecks must be a positive integer');
    }
    if (amount > remaining) {
      throw badRequest('Overpayment is not allowed', {
        amount_kopecks: amount,
        remaining_kopecks: remaining,
        total_kopecks: order.total_kopecks,
        paid_amount_kopecks: paidSum,
      });
    }

    let result: { success: boolean; transactionId?: string; error?: string; paypalOrderId?: string };
    if (method === 'paypal') {
      result = await payViaPaypal({
        amountKopecks: amount,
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
        amountKopecks: amount,
        currency,
      });
    }

    if (!result.success) {
      throw badRequest('Payment failed', { method, reason: result.error, paypalOrderId: result.paypalOrderId });
    }

    await client.query(
      `INSERT INTO order_payments (order_id, amount_kopecks, currency, method, transaction_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [order.id, amount, currency, method, result.transactionId ?? 'unknown']
    );

    const newPaid = paidSum + amount;
    const completed = newPaid >= order.total_kopecks;

    // Update the order: on completion the status flips and paid_at is set;
    // otherwise only the latest payment summary is refreshed.
    const { rows: updatedRows } = completed
      ? await client.query(
          `UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now(),
             payment_method = $2, payment_transaction_id = $3
           WHERE id = $1 RETURNING *`,
          [order.id, method, result.transactionId ?? null]
        )
      : await client.query(
          `UPDATE orders SET payment_method = $2, payment_transaction_id = $3, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [order.id, method, result.transactionId ?? null]
        );
    const updated = normalizeOrder(updatedRows[0]);
    const [withItems] = await attachItemsAndPayments([updated], client);

    return {
      order: withItems,
      payment: {
        success: true,
        method,
        currency,
        amount_kopecks: amount,
        transactionId: result.transactionId,
        paypalOrderId: result.paypalOrderId,
        completed,
      },
    };
  });
}

export interface RefundEntry {
  method: PaymentMethod;
  amount_kopecks: number;
  currency: Currency;
  /** the original payment transaction being refunded */
  original_transaction_id: string;
  /** the refund transaction id (from the stub gateway) */
  transaction_id: string;
}

export interface CancellationResult {
  order: OrderWithItems;
  refund: { success: true; reason: string; refunds: RefundEntry[] } | null;
  notification: { success: boolean; id?: string; error?: string } | null;
}

/**
 * Loads the partial-refund state for an order:
 *  - refunded amount per payment (from partial refunds)
 *  - refunded quantity per product (from partial refunds)
 *  - the total refunded so far
 */
async function loadPartialRefundState(
  client: PoolClient,
  orderId: number
): Promise<{
  refundedByPayment: Map<number, number>;
  refundedQtyByProduct: Map<number, number>;
  totalRefunded: number;
}> {
  const { rows } = await client.query(
    'SELECT * FROM order_refunds WHERE order_id = $1 ORDER BY id ASC',
    [orderId]
  );
  const refundedByPayment = new Map<number, number>();
  const refundedQtyByProduct = new Map<number, number>();
  let totalRefunded = 0;
  for (const row of rows) {
    totalRefunded += Number(row.amount_kopecks);
    for (const item of parseJsonArray(row.items).map(normalizeRefundItem)) {
      refundedQtyByProduct.set(item.product_id, (refundedQtyByProduct.get(item.product_id) ?? 0) + item.quantity);
    }
    for (const alloc of parseJsonArray(row.allocations).map(normalizeRefundAllocation)) {
      refundedByPayment.set(alloc.payment_id, (refundedByPayment.get(alloc.payment_id) ?? 0) + alloc.amount_kopecks);
    }
  }
  return { refundedByPayment, refundedQtyByProduct, totalRefunded };
}

/**
 * Splits `amount` across payments (oldest first), up to each payment's own
 * remaining refundable amount. The caller must guarantee the amount is no
 * larger than the total remaining.
 */
function allocateRefund(
  payments: OrderPayment[],
  remainingByPayment: Map<number, number>,
  amount: number
): { payment: OrderPayment; amount: number }[] {
  const allocations: { payment: OrderPayment; amount: number }[] = [];
  let left = amount;
  for (const payment of payments) {
    if (left <= 0) break;
    const remaining = remainingByPayment.get(payment.id) ?? 0;
    const take = Math.min(remaining, left);
    if (take > 0) {
      allocations.push({ payment, amount: take });
      left -= take;
    }
  }
  if (left > 0) {
    throw badRequest('Refund exceeds the refundable amount');
  }
  return allocations;
}

/**
 * Refunds the given allocations through the gateway the payment was made with.
 * Throws an HttpError if any refund cannot be completed — callers must not
 * mutate anything then.
 */
async function refundAllocations(
  allocations: { payment: OrderPayment; amount: number }[]
): Promise<RefundEntry[]> {
  const refunds: RefundEntry[] = [];
  for (const { payment, amount } of allocations) {
    const currency = normalizeCurrency(payment.currency);
    let refund: { success: boolean; transactionId?: string; error?: string };
    if (payment.method === 'paypal') {
      refund = await refundPaypalCapture({
        captureId: payment.transaction_id,
        amountKopecks: amount,
        currency,
      });
    } else {
      refund = await refundCard({
        transactionId: payment.transaction_id,
        amountKopecks: amount,
        currency,
      });
    }
    if (!refund.success || !refund.transactionId) {
      throw badRequest('Refund failed', { method: payment.method, reason: refund.error, payment_id: payment.id });
    }
    refunds.push({
      method: payment.method,
      amount_kopecks: amount,
      currency,
      original_transaction_id: payment.transaction_id,
      transaction_id: refund.transactionId,
    });
  }
  return refunds;
}

/**
 * Cancels an order and returns reserved stock to the warehouse.
 *  - anything with assembly started: 409 (paid AND unpaid)
 *  - pending, no successful payments: restock only, no refund
 *  - pending OR paid, with successful payments: refund every successful
 *    payment through the gateway it was paid with + restock
 *  - delivered/cancelled: 409
 *  - reason is required and recorded on the order, in the refund and in the
 *    notification sent to the buyer.
 * The notification is best-effort: a failure never rolls back the cancellation.
 */
export async function cancelOrder(
  orderId: number,
  userId: number,
  role: string,
  reason: string,
  region: string | null
): Promise<CancellationResult> {
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason) {
    throw badRequest('reason is required (cancellation reason)');
  }
  if (trimmedReason.length > 500) {
    throw badRequest('reason must be at most 500 characters');
  }

  const { withItems, refunds, buyerEmail } = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (orderRows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(orderRows[0]);
    if (!(CANCEL_ROLES as readonly string[]).includes(role)) {
      throw forbidden('Your role cannot cancel orders');
    }
    if (order.user_id !== userId && role !== 'admin' && role !== 'manager') throw notFound('Order not found');
    if ((role === 'admin' || role === 'manager') && (!region || region !== order.delivery_region)) {
      throw notFound('Order not found');
    }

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

    // Refund what is left of the successful payments (a partial refund may
    // already have been issued) — fail fast before mutating anything.
    const { rows: paymentRows } = await client.query(
      'SELECT * FROM order_payments WHERE order_id = $1 ORDER BY id ASC',
      [order.id]
    );
    const payments = paymentRows.map(normalizePayment);
    const partialState = await loadPartialRefundState(client, order.id);
    const remainingByPayment = new Map<number, number>();
    for (const payment of payments) {
      remainingByPayment.set(payment.id, payment.amount_kopecks - (partialState.refundedByPayment.get(payment.id) ?? 0));
    }
    const totalRemaining = [...remainingByPayment.values()].reduce((sum, a) => sum + a, 0);
    const allocations = totalRemaining > 0 ? allocateRefund(payments, remainingByPayment, totalRemaining) : [];
    const refunds = allocations.length > 0 ? await refundAllocations(allocations) : null;

    // Return only the positions that were not already refunded.
    const { rows: items } = await client.query('SELECT * FROM order_items WHERE order_id = $1', [order.id]);
    const remainingItems: { product_id: number; quantity: number; line_total_kopecks: number }[] = [];
    for (const item of items) {
      const remainingQty = Number(item.quantity) - (partialState.refundedQtyByProduct.get(item.product_id) ?? 0);
      if (remainingQty <= 0) continue;
      await client.query(
        'UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2',
        [remainingQty, item.product_id]
      );
      remainingItems.push({
        product_id: item.product_id,
        quantity: remainingQty,
        line_total_kopecks: Number(item.price_kopecks) * remainingQty,
      });
    }

    // Record the cancellation refund in the same audit trail as partial refunds.
    if (refunds) {
      const refundAllocationRows: OrderRefundAllocation[] = refunds.map((entry, idx) => ({
        payment_id: allocations[idx].payment.id,
        method: entry.method,
        original_transaction_id: entry.original_transaction_id,
        transaction_id: entry.transaction_id,
        amount_kopecks: entry.amount_kopecks,
      }));
      const cancellationItems: OrderRefundItem[] = remainingItems.map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity,
        line_total_kopecks: item.line_total_kopecks,
      }));
      const totalRemainingRefunded = refunds.reduce((sum, r) => sum + r.amount_kopecks, 0);
      await client.query(
        `INSERT INTO order_refunds (order_id, amount_kopecks, reason, items, allocations)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, totalRemainingRefunded, trimmedReason, JSON.stringify(cancellationItems), JSON.stringify(refundAllocationRows)]
      );
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now(),
         cancel_reason = $2, refunded_at = $3, refund_transaction_id = $4
       WHERE id = $1 RETURNING *`,
      [order.id, trimmedReason, refunds ? new Date() : null, refunds ? refunds[refunds.length - 1].transaction_id : null]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const withItems = (await attachItemsAndPayments([updated], client))[0];

    return { withItems, refunds, buyerEmail: email as string | undefined };
  });

  // Send the notification only after the cancellation is committed.
  let notification: CancellationResult['notification'] = null;
  if (buyerEmail) {
    const subject = refunds ? `Order #${orderId} cancelled, refund processed` : `Order #${orderId} cancelled`;
    const orderCurrency = withItems.currency;
    const totalRefunded = refunds ? refunds.reduce((sum, r) => sum + r.amount_kopecks, 0) : 0;
    const refundedAmount = totalRefunded / 100;
    const methods = refunds ? [...new Set(refunds.map((r) => r.method))].join(', ') : '';
    const body = refunds
      ? `Your order #${orderId} has been cancelled. Reason: ${withItems.cancel_reason}. A refund of ${refundedAmount} ${orderCurrency} was processed across ${refunds.length} payment(s) via ${methods}.`
      : `Your order #${orderId} has been cancelled. Reason: ${withItems.cancel_reason}. The goods were not paid for, no refund is required.`;
    notification = await sendNotification({ to: buyerEmail, subject, body });
  }

  return {
    order: withItems,
    refund: refunds
      ? {
          success: true as const,
          reason: trimmedReason,
          refunds,
        }
      : null,
    notification,
  };
}

export interface RefundPartInput {
  product_id: number;
  quantity: number;
}

export interface RefundPartsInput {
  items: RefundPartInput[];
  reason: string;
}

export interface RefundPartsResult {
  refund: OrderRefund;
  order: OrderWithItems;
}

/**
 * Refunds part of an order — by returning positions, without cancelling it.
 *  - manager/admin only (region-scoped); customer/support: 403
 *  - cancelled orders: 409; no successful payments: 409
 *  - the refund amount is derived from the returned positions, scaled by the
 *    order's discount (subtotal × total / (total + discount))
 *  - cumulative refunds over all partial refunds must not exceed the paid amount
 *  - positions returned by the refund go back to stock
 *  - the refund is spread across the order's payments (oldest first)
 *  - the refund row (with items and per-payment allocation) is recorded
 */
export async function refundOrderParts(
  orderId: number,
  role: string,
  region: string | null,
  input: RefundPartsInput
): Promise<RefundPartsResult> {
  const trimmedReason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (!trimmedReason) {
    throw badRequest('reason is required (refund reason)');
  }
  if (trimmedReason.length > 500) {
    throw badRequest('reason must be at most 500 characters');
  }

  const rawItems = input?.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw badRequest('items must be a non-empty array of { product_id, quantity }');
  }
  if (rawItems.length > 100) {
    throw badRequest('items must contain at most 100 entries');
  }
  const merged = new Map<number, number>();
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const productId = Number(raw?.product_id);
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw badRequest(`items[${i}].product_id must be a positive integer`);
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw badRequest(`items[${i}].quantity must be a positive integer`);
    }
    if (quantity > 1000) {
      throw badRequest(`items[${i}].quantity must be at most 1000`);
    }
    merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  }
  const requestedItems = [...merged.entries()].map(([product_id, quantity]) => ({ product_id, quantity }));

  return withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (orderRows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(orderRows[0]);

    if (role !== 'manager' && role !== 'admin') {
      throw forbidden('Only managers and admins can refund orders');
    }
    if (!region || region !== order.delivery_region) throw notFound('Order not found');
    if (order.status === 'cancelled') {
      throw conflict('Cancelled orders cannot be refunded');
    }

    const { rows: paymentRows } = await client.query(
      'SELECT * FROM order_payments WHERE order_id = $1 ORDER BY id ASC',
      [order.id]
    );
    const payments = paymentRows.map(normalizePayment);
    if (payments.length === 0) {
      throw conflict('Order has no successful payments to refund');
    }

    const { rows: itemRows } = await client.query(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC',
      [order.id]
    );
    const lineItems = itemRows.map(normalizeItem);

    const partialState = await loadPartialRefundState(client, order.id);
    const paidSum = payments.reduce((sum, p) => sum + p.amount_kopecks, 0);

    // Validate the returned positions and compute the subtotal they carry.
    const refundItems: OrderRefundItem[] = [];
    let subtotalReturned = 0;
    for (const req of requestedItems) {
      const line = lineItems.find((li) => li.product_id === req.product_id);
      if (!line) {
        throw badRequest(`Product ${req.product_id} is not part of this order`, { product_id: req.product_id });
      }
      const refundedQty = partialState.refundedQtyByProduct.get(req.product_id) ?? 0;
      const remainingQty = line.quantity - refundedQty;
      if (req.quantity > remainingQty) {
        throw badRequest(
          `Requested quantity ${req.quantity} exceeds the refundable quantity for product ${req.product_id} (${remainingQty} remaining)`,
          { product_id: req.product_id, remaining_quantity: remainingQty }
        );
      }
      const lineTotal = line.price_kopecks * req.quantity;
      subtotalReturned += lineTotal;
      refundItems.push({ product_id: req.product_id, quantity: req.quantity, line_total_kopecks: lineTotal });
    }

    // Scale by the order's discount: the refund is what the buyer would actually have paid for these positions.
    const orderSubtotal = order.total_kopecks + order.discount_kopecks;
    const refundAmount = orderSubtotal > 0
      ? Math.floor((subtotalReturned * order.total_kopecks) / orderSubtotal)
      : 0;
    if (refundAmount <= 0) {
      throw badRequest('Nothing to refund');
    }

    // Cap: cumulative partial refunds must not exceed the amount actually paid.
    const cumulativeAfter = partialState.totalRefunded + refundAmount;
    if (cumulativeAfter > paidSum) {
      throw badRequest('Refund exceeds the amount paid', {
        refund_amount_kopecks: refundAmount,
        remaining_refundable_kopecks: paidSum - partialState.totalRefunded,
        paid_amount_kopecks: paidSum,
        refunded_amount_kopecks: partialState.totalRefunded,
      });
    }

    // Spread across the payments (oldest first), each up to its remaining amount.
    const remainingByPayment = new Map<number, number>();
    for (const payment of payments) {
      remainingByPayment.set(payment.id, payment.amount_kopecks - (partialState.refundedByPayment.get(payment.id) ?? 0));
    }
    const allocations = allocateRefund(payments, remainingByPayment, refundAmount);

    // Refund through the gateway — fail fast before mutating anything.
    const entries = await refundAllocations(allocations);

    // Restock the returned positions.
    for (const item of refundItems) {
      await client.query(
        'UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2',
        [item.quantity, item.product_id]
      );
    }

    const allocationRows: OrderRefundAllocation[] = entries.map((entry, idx) => ({
      payment_id: allocations[idx].payment.id,
      method: entry.method,
      original_transaction_id: entry.original_transaction_id,
      transaction_id: entry.transaction_id,
      amount_kopecks: entry.amount_kopecks,
    }));
    const { rows: refundRows } = await client.query(
      `INSERT INTO order_refunds (order_id, amount_kopecks, reason, items, allocations)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [order.id, refundAmount, trimmedReason, JSON.stringify(refundItems), JSON.stringify(allocationRows)]
    );
    const refund = normalizeRefund(refundRows[0]);

    const [withItems] = await attachItemsAndPayments([order], client);
    return { refund, order: withItems };
  });
}

/**
 * Marks a paid order as delivered (admin action). Delivered orders can no
 * longer be cancelled.
 */
export async function deliverOrder(orderId: number, region: string | null): Promise<OrderWithItems> {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (rows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(rows[0]);
    if (!region || region !== order.delivery_region) throw notFound('Order not found');
    if (order.status !== 'paid') {
      throw conflict(`Order cannot be delivered from status "${order.status}" (must be "paid")`);
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
      [order.id]
    );
    const updated = normalizeOrder(updatedRows[0]);
    const [withItems] = await attachItemsAndPayments([updated], client);
    return withItems;
  });
}

/**
 * Marks an order as assembled (admin/warehouse action). Once assembly has
 * started an order can no longer be cancelled — neither paid nor unpaid.
 * One-way flag: it cannot be unset here.
 */
export async function startAssembly(orderId: number, region: string | null): Promise<OrderWithItems> {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (rows.length === 0) throw notFound('Order not found');
    const order = normalizeOrder(rows[0]);
    if (!region || region !== order.delivery_region) throw notFound('Order not found');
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
    const [withItems] = await attachItemsAndPayments([updated], client);
    return withItems;
  });
}

// Re-export the payment input types so routes can import them from one place.
export type { CardPaymentInput, PaypalPaymentInput, PaymentInput, PaymentMethod, PaymentResult };
