import type { PoolClient } from 'pg';
import { query, withTransaction } from '../../db';
import { badRequest, conflict, notFound, paymentRequired, unprocessable } from '../../errors';
import type { AuthUser, Currency, DeliveryAddress, OrderStatus } from '../../types';
import { gateway, type CardInput } from '../payments/gateway';
import { paypalGateway } from '../payments/paypal';
import { sendNotification } from '../notifications/mailer';
import { calculateDiscount, formatMinor, normalizePromoCode } from './pricing';

export interface OrderItemView {
  productId: number;
  name: string;
  /** Snapshot of the product price at checkout, in kopecks. */
  unitPrice: number;
  quantity: number;
  /** unitPrice * quantity in kopecks. */
  lineTotal: number;
}

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'created' | 'succeeded' | 'declined';

export interface PaymentView {
  id: number;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  currency: Currency;
  cardLast4: string | null;
  accountEmail: string | null;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface OrderView {
  id: number;
  userId: number;
  status: OrderStatus;
  /** Currency of the order: total, item prices, payments and refunds. */
  currency: Currency;
  /** Sum of item line totals before the discount, in minor units. */
  subtotal: number;
  /** subtotal - total. */
  discount: number;
  /** Promo code that produced the discount, if a promo was applied. */
  promoCode: string | null;
  /** Order total after the discount, in the order currency's minor units. */
  total: number;
  /** Region taken from the delivery address; drives regional staff access. */
  deliveryRegion: string;
  /** Full delivery address snapshot entered by the buyer. */
  deliveryAddress: DeliveryAddress;
  /** Sum of successful payments so far (the order is paid when it reaches total). */
  paidAmount: number;
  /** Warehouse picking stage: once started, the order cannot be cancelled. */
  pickingStarted: boolean;
  pickingStartedAt: string | null;
  items: OrderItemView[];
  payments: PaymentView[];
  refunds: RefundView[];
  createdAt: string;
}

export interface RefundView {
  id: number;
  paymentId: number;
  provider: PaymentMethod;
  status: 'succeeded' | 'declined';
  amount: number;
  currency: Currency;
  /** Why the order was cancelled (provided by whoever cancelled it). */
  reason: string | null;
  refundId: string | null;
  failureReason: string | null;
  createdAt: string;
}

interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  currency: Currency;
  total: number;
  promo_code: string | null;
  delivery_region: string;
  delivery_address: DeliveryAddress | null;
  picking_started_at: Date | null;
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
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  currency: Currency;
  card_last4: string | null;
  account_email: string | null;
  approval_token: string | null;
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

interface RefundRow {
  id: number;
  order_id: number;
  payment_id: number;
  provider: PaymentMethod;
  status: 'succeeded' | 'declined';
  amount: number;
  currency: Currency;
  reason: string | null;
  refund_id: string | null;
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
      method: row.method,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      cardLast4: row.card_last4,
      accountEmail: row.account_email,
      transactionId: row.transaction_id,
      failureReason: row.failure_reason,
      createdAt: row.created_at.toISOString(),
    }));
}

function mapRefunds(rows: RefundRow[], orderId: number): RefundView[] {
  return rows
    .filter((row) => row.order_id === orderId)
    .map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      provider: row.provider,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      reason: row.reason,
      refundId: row.refund_id,
      failureReason: row.failure_reason,
      createdAt: row.created_at.toISOString(),
    }));
}

