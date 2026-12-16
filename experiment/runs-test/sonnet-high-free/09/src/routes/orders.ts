import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate, requireRole } from '../auth.js';
import type { AuthUser, Role } from '../auth.js';
import type { TokenService } from '../auth.js';
import { MIN_PAYABLE_MINOR, formatMoney } from '../currency.js';
import type { Currency } from '../currency.js';
import { withTransaction } from '../db.js';
import { calculatePricing, parsePromoCode } from '../pricing.js';
import { parseShippingAddress } from '../region.js';
import type { ShippingAddress } from '../region.js';
import type { DiscountType } from '../pricing.js';
import type { Queryable, Tx } from '../db.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import type { Notifier } from '../notifications.js';
import { parsePaymentRequest, refundPayment } from '../payment-methods.js';
import type { PaymentProviders } from '../payment-methods.js';
import { MAX_PRICE_KOPECKS, asObject, parseId, requireInt, requireString } from '../validation.js';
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
  created_at: Date;
}
interface ItemRow {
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
  const [items, payments, refunds] = await Promise.all([
    q.query<ItemRow>('SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<PaymentRow>('SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<RefundRow>('SELECT * FROM refunds WHERE order_id = ANY($1) ORDER BY id', [ids]),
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
      })),
    refunds: refunds.rows
      .filter((f) => f.order_id === o.id)
      .map((f) => ({
        id: f.id,
        paymentId: f.payment_id,
        method: f.method,
        amountKopecks: f.amount_kopecks,
        currency: f.currency,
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

/** True once any refund of the order has gone through, i.e. its cancellation has begun. */
async function hasSucceededRefund(q: Queryable, orderId: number): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'succeeded' LIMIT 1`,
    [orderId],
  );
  return rows.length > 0;
}

/** Returns the stock of a cancelled order's lines to the warehouse (product locks in id order). */
async function restock(tx: Tx, orderId: number): Promise<void> {
  const { rows } = await tx.query<{ product_id: number; qty: number }>(
    `SELECT product_id, SUM(quantity)::int AS qty FROM order_items
      WHERE order_id = $1 GROUP BY product_id ORDER BY product_id`,
    [orderId],
  );
  for (const row of rows) {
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

  // Cancel a pending or paid order (owner or admin) while picking has not started. Every successful
  // payment (an order may have several, also partial ones) is refunded through the provider that took
  // it; stock goes back to the warehouse; the customer is notified.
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

      // Successful payments that have not been refunded yet.
      const { rows: toRefund } = await tx.query<{
        id: number;
        method: 'card' | 'paypal';
        gateway_ref: string;
        amount_kopecks: number;
        currency: Currency;
      }>(
        `SELECT p.id, p.method, p.gateway_ref, p.amount_kopecks, p.currency FROM payments p
          WHERE p.order_id = $1 AND p.status = 'succeeded'
            AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.payment_id = p.id AND f.status = 'succeeded')
          ORDER BY p.id`,
        [id],
      );
      const { rows: refundedBefore } = await tx.query<{ amount: number }>(
        `SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS amount FROM refunds
          WHERE order_id = $1 AND status = 'succeeded'`,
        [id],
      );
      // Cancelling an order with payments issues refunds; support may look at payments but never refund.
      if (
        req.user!.role === 'support' &&
        (toRefund.length > 0 || refundedBefore[0]!.amount > 0)
      ) {
        throw forbidden('Support cannot issue refunds');
      }

      let refundedTotal = refundedBefore[0]!.amount;
      for (const payment of toRefund) {
        let result;
        try {
          result = await refundPayment(
            providers,
            {
              method: payment.method,
              gatewayRef: payment.gateway_ref,
              amountKopecks: payment.amount_kopecks,
              currency: payment.currency,
            },
            id,
            reason,
          );
        } catch (err) {
          console.error('refund provider failure', err);
          // Commit what was already refunded, do not cancel.
          return { ok: false as const, unavailable: true, reason: 'provider_unavailable' };
        }
        await tx.query(
          `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, reason, gateway_ref, failure_reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            id,
            payment.id,
            payment.method,
            payment.amount_kopecks,
            payment.currency,
            result.approved ? 'succeeded' : 'failed',
            reason,
            result.approved ? result.reference : null,
            result.approved ? null : result.reason,
          ],
        );
        // A declined refund must not cancel the order: keep the attempts, change nothing else.
        if (!result.approved) return { ok: false as const, unavailable: false, reason: result.reason };
        refundedTotal += payment.amount_kopecks;
      }

      await restock(tx, id);
      await tx.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3 WHERE id = $1`,
        [id, reason, req.user!.id],
      );
      return {
        ok: true as const,
        userId: order.user_id,
        refunded: refundedTotal > 0 ? { amount: refundedTotal, currency: order.currency } : null,
        payments: toRefund.length,
      };
    });

    if (!outcome.ok) {
      throw new HttpError(
        502,
        'refund_failed',
        outcome.unavailable
          ? 'Payment provider is unavailable, order was not cancelled'
          : 'The payment provider declined the refund, order was not cancelled',
        { reason: outcome.reason },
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
