import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate, requireRole } from '../auth.js';
import type { AuthUser, Role } from '../auth.js';
import type { TokenService } from '../auth.js';
import { MIN_PAYABLE_MINOR, formatMoney } from '../currency.js';
import type { Currency } from '../currency.js';
import { withTransaction } from '../db.js';
import { calculatePricing, parsePromoCode } from '../pricing.js';
import { refundFromPayments, returnAmount } from '../refunds.js';
import { parseShippingAddress } from '../region.js';
import type { ShippingAddress } from '../region.js';
import type { DiscountType } from '../pricing.js';
import type { Queryable, Tx } from '../db.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import type { Notifier } from '../notifications.js';
import { parsePaymentRequest } from '../payment-methods.js';
import type { PaymentProviders } from '../payment-methods.js';
import {
  MAX_PRICE_KOPECKS,
  MAX_QTY_PER_LINE,
  asObject,
  parseId,
  requireInt,
  requireString,
} from '../validation.js';
import { parsePaging } from './products.js';

type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';
const STATUSES: readonly string[] = ['pending', 'paid', 'delivered', 'cancelled'];

interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  total_kopecks: number;
  subtotal_kopecks: number | null;
  discount_kopecks: number;
  discount_percent: number;
  discount_type: DiscountType | null;
  promo_code: string | null;
  shipping_address: ShippingAddress | null;
  shipping_region: string | null;
  currency: Currency;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
  picking_started_at: Date | null;
  cancel_reason: string | null;
  cancelled_by: number | null;
  delivered_at: Date | null;
}
interface RefundRow {
  id: number;
  order_id: number;
  payment_id: number;
  method: 'card' | 'paypal';
  amount_kopecks: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  reason: string | null;
  failure_reason: string | null;
  return_id: number | null;
  created_at: Date;
}
interface ReturnRow {
  id: number;
  order_id: number;
  amount_kopecks: number;
  currency: Currency;
  reason: string;
  status: 'completed' | 'incomplete' | 'failed';
  failure_reason: string | null;
  created_by: number | null;
  created_at: Date;
}
interface ReturnItemRow {
  return_id: number;
  product_id: number;
  quantity: number;
}
interface ItemRow {
  id: number;
  returned_quantity: number;
  order_id: number;
  product_id: number;
  product_name: string;
  price_kopecks: number;
  quantity: number;
}
interface PaymentRow {
  order_id: number;
  id: number;
  amount_kopecks: number;
  currency: Currency;
  method: 'card' | 'paypal';
  card_last4: string | null;
  payer_email: string | null;
  status: 'succeeded' | 'declined';
  failure_reason: string | null;
  created_at: Date;
}

function sumOf(rows: { order_id: number; status: string; amount_kopecks: number }[], orderId: number, status: string) {
  return rows.filter((r) => r.order_id === orderId && r.status === status).reduce((t, r) => t + r.amount_kopecks, 0);
}

/** Roles that see the orders of their region (and their own orders). */
const REGIONAL_ORDER_READERS: readonly Role[] = ['admin', 'manager'];

/** An order is visible to its owner and, for managers and admins, to staff of the delivery region. */
function canViewOrder(u: AuthUser, o: { user_id: number; shipping_region: string | null }): boolean {
  if (o.user_id === u.id) return true;
  return REGIONAL_ORDER_READERS.includes(u.role) && u.region !== null && o.shipping_region === u.region;
}

/** Partial refunds: manager or admin of the delivery region (not merely the owner of the order). */
function canRefundOrder(u: AuthUser, o: { shipping_region: string | null }): boolean {
  return (u.role === 'manager' || u.role === 'admin') && u.region !== null && o.shipping_region === u.region;
}

/** Cancelling (and the admin-only order operations) need the owner or an admin of the delivery region. */
function canAdministerOrder(u: AuthUser, o: { user_id: number; shipping_region: string | null }): boolean {
  if (o.user_id === u.id) return true;
  return u.role === 'admin' && u.region !== null && o.shipping_region === u.region;
}

/**
 * Managers see all orders but not their payment/refund details (that is the job of support and
 * admin); everybody else sees the details of the orders they are allowed to read.
 */