function mapOrders(
  orderRows: OrderRow[],
  itemRows: OrderItemRow[],
  paymentRows: PaymentRow[],
  refundRows: RefundRow[],
): OrderView[] {
  return orderRows.map((order) => {
    const items = itemRows.filter((row) => row.order_id === order.id);
    const subtotal = items.reduce((sum, row) => sum + row.unit_price * row.quantity, 0);
    const payments = paymentRows.filter((row) => row.order_id === order.id);
    const paidAmount = payments
      .filter((row) => row.status === 'succeeded')
      .reduce((sum, row) => sum + row.amount, 0);
    return {
      id: order.id,
      userId: order.user_id,
      status: order.status,
      currency: order.currency,
      subtotal,
      discount: subtotal - order.total,
      promoCode: order.promo_code,
      total: order.total,
      deliveryRegion: order.delivery_region,
      deliveryAddress: order.delivery_address as DeliveryAddress,
      paidAmount,
      pickingStarted: order.picking_started_at !== null,
      pickingStartedAt: order.picking_started_at ? order.picking_started_at.toISOString() : null,
      items: mapItems(items, order.id),
      payments: mapPayments(payments, order.id),
      refunds: mapRefunds(refundRows, order.id),
      createdAt: order.created_at.toISOString(),
    };
  });
}

async function loadOrderViews(
  client: PoolClient,
  where: string,
  params: unknown[],
): Promise<OrderView[]> {
  const orders = await client.query<OrderRow>(
    `SELECT id, user_id, status, currency, total, promo_code, delivery_region, delivery_address, picking_started_at, created_at FROM orders ${where} ORDER BY id`,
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
    'SELECT id, order_id, method, status, amount, currency, card_last4, account_email, approval_token, transaction_id, failure_reason, created_at FROM payments WHERE order_id = ANY($1) ORDER BY id',
    [orderIds],
  );
  const refunds = await client.query<RefundRow>(
    'SELECT id, order_id, payment_id, provider, status, amount, currency, reason, refund_id, failure_reason, created_at FROM refunds WHERE order_id = ANY($1) ORDER BY id',
    [orderIds],
  );
  return mapOrders(orders.rows, items.rows, payments.rows, refunds.rows);
}

/**
 * Business rule: an order cannot be paid if its total is below the minimum
 * payable amount — 100 RUB, or the stated equivalents 2 USD / 2 EUR
 * (thresholds in minor units per currency, no exchange rates involved).
 */
const MINIMUM_PAYABLE: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 };

function assertMinimumPayable(total: number, currency: Currency): void {
  const minimum = MINIMUM_PAYABLE[currency];
  if (total < minimum) {
    throw unprocessable(
      `Order total ${formatMinor(total)} ${currency} is below the minimum payable amount of ${formatMinor(minimum)} ${currency}`,
      { total, currency, minimum },
    );
  }
}

/**
 * Creates an order from the user's cart: snapshots prices, deducts stock,
 * clears the cart. The order takes the currency of its items — a cart that
 * mixes currencies cannot be checked out. An optional promo code (validated
 * against the known codes) and the volume discount reduce the order total.
 */
export async function checkout(userId: number, promoCode: string | undefined, deliveryAddress: DeliveryAddress): Promise<OrderView> {
  return withTransaction(async (client) => {
    const cartIdResult = await client.query<{ id: number }>('SELECT id FROM carts WHERE user_id = $1', [userId]);
    const cartId = cartIdResult.rows[0]?.id;

    let cartItems: { product_id: number; quantity: number }[] = [];
    if (cartId !== undefined) {
      const items = await client.query<{ product_id: number; quantity: number }>(
        'SELECT product_id, quantity FROM cart_items WHERE cart_id = $1 ORDER BY product_id',
        [cartId],
      );
      cartItems = items.rows;
    }

    if (cartItems.length === 0) {
      throw badRequest('Cart is empty');
    }

    // Lock products in a deterministic (id) order to avoid deadlocks between
    // concurrent checkouts, then read the snapshot data (name, price,
    // currency) and stock under the row lock, so concurrent modifications
    // cannot slip in between the read and the decrement.
    const productIds = cartItems.map((item) => item.product_id);
    const locked = await client.query<{
      id: number;
      name: string;
      price: number;
      currency: Currency;
      stock: number;
    }>('SELECT id, name, price, currency, stock FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
      productIds,
    ]);
    const productById = new Map(locked.rows.map((row) => [row.id, row]));

    const currencies = new Set<Currency>();
    for (const item of cartItems) {
      const product = productById.get(item.product_id);
      if (!product) {
        throw notFound(`Product ${item.product_id} not found`);
      }
      if (item.quantity > product.stock) {
        throw conflict(
          `Insufficient stock for product "${product.name}": requested ${item.quantity}, available ${product.stock}`,
          { productId: item.product_id },
        );
      }
      currencies.add(product.currency);
    }
    if (currencies.size > 1) {
      throw conflict('Cart contains products in different currencies; an order must use a single currency');
    }
    // The cart is not empty, so at least one currency has been collected.
    const orderCurrency = currencies.values().next().value as Currency;

    const normalizedPromo = normalizePromoCode(promoCode);
    const subtotal = cartItems.reduce((sum, item) => {
      const product = productById.get(item.product_id)!;
      return sum + product.price * item.quantity;
    }, 0);
    const discount = calculateDiscount(subtotal, orderCurrency, normalizedPromo);
    const total = subtotal - discount.amount;
    const orderResult = await client.query<OrderRow>(
      `INSERT INTO orders (user_id, status, total, currency, promo_code, delivery_region, delivery_address)
       VALUES ($1, 'pending_payment', $2, $3, $4, $5, $6::jsonb)
       RETURNING id, user_id, status, currency, total, promo_code, delivery_region, delivery_address, picking_started_at, created_at`,
      [userId, total, orderCurrency, discount.promoCode, deliveryAddress.region, JSON.stringify(deliveryAddress)],
    );
    const order = orderResult.rows[0];

    for (const item of cartItems) {
      const product = productById.get(item.product_id)!;
      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.product_id, product.name, product.price, item.quantity],
      );
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [item.quantity, item.product_id]);
    }

    await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);

    const [view] = await loadOrderViews(client, 'WHERE id = $1', [order.id]);
    return view;
  });
}

/**
 * Customers see only their own orders; managers and admins see the orders
 * of their own region; support sees its own orders.
 */
export async function listOrders(user: AuthUser): Promise<OrderView[]> {
  return withTransaction(async (client) => {
    if (canSeeRegionOrders(user)) {
      return loadOrderViews(client, 'WHERE delivery_region = $1', [user.region]);
    }
    return loadOrderViews(client, 'WHERE user_id = $1', [user.id]);
  });
}

/** Managers and admins operate within their region; other roles are private buyers. */
function canSeeRegionOrders(user: AuthUser): boolean {
  return user.role === 'admin' || user.role === 'manager';
}

/** Returns the order if the user is allowed to see it, otherwise throws 404. */
export async function getOrderForUser(user: AuthUser, orderId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const where = canSeeRegionOrders(user)
      ? 'WHERE id = $1 AND delivery_region = $2'
      : 'WHERE id = $1 AND user_id = $2';
    const params = canSeeRegionOrders(user) ? [orderId, user.region] : [orderId, user.id];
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
    'SELECT id, user_id, status, currency, total, promo_code, delivery_region, delivery_address, picking_started_at, created_at FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const order = rows[0];
  if (!order || order.user_id !== userId) {
    throw notFound('Order not found');
  }
  return order;
}

/**
 * Fetches an order for cancellation: the owner can cancel their own order,
 * an admin can cancel orders of their own region. Everyone else gets a 404,
 * as if the order does not exist.
 */
async function getOrderForCancellation(client: PoolClient, user: AuthUser, orderId: number): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    'SELECT id, user_id, status, currency, total, promo_code, delivery_region, delivery_address, picking_started_at, created_at FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const order = rows[0];
  if (!order) {
    throw notFound('Order not found');
  }
  const isOwner = order.user_id === user.id;
  const isRegionalAdmin = user.role === 'admin' && order.delivery_region === user.region;
  if (!isOwner && !isRegionalAdmin) {
    throw notFound('Order not found');
  }
  return order;
}

export interface PayOrderResult {
  order: OrderView;
  payment: PaymentView;
}