async function hydrate(q: Queryable, orders: OrderRow[], viewer: AuthUser) {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const [items, payments, refunds, returns, returnItems] = await Promise.all([
    q.query<ItemRow>('SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<PaymentRow>('SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<RefundRow>('SELECT * FROM refunds WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<ReturnRow>('SELECT * FROM order_returns WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<ReturnItemRow>(
      `SELECT ri.* FROM order_return_items ri JOIN order_returns r ON r.id = ri.return_id
        WHERE r.order_id = ANY($1) ORDER BY ri.return_id, ri.product_id`,
      [ids],
    ),
  ]);
  const full = orders.map((o) => ({
    id: o.id,
    userId: o.user_id,
    status: o.status,
    // subtotal - discount = total; the total is what is paid and refunded
    subtotalKopecks: o.subtotal_kopecks ?? o.total_kopecks,
    discountKopecks: o.discount_kopecks,
    discountPercent: o.discount_percent,
    discountType: o.discount_type,
    promoCode: o.promo_code,
    shippingAddress: o.shipping_address,
    shippingRegion: o.shipping_region,
    totalKopecks: o.total_kopecks,
    // sum of successful payments / what is still to be paid / money returned to the customer
    paidKopecks: sumOf(payments.rows, o.id, 'succeeded'),
    remainingKopecks:
      o.status === 'cancelled' ? 0 : Math.max(0, o.total_kopecks - sumOf(payments.rows, o.id, 'succeeded')),
    refundedKopecks: sumOf(refunds.rows, o.id, 'succeeded'),
    currency: o.currency,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    cancelledAt: o.cancelled_at,
    deliveredAt: o.delivered_at,
    pickingStartedAt: o.picking_started_at,
    cancelReason: o.cancel_reason,
    cancelledBy: o.cancelled_by,
    items: items.rows
      .filter((i) => i.order_id === o.id)
      .map((i) => ({
        productId: i.product_id,
        name: i.product_name,
        priceKopecks: i.price_kopecks,
        quantity: i.quantity,
        returnedQuantity: i.returned_quantity,
      })),
    // partial refunds (returns of some items); visible to everyone who can see the order
    returns: returns.rows
      .filter((x) => x.order_id === o.id)
      .map((x) => {
        const refunded = refunds.rows
          .filter((f) => f.return_id === x.id && f.status === 'succeeded')
          .reduce((t, f) => t + f.amount_kopecks, 0);
        return {
          id: x.id,
          status: x.status,
          amountKopecks: x.amount_kopecks,
          currency: x.currency,
          refundedKopecks: refunded,
          outstandingKopecks: x.status === 'incomplete' ? x.amount_kopecks - refunded : 0,
          reason: x.reason,
          failureReason: x.failure_reason,
          createdBy: x.created_by,
          createdAt: x.created_at,
          items: returnItems.rows
            .filter((ri) => ri.return_id === x.id)
            .map((ri) => ({ productId: ri.product_id, quantity: ri.quantity })),
        };
      }),
    refunds: refunds.rows
      .filter((f) => f.order_id === o.id)
      .map((f) => ({
        id: f.id,
        paymentId: f.payment_id,
        method: f.method,
        amountKopecks: f.amount_kopecks,
        currency: f.currency,
        returnId: f.return_id,
        status: f.status,
        reason: f.reason,
        failureReason: f.failure_reason,
        createdAt: f.created_at,
      })),
    payments: payments.rows
      .filter((p) => p.order_id === o.id)
      .map((p) => ({
        id: p.id,
        amountKopecks: p.amount_kopecks,
        currency: p.currency,
        method: p.method,
        cardLast4: p.card_last4,
        payerEmail: p.payer_email,
        status: p.status,
        failureReason: p.failure_reason,
        createdAt: p.created_at,
      })),
  }));
  return full.map(({ payments: p, refunds: f, ...rest }, i) =>
    viewer.role === 'manager' && orders[i]!.user_id !== viewer.id ? rest : { ...rest, payments: p, refunds: f },
  );
}

/**
 * True once a refund made by the CANCELLATION of the order has gone through (the cancellation has
 * begun). Refunds of single items (partial refunds, they have a return_id) do not count.
 */
async function hasSucceededRefund(q: Queryable, orderId: number): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'succeeded' AND return_id IS NULL LIMIT 1`,
    [orderId],
  );
  return rows.length > 0;
}

/** A partial refund that was only partly paid back and still has to be finished. */
async function hasIncompleteReturn(q: Queryable, orderId: number): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM order_returns WHERE order_id = $1 AND status = 'incomplete' LIMIT 1`,
    [orderId],
  );
  return rows.length > 0;
}