export type CardPaymentRequest = {
  method: 'card';
  cardNumber: string;
  /** MM/YY. */
  expiry: string;
  /** 3 digits. */
  cvv: string;
  holder?: string;
  /** Payment amount in minor units; defaults to the whole remaining amount. */
  amount?: number;
};

export type PayPalPaymentRequest = {
  method: 'paypal';
  /** Payment amount in minor units; defaults to the whole remaining amount. */
  amount?: number;
};

export type PayRequest = CardPaymentRequest | PayPalPaymentRequest;

/**
 * A completed (or declined) payment outcome.
 */
export type PayOutcome =
  | { kind: 'completed'; order: OrderView; payment: PaymentView }
  | { kind: 'declined'; order: OrderView; payment: PaymentView }
  | {
      kind: 'paypal-session';
      order: OrderView;
      payment: PaymentView;
      approvalUrl: string;
      approvalToken: string;
    };

/** Sum of successful payments made towards the order so far. */
async function getSucceededPaidAmount(client: PoolClient, orderId: number): Promise<number> {
  const { rows } = await client.query<{ paid: string | number }>(
    "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
    [orderId],
  );
  return Number(rows[0].paid);
}

interface InsertPaymentInput {
  orderId: number;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  currency: Currency;
  cardLast4: string | null;
  accountEmail: string | null;
  approvalToken: string | null;
  transactionId: string | null;
  failureReason: string | null;
}

async function insertPayment(client: PoolClient, input: InsertPaymentInput): Promise<PaymentView> {
  const result = await client.query<PaymentRow>(
    `INSERT INTO payments (order_id, method, status, amount, currency, card_last4, account_email, approval_token, transaction_id, failure_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, order_id, method, status, amount, currency, card_last4, account_email, approval_token, transaction_id, failure_reason, created_at`,
    [
      input.orderId,
      input.method,
      input.status,
      input.amount,
      input.currency,
      input.cardLast4,
      input.accountEmail,
      input.approvalToken,
      input.transactionId,
      input.failureReason,
    ],
  );
  return mapPayments(result.rows, input.orderId)[0];
}

/**
 * Records one payment towards the order with the method chosen by the buyer.
 *
 * An order can be paid in parts: every call charges the requested amount
 * (or the whole remaining amount when `amount` is omitted), and any method
 * may be used for any installment. The order becomes `paid` as soon as the
 * sum of successful payments reaches the order total; a payment that would
 * push the paid amount above the total is rejected (overpayment is not
 * allowed).
 *
 * - `card`: the card gateway charges synchronously; a decline keeps the
 *   order pending so the buyer can retry.
 * - `paypal`: a payment session is created for the given amount and the
 *   buyer must approve it; the money moves only when `capturePayPalOrder`
 *   completes the flow.
 *
 * Only unpaid orders can be paid. Declined card attempts are recorded and
 * reported with HTTP 402.
 */
export async function payOrder(userId: number, orderId: number, request: PayRequest): Promise<PayOutcome> {
  const result = await withTransaction<PayOutcome>(async (client) => {
    const order = await getOwnedOrder(client, userId, orderId);
    if (order.status !== 'pending_payment') {
      throw conflict(`Order is not awaiting payment (current status: ${order.status})`);
    }
    // Business rule: too-small orders cannot be paid at all (card or PayPal).
    assertMinimumPayable(order.total, order.currency);

    const paidAmount = await getSucceededPaidAmount(client, orderId);
    const remaining = order.total - paidAmount;
    const amount = request.amount ?? remaining;
    if (amount > remaining) {
      throw conflict(
        `Payment amount ${formatMinor(amount)} ${order.currency} exceeds the remaining unpaid amount ${formatMinor(remaining)} ${order.currency}`,
        { requested: amount, remaining },
      );
    }

    if (request.method === 'paypal') {
      const session = paypalGateway.createPayment({
        orderId,
        amountKopecks: amount,
        currency: order.currency,
        description: `Order #${orderId}`,
      });
      const payment = await insertPayment(client, {
        orderId,
        method: 'paypal',
        status: 'created',
        amount,
        currency: order.currency,
        cardLast4: null,
        accountEmail: null,
        approvalToken: session.approvalToken,
        transactionId: session.id,
        failureReason: null,
      });
      const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
      if (!view) {
        throw notFound('Order not found');
      }
      return {
        kind: 'paypal-session',
        order: view,
        payment,
        approvalUrl: session.approvalUrl,
        approvalToken: session.approvalToken,
      };
    }

    const card: CardInput = {
      cardNumber: request.cardNumber,
      expiry: request.expiry,
      cvv: request.cvv,
      holder: request.holder,
    };
    const charge = gateway.charge(amount, card, order.currency);
    const payment = await insertPayment(client, {
      orderId,
      method: 'card',
      status: charge.status,
      amount,
      currency: order.currency,
      cardLast4: card.cardNumber.replace(/\s+/g, '').slice(-4),
      accountEmail: null,
      approvalToken: null,
      transactionId: charge.transactionId ?? null,
      failureReason: charge.failureReason ?? null,
    });
    if (charge.status === 'succeeded' && paidAmount + amount >= order.total) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
    }
    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }
    if (charge.status === 'declined') {
      return { kind: 'declined', order: view, payment };
    }
    return { kind: 'completed', order: view, payment };
  });

  if (result.kind === 'declined') {
    throw paymentRequired('Payment declined by gateway', { order: result.order, payment: result.payment });
  }
  return result;
}

/**
 * Captures a previously created PayPal payment session after the buyer has
 * approved it. Completes the order on success; a declined account keeps the
 * order pending (the buyer can start a new session or pay by card).
 */
export async function capturePayPalOrder(
  userId: number,
  orderId: number,
  input: { approvalToken: string; accountEmail: string },
): Promise<PayOrderResult> {
  const result = await withTransaction<
    | { outcome: 'completed'; order: OrderView; payment: PaymentView }
    | { outcome: 'declined'; order: OrderView; payment: PaymentView }
  >(async (client) => {
    // Lock the order row first: it serializes concurrent captures/cancels
    // and guarantees a single completion of the order.
    const order = await getOwnedOrder(client, userId, orderId);
    if (order.status !== 'pending_payment') {
      throw conflict(`Order is not awaiting payment (current status: ${order.status})`);
    }
    // Business rule: too-small orders cannot be paid, even via an old session.
    assertMinimumPayable(order.total, order.currency);

    // The approval token must belong to an open session of this order.
    const sessionResult = await client.query<PaymentRow>(
      'SELECT * FROM payments WHERE approval_token = $1 AND order_id = $2 FOR UPDATE',
      [input.approvalToken, orderId],
    );
    const session = sessionResult.rows[0];
    if (!session) {
      throw badRequest('Invalid approval token');
    }
    if (session.status !== 'created') {
      throw conflict('Payment session has already been processed');
    }

    // Another payment may have completed while the session was open.
    const paidAmount = await getSucceededPaidAmount(client, orderId);
    const remaining = order.total - paidAmount;
    if (session.amount > remaining) {
      throw conflict(
        `Capturing ${formatMinor(session.amount)} ${order.currency} would exceed the remaining unpaid amount ${formatMinor(remaining)} ${order.currency}`,
        { sessionAmount: session.amount, remaining },
      );
    }

    const capture = paypalGateway.capturePayment({
      paymentId: session.transaction_id ?? '',
      approvalToken: session.approval_token ?? '',
      accountEmail: input.accountEmail,
      amountKopecks: session.amount,
      currency: order.currency,
    });

    const updated = await client.query<PaymentRow>(
      `UPDATE payments
       SET status = $2,
           transaction_id = COALESCE($3, transaction_id),
           account_email = $4,
           failure_reason = $5
       WHERE id = $1
       RETURNING id, order_id, method, status, amount, currency, card_last4, account_email, approval_token, transaction_id, failure_reason, created_at`,
      [session.id, capture.status, capture.transactionId ?? null, input.accountEmail, capture.failureReason ?? null],
    );
    const payment = mapPayments(updated.rows, orderId)[0];
    if (!payment) {
      throw notFound('Payment not found');
    }

    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }

    if (capture.status === 'declined') {
      return { outcome: 'declined', order: view, payment };
    }

    if (paidAmount + session.amount >= order.total) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
    }
    const [paid] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!paid) {
      throw notFound('Order not found');
    }
    return { outcome: 'completed', order: paid, payment };
  });

  if (result.outcome === 'declined') {
    throw paymentRequired('Payment declined by gateway', { order: result.order, payment: result.payment });
  }
  return { order: result.order, payment: result.payment };
}