/** { productId, quantity } entries of a partial refund request: non-empty, each product at most once. */
function parseReturnItems(raw: unknown): { productId: number; quantity: number }[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    throw badRequest('Field "items" must be a non-empty array (at most 100 entries)');
  }
  const seen = new Set<number>();
  return raw.map((entry) => {
    const o = asObject(entry);
    const productId = requireInt(o, 'productId', 1, 2_147_483_647);
    const quantity = requireInt(o, 'quantity', 1, MAX_QTY_PER_LINE);
    if (seen.has(productId)) throw badRequest(`Product ${productId} is listed twice`);
    seen.add(productId);
    return { productId, quantity };
  });
}

/**
 * Returns the stock of a cancelled order's lines to the warehouse (product locks in id order);
 * items that were already returned by partial refunds went back then.
 */
async function restock(tx: Tx, orderId: number): Promise<void> {
  const { rows } = await tx.query<{ product_id: number; qty: number }>(
    `SELECT product_id, SUM(quantity - returned_quantity)::int AS qty FROM order_items
      WHERE order_id = $1 GROUP BY product_id ORDER BY product_id`,
    [orderId],
  );
  for (const row of rows) {
    if (row.qty === 0) continue;
    await tx.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [row.qty, row.product_id]);
  }
}

export function ordersRouter(
  pool: Pool,
  tokens: TokenService,
  providers: PaymentProviders,
  notifier: Notifier,
): Router {
  const r = Router();
  r.use(authenticate(tokens, pool));

  // Checkout: turn the cart into an order and reserve (deduct) stock atomically.
  // Optional body: { promoCode }.
  r.post('/', async (req, res) => {
    const userId = req.user!.id;
    const checkoutBody = asObject(req.body);
    const promoCode = parsePromoCode(checkoutBody.promoCode);
    // The delivery address is required; its region decides which staff may see the order.
    const shipping = parseShippingAddress(checkoutBody.shippingAddress);
    const orderId = await withTransaction(pool, async (tx) => {
      // Locking the cart lines first serializes concurrent checkouts of the same cart.
      const { rows: cart } = await tx.query<{ product_id: number; quantity: number }>(
        'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id FOR UPDATE',
        [userId],
      );
      if (cart.length === 0) throw conflict('cart_empty', 'Cart is empty');

      const { rows: products } = await tx.query<{
        id: number;
        name: string;
        price_kopecks: number;
        currency: Currency;
        stock: number;
        active: boolean;
      }>('SELECT id, name, price_kopecks, currency, stock, active FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
        cart.map((c) => c.product_id),
      ]);
      const byId = new Map(products.map((p) => [p.id, p]));

      // One order = one currency. Prices may have been re-denominated since items were added.
      const currencies = [...new Set(products.map((p) => p.currency))];
      if (currencies.length > 1) {
        throw conflict('currency_mismatch', 'An order cannot mix products in different currencies', {
          currencies,
        });
      }
      const currency: Currency = currencies[0] ?? 'RUB';

      const problems: { productId: number; requested: number; available: number }[] = [];
      let subtotal = 0;
      for (const line of cart) {
        const p = byId.get(line.product_id);
        const available = p && p.active ? p.stock : 0;
        if (!p || line.quantity > available) {
          problems.push({ productId: line.product_id, requested: line.quantity, available });
          continue;
        }
        subtotal += p.price_kopecks * line.quantity;
      }
      if (problems.length > 0) {
        throw conflict('insufficient_stock', 'Not enough stock for some items', { items: problems });
      }
      if (!Number.isSafeInteger(subtotal) || subtotal > MAX_PRICE_KOPECKS * 10) {
        throw badRequest('Order total is too large');
      }
      const pricing = calculatePricing(subtotal, currency, promoCode);

      const { rows: created } = await tx.query<{ id: number }>(
        `INSERT INTO orders (user_id, status, total_kopecks, currency, subtotal_kopecks,
                              discount_kopecks, discount_percent, discount_type, promo_code,
                              shipping_address, shipping_region)
         VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          userId,
          pricing.totalKopecks,
          currency,
          pricing.subtotalKopecks,
          pricing.discountKopecks,
          pricing.discountPercent,
          pricing.discountType,
          pricing.promoCode,
          JSON.stringify(shipping.address),
          shipping.region,
        ],
      );
      const id = created[0]!.id;
      for (const line of cart) {
        const p = byId.get(line.product_id)!;
        await tx.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [line.quantity, p.id]);
        await tx.query(
          `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, p.id, p.name, p.price_kopecks, line.quantity],
        );
      }
      await tx.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
      return id;
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [orderId]);
    res.status(201).json({ order: (await hydrate(pool, rows, req.user!))[0] });
  });

  // Customers (and support) see their own orders; managers and admins also see the orders of their region.
  r.get('/', async (req, res) => {
    const { limit, offset } = parsePaging(req.query);
    const where: string[] = [];
    const vals: unknown[] = [];
    if (REGIONAL_ORDER_READERS.includes(req.user!.role)) {
      // own orders + orders delivered to the staff member's region (no region: own orders only)
      vals.push(req.user!.id, req.user!.region);
      where.push(`(user_id = $${vals.length - 1} OR shipping_region = $${vals.length})`);
      if (req.query.userId !== undefined) {
        vals.push(parseId(req.query.userId, 'userId'));
        where.push(`user_id = $${vals.length}`);
      }
    } else {
      vals.push(req.user!.id);
      where.push(`user_id = $${vals.length}`);
    }
    if (req.query.status !== undefined) {
      if (typeof req.query.status !== 'string' || !STATUSES.includes(req.query.status)) {
        throw badRequest('Invalid status filter');
      }
      vals.push(req.query.status);
      where.push(`status = $${vals.length}`);
    }
    vals.push(limit, offset);
    const { rows } = await pool.query<OrderRow>(
      `SELECT * FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY id DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
      vals,
    );
    res.json({ orders: await hydrate(pool, rows, req.user!) });
  });

  r.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = rows[0];
    // Other people's orders look like they do not exist.
    if (!order || !canViewOrder(req.user!, order)) {
      throw notFound('Order not found');
    }
    res.json({ order: (await hydrate(pool, rows, req.user!))[0] });
  });

  // Pay (part of) an order with a card or PayPal; only the owner pays. Several payments, also with
  // different methods, may be made until their sum reaches the order total; the order becomes
  // "paid" at that moment. Without "amountKopecks" the whole remaining amount is paid. Overpayment
  // is rejected. The order row is locked, so concurrent payments cannot overpay.
  r.post('/:id/pay', async (req, res) => {
    const id = parseId(req.params.id);
    const body = asObject(req.body);
    const attempt = parsePaymentRequest(body, providers);
    const requested =
      body.amountKopecks === undefined ? null : requireInt(body, 'amountKopecks', 1, MAX_PRICE_KOPECKS * 10);
    const outcome = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || order.user_id !== req.user!.id) throw notFound('Order not found');
      if (order.status !== 'pending') {
        throw conflict('order_not_payable', `Order is already ${order.status}`);
      }
      // Business rule: tiny orders (under 100 RUB / 2 USD / 2 EUR) cannot be paid, only cancelled.
      const minimum = MIN_PAYABLE_MINOR[order.currency];
      if (order.total_kopecks < minimum) {
        throw conflict(
          'amount_below_minimum',
          `Orders below ${formatMoney(minimum, order.currency)} cannot be paid`,
          { totalKopecks: order.total_kopecks, minimumKopecks: minimum, currency: order.currency },
        );
      }
      if (await hasSucceededRefund(tx, id)) {
        throw conflict('cancellation_in_progress', 'Refunds for this order have started, it can only be cancelled');
      }
      const { rows: sums } = await tx.query<{ paid: number }>(
        `SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS paid FROM payments
          WHERE order_id = $1 AND status = 'succeeded'`,
        [id],
      );
      const paidBefore = sums[0]!.paid;
      const remaining = order.total_kopecks - paidBefore;
      const amount = requested ?? remaining;
      if (amount > remaining) {
        throw conflict('overpayment', 'The payment exceeds the remaining amount of the order', {
          remainingKopecks: remaining,
          requestedKopecks: amount,
          currency: order.currency,
        });
      }

      let result;
      try {
        result = await attempt.charge({ id: order.id, amountKopecks: amount, currency: order.currency });
      } catch (err) {
        console.error('payment provider failure', err);
        throw new HttpError(502, 'gateway_error', 'Payment provider is unavailable');
      }
      await tx.query(
        `INSERT INTO payments (order_id, amount_kopecks, currency, method, card_last4, payer_email, status, gateway_ref, failure_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          amount,
          order.currency,
          attempt.method,
          attempt.cardLast4,
          attempt.payerEmail,
          result.approved ? 'succeeded' : 'declined',
          result.approved ? result.reference : null,
          result.approved ? null : result.reason,
        ],
      );
      if (result.approved) {
        if (paidBefore + amount >= order.total_kopecks) {
          await tx.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [id]);
        }
        return { paid: true as const };
      }
      return { paid: false as const, reason: result.reason };
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = (await hydrate(pool, rows, req.user!))[0];
    if (!outcome.paid) {
      res.status(402).json({
        error: { code: 'payment_declined', message: 'Payment was declined', reason: outcome.reason },
        order,
      });
      return;
    }
    res.json({ order });
  });

  // Admin marks a paid order as delivered. Delivered orders can no longer be cancelled.
  r.post('/:id/deliver', requireRole('admin'), async (req, res) => {
    const id = parseId(req.params.id);
    await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || !canAdministerOrder(req.user!, order)) throw notFound('Order not found');
      if (order.status !== 'paid') {
        throw conflict('order_not_deliverable', `Only paid orders can be delivered (order is ${order.status})`);
      }
      if (await hasSucceededRefund(tx, id)) {
        throw conflict('cancellation_in_progress', 'Refunds for this order have started, it can only be cancelled');
      }
      await tx.query(`UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`, [id]);
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    res.json({ order: (await hydrate(pool, rows, req.user!))[0] });
  });

  // Admin marks that assembly (picking) of the order has started. From then on the order can no
  // longer be cancelled. Works for paid and still unpaid orders, once.
  r.post('/:id/start-picking', requireRole('admin'), async (req, res) => {
    const id = parseId(req.params.id);
    await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || !canAdministerOrder(req.user!, order)) throw notFound('Order not found');
      if (order.status !== 'pending' && order.status !== 'paid') {
        throw conflict('order_not_pickable', `Cannot start picking: order is ${order.status}`);
      }
      if (order.picking_started_at) {
        throw conflict('picking_already_started', 'Picking of this order has already started');
      }
      if (await hasSucceededRefund(tx, id)) {
        throw conflict('cancellation_in_progress', 'Refunds for this order have started, it can only be cancelled');
      }
      await tx.query('UPDATE orders SET picking_started_at = now() WHERE id = $1', [id]);
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    res.json({ order: (await hydrate(pool, rows, req.user!))[0] });
  });

  const notifyPartialRefund = async (
    userId: number,
    orderId: number,
    amount: number,
    currency: Currency,
    units: number,
    reason: string,
  ) => {
    // best-effort, like every notification
    try {
      const { rows: users } = await pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
      if (users[0]) {
        await notifier.send({
          userId,
          email: users[0].email,
          subject: `Refund for order #${orderId}`,
          body: `We refunded ${formatMoney(amount, currency)} for ${units} returned item${units === 1 ? '' : 's'} of your order #${orderId}. Reason: ${reason}`,
        });
      }
    } catch (err) {
      console.error('notification failed', err);
    }
  };

  // Partial refund (manager or admin of the order's region): money back for some of the items,
  // without cancelling the order. The amount is computed from the returned items at the order's
  // discount, spread over the order's payments; the items go back to the warehouse.
  // Body: { items: [{ productId, quantity }], reason }.
  r.post('/:id/refunds', requireRole('manager', 'admin'), async (req, res) => {
    const id = parseId(req.params.id);
    const body = asObject(req.body);
    const reason = requireString(body, 'reason', { max: 500 });
    const wanted = parseReturnItems(body.items);

    const outcome = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || !canRefundOrder(req.user!, order)) throw notFound('Order not found');
      if (order.status !== 'paid' && order.status !== 'delivered') {
        throw conflict('order_not_refundable', `Only paid or delivered orders can be refunded (order is ${order.status})`);
      }
      if (await hasSucceededRefund(tx, id)) {
        throw conflict('cancellation_in_progress', 'Refunds for this order have started, it can only be cancelled');
      }
      if (await hasIncompleteReturn(tx, id)) {
        throw conflict('refund_incomplete', 'An earlier partial refund of this order is incomplete, finish it first');
      }

      const { rows: items } = await tx.query<ItemRow>(
        'SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id FOR UPDATE',
        [id],
      );
      const byProduct = new Map(items.map((i) => [i.product_id, i]));
      const lines: { item: ItemRow; quantity: number }[] = [];
      let gross = 0;
      for (const w of wanted) {
        const item = byProduct.get(w.productId);
        if (!item) throw badRequest(`Product ${w.productId} is not in this order`);
        const available = item.quantity - item.returned_quantity;
        if (w.quantity > available) {
          throw conflict('refund_exceeds_item', 'More units than were bought and not yet returned', {
            productId: w.productId,
            requested: w.quantity,
            available,
          });
        }
        gross += item.price_kopecks * w.quantity;
        lines.push({ item, quantity: w.quantity });
      }
      lines.sort((a, b) => a.item.product_id - b.item.product_id);

      const previousGross = items.reduce((t, i) => t + i.price_kopecks * i.returned_quantity, 0);
      const amount = returnAmount(previousGross, gross, order.discount_percent);

      const { rows: money } = await tx.query<{ paid: number; refunded: number }>(
        `SELECT (SELECT COALESCE(SUM(amount_kopecks), 0) FROM payments
                   WHERE order_id = $1 AND status = 'succeeded')::bigint AS paid,
                (SELECT COALESCE(SUM(amount_kopecks), 0) FROM refunds
                   WHERE order_id = $1 AND status = 'succeeded')::bigint AS refunded`,
        [id],
      );
      const refundable = money[0]!.paid - money[0]!.refunded;
      if (amount > refundable) {
        throw conflict('refund_exceeds_paid', 'The refund would exceed the amount paid for the order', {
          amountKopecks: amount,
          refundableKopecks: refundable,
        });
      }

      const { rows: created } = await tx.query<{ id: number }>(
        `INSERT INTO order_returns (order_id, amount_kopecks, currency, reason, status, created_by)
         VALUES ($1, $2, $3, $4, 'completed', $5) RETURNING id`,
        [id, amount, order.currency, reason, req.user!.id],
      );
      const returnId = created[0]!.id;
      for (const l of lines) {
        await tx.query(
          `INSERT INTO order_return_items (return_id, product_id, quantity, gross_kopecks)
           VALUES ($1, $2, $3, $4)`,
          [returnId, l.item.product_id, l.quantity, l.item.price_kopecks * l.quantity],
        );
      }

      const alloc =
        amount > 0
          ? await refundFromPayments(tx, providers, id, amount, reason, returnId)
          : { refunded: 0, failure: null, paymentsUsed: 0 };
      if (alloc.failure && alloc.refunded === 0) {
        // Nothing was paid back: the items are not returned, only the failed attempt is kept.
        await tx.query(`UPDATE order_returns SET status = 'failed', failure_reason = $2 WHERE id = $1`, [
          returnId,
          alloc.failure.reason,
        ]);
        return { kind: 'failed' as const, returnId, failure: alloc.failure };
      }

      // The goods are back (also when the money is only partly refunded): update the items and the stock.
      for (const l of lines) {
        await tx.query('UPDATE order_items SET returned_quantity = returned_quantity + $1 WHERE id = $2', [
          l.quantity,
          l.item.id,
        ]);
        await tx.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [l.quantity, l.item.product_id]);
      }
      if (alloc.failure) {
        await tx.query(`UPDATE order_returns SET status = 'incomplete', failure_reason = $2 WHERE id = $1`, [
          returnId,
          alloc.failure.reason,
        ]);
        return {
          kind: 'incomplete' as const,
          returnId,
          failure: alloc.failure,
          refunded: alloc.refunded,
          outstanding: amount - alloc.refunded,
        };
      }
      return {
        kind: 'completed' as const,
        returnId,
        userId: order.user_id,
        amount,
        currency: order.currency,
        units: lines.reduce((t, l) => t + l.quantity, 0),
      };
    });

    if (outcome.kind === 'failed') {
      throw new HttpError(502, 'refund_failed', 'The payment provider did not refund, nothing was returned', {
        returnId: outcome.returnId,
        reason: outcome.failure.reason,
      });
    }
    if (outcome.kind === 'incomplete') {
      throw new HttpError(
        502,
        'refund_incomplete',
        'Only a part of the refund went through; finish it with POST /orders/:id/refunds/:returnId/complete',
        {
          returnId: outcome.returnId,
          refundedKopecks: outcome.refunded,
          outstandingKopecks: outcome.outstanding,
          reason: outcome.failure.reason,
        },
      );
    }

    await notifyPartialRefund(outcome.userId, id, outcome.amount, outcome.currency, outcome.units, reason);
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = (await hydrate(pool, rows, req.user!))[0]!;
    res.status(201).json({ return: order.returns.find((x) => x.id === outcome.returnId), order });
  });

  // Finishes a partial refund that went through only partly (a provider failed midway): refunds the
  // outstanding amount over the payments that still have money to return.
  r.post('/:id/refunds/:returnId/complete', requireRole('manager', 'admin'), async (req, res) => {
    const id = parseId(req.params.id);
    const returnId = parseId(req.params.returnId, 'returnId');
    const outcome = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || !canRefundOrder(req.user!, order)) throw notFound('Order not found');
      const { rows: rets } = await tx.query<{
        id: number;
        amount_kopecks: number;
        status: string;
        reason: string;
        units: number;
      }>(
        `SELECT r.id, r.amount_kopecks, r.status, r.reason,
                (SELECT COALESCE(SUM(quantity), 0)::int FROM order_return_items WHERE return_id = r.id) AS units
           FROM order_returns r WHERE r.id = $1 AND r.order_id = $2 FOR UPDATE`,
        [returnId, id],
      );
      const ret = rets[0];
      if (!ret) throw notFound('Refund not found');
      if (ret.status !== 'incomplete') {
        throw conflict('refund_not_incomplete', `Only incomplete refunds can be finished (this one is ${ret.status})`);
      }
      const { rows: done } = await tx.query<{ refunded: number }>(
        `SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS refunded FROM refunds
          WHERE return_id = $1 AND status = 'succeeded'`,
        [returnId],
      );
      const outstanding = ret.amount_kopecks - done[0]!.refunded;
      const alloc = await refundFromPayments(tx, providers, id, outstanding, ret.reason, returnId);
      if (alloc.failure) {
        return { ok: false as const, failure: alloc.failure, outstanding: outstanding - alloc.refunded };
      }
      await tx.query(`UPDATE order_returns SET status = 'completed', failure_reason = NULL WHERE id = $1`, [returnId]);
      return {
        ok: true as const,
        userId: order.user_id,
        amount: ret.amount_kopecks,
        currency: order.currency,
        units: ret.units,
        reason: ret.reason,
      };
    });
    if (!outcome.ok) {
      throw new HttpError(502, 'refund_incomplete', 'The refund is still incomplete', {
        returnId,
        outstandingKopecks: outcome.outstanding,
        reason: outcome.failure.reason,
      });
    }
    await notifyPartialRefund(outcome.userId, id, outcome.amount, outcome.currency, outcome.units, outcome.reason);
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = (await hydrate(pool, rows, req.user!))[0]!;
    res.json({ return: order.returns.find((x) => x.id === returnId), order });
  });

  // Cancel a pending or paid order (owner or admin) while picking has not started. Everything that
  // is still refundable of the successful payments (an order may have several, also partial ones,
  // and earlier partial refunds) is refunded through the provider that took each; the items that
  // were not returned earlier go back to the warehouse; the customer is notified.
  // The canceller must state a reason; it is stored, passed to the refunds and sent to the customer.
  // If a refund fails midway, refunds that already went through stay recorded and are not repeated
  // when the cancellation is retried; the order stays uncancelled (and cannot be paid further).
  r.post('/:id/cancel', async (req, res) => {
    const id = parseId(req.params.id);
    const reason = requireString(asObject(req.body), 'reason', { max: 500 });
    const outcome = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || !canAdministerOrder(req.user!, order)) {
        throw notFound('Order not found');
      }
      if (order.status !== 'pending' && order.status !== 'paid') {
        throw conflict('order_not_cancellable', `Order is already ${order.status}`);
      }
      if (order.picking_started_at) {
        throw conflict('order_picking_started', 'Picking has started, the order can no longer be cancelled');
      }
      if (await hasIncompleteReturn(tx, id)) {
        throw conflict('refund_incomplete', 'A partial refund of this order is incomplete, finish it first');
      }

      const { rows: money } = await tx.query<{ paid: number; refunded: number }>(
        `SELECT (SELECT COALESCE(SUM(amount_kopecks), 0) FROM payments
                   WHERE order_id = $1 AND status = 'succeeded')::bigint AS paid,
                (SELECT COALESCE(SUM(amount_kopecks), 0) FROM refunds
                   WHERE order_id = $1 AND status = 'succeeded')::bigint AS refunded`,
        [id],
      );
      // Cancelling an order with payments issues refunds; support may look at payments but never refund.
      if (req.user!.role === 'support' && money[0]!.paid > 0) {
        throw forbidden('Support cannot issue refunds');
      }

      const alloc = await refundFromPayments(tx, providers, id, null, reason, null);
      if (alloc.failure) {
        // Commit what was already refunded (and the failed attempt), do not cancel.
        return { ok: false as const, failure: alloc.failure };
      }
      const refundedTotal = money[0]!.refunded + alloc.refunded;

      await restock(tx, id);
      await tx.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3 WHERE id = $1`,
        [id, reason, req.user!.id],
      );
      return {
        ok: true as const,
        userId: order.user_id,
        refunded: refundedTotal > 0 ? { amount: refundedTotal, currency: order.currency } : null,
        payments: alloc.paymentsUsed,
      };
    });

    if (!outcome.ok) {
      throw new HttpError(
        502,
        'refund_failed',
        outcome.failure.unavailable
          ? 'Payment provider is unavailable, order was not cancelled'
          : 'The payment provider declined the refund, order was not cancelled',
        { reason: outcome.failure.reason },
      );
    }

    // Notification is best-effort: a failing mailer must not undo a completed cancellation.
    try {
      const { rows: users } = await pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
        outcome.userId,
      ]);
      if (users[0]) {
        await notifier.send({
          userId: outcome.userId,
          email: users[0].email,
          subject: `Order #${id} cancelled`,
          body:
            outcome.refunded === null
              ? `Your order #${id} was cancelled. Reason: ${reason}`
              : `Your order #${id} was cancelled. We refunded ${formatMoney(outcome.refunded.amount, outcome.refunded.currency)} to your original payment method${outcome.payments > 1 ? 's' : ''}. Reason: ${reason}`,
        });
      }
    } catch (err) {
      console.error('notification failed', err);
    }

    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    res.json({ order: (await hydrate(pool, rows, req.user!))[0] });
  });

  return r;
}