/**
 * Cancels an order and returns the reserved stock to the warehouse.
 *
 * The owner can always cancel their own order; an admin can cancel any
 * order. Managers and support cannot cancel other users' orders.
 *
 * - `pending_payment`: the order is simply cancelled.
 * - `paid`: every successful payment is refunded through the provider it
 *   was paid with; the order is cancelled only after all of them are
 *   refunded. If any provider declines, the order stays paid (HTTP 402) and
 *   the buyer can retry — already refunded payments are not refunded again.
 * - once warehouse picking has started, the order can no longer be
 *   cancelled — paid and unpaid alike.
 * - `delivered` / `cancelled`: rejected.
 *
 * The cancellation reason (provided by whoever cancels) is recorded on the
 * refund and included in the buyer notification.
 */
export async function cancelOrder(user: AuthUser, orderId: number, reason: string): Promise<OrderView> {
  const result = await withTransaction<
    { outcome: 'cancelled'; order: OrderView } | { outcome: 'refund-declined'; order: OrderView; refunds: RefundView[] }
  >(async (client) => {
    const order = await getOrderForCancellation(client, user, orderId);
    const buyerId = order.user_id;

    if (order.status === 'delivered') {
      throw conflict('Delivered orders cannot be cancelled');
    }
    if (order.status === 'cancelled') {
      throw conflict('Order has already been cancelled');
    }
    if (order.picking_started_at !== null) {
      throw conflict('Order picking has already started; it can no longer be cancelled');
    }

    if (order.status === 'pending_payment') {
      await returnStock(client, orderId);
      await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
      await sendNotification(client, {
        userId: buyerId,
        type: 'order_cancelled',
        payload: { orderId, reason },
      });
      const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
      if (!view) {
        throw notFound('Order not found');
      }
      return { outcome: 'cancelled', order: view };
    }

    // Paid order: refund EVERY successful payment that has not been refunded
    // yet, each through the provider it was paid with.
    const paymentResult = await client.query<PaymentRow>(
      `SELECT p.*
       FROM payments p
       WHERE p.order_id = $1
         AND p.status = 'succeeded'
         AND NOT EXISTS (
           SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded'
         )
       ORDER BY p.id
       FOR UPDATE`,
      [orderId],
    );
    const paymentsToRefund = paymentResult.rows;
    if (paymentsToRefund.length === 0) {
      throw conflict('Paid order has no successful payment to refund');
    }

    const refunds: RefundView[] = [];
    const declined: RefundView[] = [];
    for (const payment of paymentsToRefund) {
      const refundResult =
        payment.method === 'card'
          ? gateway.refund(payment.transaction_id ?? '', payment.amount, payment.currency)
          : paypalGateway.refund(payment.transaction_id ?? '', payment.amount, payment.currency);

      const refund = await insertRefund(client, {
        orderId,
        paymentId: payment.id,
        provider: payment.method,
        status: refundResult.status,
        amount: payment.amount,
        currency: payment.currency,
        reason,
        refundId: refundResult.refundId ?? null,
        failureReason: refundResult.failureReason ?? null,
      });
      refunds.push(refund);

      if (refundResult.status === 'declined') {
        declined.push(refund);
        await sendNotification(client, {
          userId: buyerId,
          type: 'refund_failed',
          payload: {
            orderId,
            paymentId: payment.id,
            provider: payment.method,
            reason,
            failureReason: refundResult.failureReason ?? null,
          },
        });
      }
    }

    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }

    if (declined.length > 0) {
      // The money for these payments is not back yet: the order stays paid,
      // the stock is not returned, the buyer can retry the cancellation.
      // Successfully refunded payments are skipped on the next attempt.
      return { outcome: 'refund-declined', order: view, refunds: declined };
    }

    await returnStock(client, orderId);
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    await sendNotification(client, {
      userId: buyerId,
      type: 'order_cancelled',
      payload: {
        orderId,
        reason,
        refunds: refunds.map((refund) => ({
          id: refund.id,
          paymentId: refund.paymentId,
          provider: refund.provider,
          amount: refund.amount,
          currency: refund.currency,
          reason: refund.reason,
          refundId: refund.refundId,
        })),
      },
    });
    const [cancelledView] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!cancelledView) {
      throw notFound('Order not found');
    }
    return { outcome: 'cancelled', order: cancelledView };
  });

  if (result.outcome === 'refund-declined') {
    throw paymentRequired('Refund declined by gateway', { order: result.order, refunds: result.refunds });
  }
  return result.order;
}

async function returnStock(client: PoolClient, orderId: number): Promise<void> {
  const items = await client.query<{ product_id: number; quantity: number }>(
    'SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
    [orderId],
  );
  for (const item of items.rows) {
    await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.quantity, item.product_id]);
  }
}

interface InsertRefundInput {
  orderId: number;
  paymentId: number;
  provider: PaymentMethod;
  status: 'succeeded' | 'declined';
  amount: number;
  currency: Currency;
  reason: string;
  refundId: string | null;
  failureReason: string | null;
}

async function insertRefund(client: PoolClient, input: InsertRefundInput): Promise<RefundView> {
  const result = await client.query<RefundRow>(
    `INSERT INTO refunds (order_id, payment_id, provider, status, amount, currency, reason, refund_id, failure_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, order_id, payment_id, provider, status, amount, currency, reason, refund_id, failure_reason, created_at`,
    [
      input.orderId,
      input.paymentId,
      input.provider,
      input.status,
      input.amount,
      input.currency,
      input.reason,
      input.refundId,
      input.failureReason,
    ],
  );
  return mapRefunds(result.rows, input.orderId)[0];
}

/**
 * Marks a paid order as delivered (admin operation).
 * Delivered orders can no longer be cancelled or refunded.
 */
export async function deliverOrder(orderId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<OrderRow>(
      'SELECT id, user_id, status, currency, total, promo_code, picking_started_at, created_at FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) {
      throw notFound('Order not found');
    }
    if (order.status !== 'paid') {
      throw conflict(`Only paid orders can be delivered (current status: ${order.status})`);
    }

    await client.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }
    return view;
  });
}

/**
 * Starts warehouse picking for an order (admin operation).
 * The order may still be unpaid at this point, but once picking has started
 * the order can no longer be cancelled — paid and unpaid alike.
 */
export async function startPicking(orderId: number): Promise<OrderView> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<OrderRow>(
      'SELECT id, user_id, status, currency, total, promo_code, picking_started_at, created_at FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) {
      throw notFound('Order not found');
    }
    if (order.status === 'delivered') {
      throw conflict('Delivered orders cannot be picked');
    }
    if (order.status === 'cancelled') {
      throw conflict('Cancelled orders cannot be picked');
    }
    if (order.picking_started_at !== null) {
      throw conflict('Picking has already started');
    }

    await client.query('UPDATE orders SET picking_started_at = now() WHERE id = $1', [orderId]);
    const [view] = await loadOrderViews(client, 'WHERE id = $1', [orderId]);
    if (!view) {
      throw notFound('Order not found');
    }
    return view;
  });
}
