import { Router } from 'express';
import { pool, query } from '../db';
import { HttpError, parseId } from '../utils/http';
import { asyncHandler } from '../utils/asyncHandler';
import { requireAuth } from '../middleware/auth';
import { processCardPayment, refundCardPayment } from '../services/paymentGateway';
import { createPayPalPayment, refundPayPalPayment } from '../services/paypalGateway';
import { sendOrderCancelledNotification } from '../services/notifications';
import { Currency, MIN_AMOUNT_CENTS } from '../currency';
import { calculateDiscount, PROMOCODE_SALE20 } from '../discounts';

export const ordersRouter = Router();

export type PaymentMethod = 'card' | 'paypal';

interface OrderItemRow {
  product_id: number | null;
  title: string;
  unit_price_cents: string | number;
  quantity: number;
}

interface OrderRow {
  id: number;
  user_id: number;
  status: string;
  total_cents: string | number;
  base_total_cents: string | number;
  discount_cents: string | number;
  promo_code: string | null;
  currency: string;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
  delivered_at: Date | null;
  assembly_started: boolean;
  assembly_started_at: Date | null;
  cancel_reason: string | null;
  payment_method: PaymentMethod | null;
  payment_id: string | null;
  refund_id: string | null;
  refunded_at: Date | null;
  items?: OrderItemRow[];
}

export function serializeOrder(row: OrderRow) {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    status: row.status,
    totalCents: Number(row.total_cents),
    baseTotalCents: Number(row.base_total_cents),
    discountCents: Number(row.discount_cents),
    promoCode: row.promo_code ?? null,
    currency: row.currency,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    cancelledAt: row.cancelled_at,
    deliveredAt: row.delivered_at,
    assemblyStarted: row.assembly_started,
    assemblyStartedAt: row.assembly_started_at,
    cancelReason: row.cancel_reason ?? null,
    paymentMethod: row.payment_method ?? null,
    paymentId: row.payment_id ?? null,
    refundId: row.refund_id ?? null,
    refundedAt: row.refunded_at,
    items: (row.items ?? []).map((item) => ({
      productId: item.product_id === null ? null : Number(item.product_id),
      title: item.title,
      unitPriceCents: Number(item.unit_price_cents),
      quantity: Number(item.quantity),
    })),
  };
}

const ORDER_ITEMS_SQL = `(
  SELECT COALESCE(
    json_agg(
      json_build_object(
        'product_id', oi.product_id,
        'title', oi.title,
        'unit_price_cents', oi.unit_price_cents,
        'quantity', oi.quantity
      ) ORDER BY oi.id
    ) FILTER (WHERE oi.id IS NOT NULL),
    '[]'
  )
  FROM order_items oi WHERE oi.order_id = o.id
)`;

async function fetchOrders(whereSql: string, params: unknown[]): Promise<OrderRow[]> {
  const result = await pool.query(
    `SELECT o.id, o.user_id, o.status, o.total_cents, o.base_total_cents,
            o.discount_cents, o.promo_code, o.currency, o.created_at,
            o.paid_at, o.cancelled_at, o.delivered_at, o.assembly_started,
            o.assembly_started_at, o.cancel_reason, o.payment_method,
            o.payment_id, o.refund_id, o.refunded_at, ${ORDER_ITEMS_SQL} AS items
     FROM orders o
     ${whereSql}
     ORDER BY o.created_at DESC, o.id DESC`,
    params,
  );
  return result.rows;
}

// POST /api/orders — create an order from the cart (stock is deducted)
ordersRouter.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    // Optional promo code entered by the buyer at checkout.
    const rawPromo = req.body?.promoCode;
    let promoCode: string | null = null;
    if (
      rawPromo !== undefined &&
      rawPromo !== null &&
      String(rawPromo).trim() !== ''
    ) {
      promoCode = String(rawPromo).trim().toUpperCase();
      if (promoCode !== PROMOCODE_SALE20) {
        throw new HttpError(400, `Unknown promo code: ${promoCode}`);
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const cartResult = await client.query(
        `SELECT ci.product_id, ci.quantity, p.title, p.price_cents, p.currency
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.user_id = $1
         ORDER BY ci.id`,
        [userId],
      );
      if (cartResult.rowCount === 0) {
        await client.query('ROLLBACK');
        throw new HttpError(400, 'Cart is empty');
      }

      // A single order must not mix products in different currencies.
      const currencies = new Set(
        cartResult.rows.map((row) => String(row.currency)),
      );
      if (currencies.size > 1) {
        await client.query('ROLLBACK');
        throw new HttpError(
          400,
          `Order cannot mix currencies: ${[...currencies].sort().join(', ')}`,
        );
      }
      const currency = String(cartResult.rows[0].currency) as Currency;

      // Lock product rows in a deterministic order to avoid deadlocks.
      const productIds = cartResult.rows
        .map((row) => Number(row.product_id))
        .sort((a, b) => a - b);
      const stockResult = await client.query(
        'SELECT id, stock FROM products WHERE id = ANY($1::bigint[]) FOR UPDATE',
        [productIds],
      );
      const stockMap = new Map<number, number>(
        stockResult.rows.map((row) => [Number(row.id), Number(row.stock)]),
      );

      for (const item of cartResult.rows) {
        const productId = Number(item.product_id);
        const requested = Number(item.quantity);
        const available = stockMap.get(productId) ?? 0;
        if (available < requested) {
          await client.query('ROLLBACK');
          throw new HttpError(
            409,
            `Not enough stock for "${item.title}": requested ${requested}, available ${available}`,
          );
        }
      }

      let baseTotalCents = 0;
      for (const item of cartResult.rows) {
        baseTotalCents += Number(item.price_cents) * Number(item.quantity);
      }

      // Discounts: bulk (10% above 5000 RUB) and promo (SALE20, 20%);
      // not stacked, capped at 50% of the total.
      const { discountCents, totalCents } = calculateDiscount(
        baseTotalCents,
        currency,
        promoCode,
      );

      const orderResult = await client.query(
        `INSERT INTO orders (user_id, total_cents, currency, base_total_cents, discount_cents, promo_code)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id, status, total_cents, base_total_cents, discount_cents, promo_code, currency, created_at, paid_at, cancelled_at, delivered_at, assembly_started, assembly_started_at, cancel_reason, payment_method`,
        [userId, totalCents, currency, baseTotalCents, discountCents, promoCode],
      );
      const order = orderResult.rows[0];

      for (const item of cartResult.rows) {
        await client.query(
          'UPDATE products SET stock = stock - $1 WHERE id = $2',
          [item.quantity, item.product_id],
        );
        await client.query(
          `INSERT INTO order_items (order_id, product_id, title, unit_price_cents, quantity)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            order.id,
            item.product_id,
            item.title,
            item.price_cents,
            item.quantity,
          ],
        );
      }

      await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
      await client.query('COMMIT');

      res.status(201).json({ order: serializeOrder({ ...order, items: [] }) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }),
);

// GET /api/orders — buyers see their own orders; managers and administrators
// see all orders; support is limited to the payments endpoint.
ordersRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const role = req.user!.role;
    if (role === 'support') {
      throw new HttpError(
        403,
        'Support access is limited to payments: use /api/support/payments',
      );
    }
    const whereSql = role === 'buyer' ? 'WHERE o.user_id = $1' : '';
    const params = role === 'buyer' ? [req.user!.id] : [];
    const orders = await fetchOrders(whereSql, params);
    res.json({ orders: orders.map(serializeOrder) });
  }),
);

// GET /api/orders/:id — buyers see their order, managers/administrators see any
ordersRouter.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const role = req.user!.role;
    if (role === 'support') {
      throw new HttpError(
        403,
        'Support access is limited to payments: use /api/support/payments',
      );
    }
    const orders = await fetchOrders('WHERE o.id = $1', [id]);
    const order = orders[0];
    if (!order) throw new HttpError(404, 'Order not found');
    if (role !== 'admin' && role !== 'manager' && Number(order.user_id) !== req.user!.id) {
      throw new HttpError(403, 'Access denied');
    }
    res.json({ order: serializeOrder(order) });
  }),
);

// POST /api/orders/:id/pay — pay for an order. The buyer chooses the method:
// either { card: { number, expiry, cvv } } or { paypal: { email } }.
ordersRouter.post(
  '/:id/pay',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const body = req.body ?? {};
    const hasCard = body.card !== undefined;
    const hasPaypal = body.paypal !== undefined;
    if (hasCard && hasPaypal) {
      throw new HttpError(400, 'Choose exactly one payment method: "card" or "paypal"');
    }
    if (!hasCard && !hasPaypal) {
      throw new HttpError(400, 'Specify payment method: "card" or "paypal"');
    }

    // Business rule: an order below the minimum amount
    // (100 RUB / 2 USD / 2 EUR, in cents) cannot be paid.
    const precheck = await pool.query(
      'SELECT total_cents, currency FROM orders WHERE id = $1 AND user_id = $2',
      [id, req.user!.id],
    );
    if (!precheck.rows[0]) throw new HttpError(404, 'Order not found');
    const preCurrency = String(precheck.rows[0].currency) as Currency;
    const preTotal = Number(precheck.rows[0].total_cents);
    const minAmount = MIN_AMOUNT_CENTS[preCurrency];
    if (preTotal < minAmount) {
      throw new HttpError(
        422,
        `Order total is below the minimum payable amount: ${preTotal} cents ${preCurrency} (minimum ${minAmount} cents ${preCurrency})`,
      );
    }

    const updated = await pool.query(
      `UPDATE orders
       SET status = 'paid', paid_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending_payment'
       RETURNING id, total_cents, currency`,
      [id, req.user!.id],
    );
    if (!updated.rowCount) {
      const existing = await pool.query(
        'SELECT id, user_id, status FROM orders WHERE id = $1',
        [id],
      );
      if (!existing.rows[0]) throw new HttpError(404, 'Order not found');
      if (Number(existing.rows[0].user_id) !== req.user!.id) {
        throw new HttpError(403, 'Access denied');
      }
      throw new HttpError(409, `Order cannot be paid: status is "${existing.rows[0].status}"`);
    }

    const amountCents = Number(updated.rows[0].total_cents);
    const currency = String(updated.rows[0].currency) as Currency;

    // The buyer chooses the gateway; each one has its own API shape.
    let method: PaymentMethod;
    let payment: { success: boolean; error?: string; transactionId?: string; paymentId?: string; status?: string };
    if (hasCard) {
      method = 'card';
      payment = await processCardPayment(id, amountCents, currency, body.card);
    } else {
      method = 'paypal';
      payment = await createPayPalPayment({
        orderId: id,
        amountCents,
        currency,
        payerEmail: String(body.paypal?.email ?? ''),
      });
    }

    if (!payment.success) {
      // Roll the status back so the order can be retried.
      await pool.query(
        `UPDATE orders SET status = 'pending_payment', paid_at = NULL WHERE id = $1`,
        [id],
      );
      throw new HttpError(402, payment.error ?? 'Payment failed');
    }

    const paymentId =
      method === 'card' ? payment.transactionId : payment.paymentId;
    await pool.query(
      'UPDATE orders SET payment_method = $1, payment_id = $2 WHERE id = $3',
      [method, paymentId ?? null, id],
    );

    const result = await pool.query(
      `SELECT o.id, o.user_id, o.status, o.total_cents, o.base_total_cents,
              o.discount_cents, o.promo_code, o.currency, o.created_at,
              o.paid_at, o.cancelled_at, o.delivered_at, o.assembly_started,
              o.assembly_started_at, o.cancel_reason, o.payment_method,
              o.payment_id, o.refund_id, o.refunded_at, ${ORDER_ITEMS_SQL} AS items
       FROM orders o WHERE o.id = $1`,
      [id],
    );
    const paymentPayload =
      method === 'card'
        ? { method, currency, transactionId: payment.transactionId }
        : { method, currency, paymentId: payment.paymentId, status: payment.status };
    res.json({
      order: serializeOrder(result.rows[0]),
      payment: paymentPayload,
    });
  }),
);

// POST /api/orders/:id/cancel — cancel an order.
// - delivered and already cancelled orders cannot be cancelled;
// - once assembly has started, the order cannot be cancelled anymore
//   (neither paid nor unpaid);
// - a cancellation reason is provided by the canceller and is passed to the
//   refund (if any) and to the buyer notification;
// - stock is always returned to the warehouse;
// - if the order was paid, a refund is created via the same provider
//   that was used for payment (card / PayPal gateway stub).
ordersRouter.post(
  '/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) {
      throw new HttpError(400, 'Field "reason" is required');
    }

    const client = await pool.connect();
    let wasPaid = false;
    let paymentMethod: PaymentMethod | null = null;
    let totalCents = 0;
    let currency: Currency = 'RUB';
    let buyerId = 0;
    try {
      await client.query('BEGIN');

      const locked = await client.query(
        'SELECT id, user_id, status, total_cents, currency, assembly_started, payment_method FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      const order = locked.rows[0];
      if (!order) {
        await client.query('ROLLBACK');
        throw new HttpError(404, 'Order not found');
      }
      // Cancelling someone else's order is allowed for administrators only;
      // buyers can cancel their own orders.
      const isOwner = Number(order.user_id) === req.user!.id;
      if (
        req.user!.role !== 'admin' &&
        !(isOwner && req.user!.role === 'buyer')
      ) {
        await client.query('ROLLBACK');
        throw new HttpError(
          403,
          'Only the buyer (for their own orders) or an administrator can cancel an order',
        );
      }
      if (order.status === 'delivered') {
        await client.query('ROLLBACK');
        throw new HttpError(409, 'Delivered orders cannot be cancelled');
      }
      if (order.status === 'cancelled') {
        await client.query('ROLLBACK');
        throw new HttpError(409, 'Order is already cancelled');
      }
      // Assembly stage: once started, the order can no longer be cancelled,
      // regardless of whether it has been paid.
      if (order.assembly_started) {
        await client.query('ROLLBACK');
        throw new HttpError(
          409,
          'Order cannot be cancelled: assembly has already started',
        );
      }

      wasPaid = order.status === 'paid';
      paymentMethod = order.payment_method ?? null;
      totalCents = Number(order.total_cents);
      currency = String(order.currency) as Currency;
      buyerId = Number(order.user_id);

      // Return stock to the warehouse.
      await client.query(
        `UPDATE products p
         SET stock = stock + oi.quantity
         FROM order_items oi
         WHERE oi.order_id = $1 AND oi.product_id = p.id`,
        [id],
      );
      await client.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2 WHERE id = $1`,
        [id, reason],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    // Refund and notification happen after the order state is committed.
    let refund: { method: PaymentMethod; currency: Currency; reason: string; refundId?: string; status?: string } | null = null;
    if (wasPaid) {
      if (paymentMethod === 'card') {
        const result = await refundCardPayment(id, totalCents, currency, reason);
        if (result.success) {
          refund = { method: 'card', currency, reason, refundId: result.refundId };
          await pool.query(
            'UPDATE orders SET refund_id = $1, refunded_at = now() WHERE id = $2',
            [result.refundId ?? null, id],
          );
        } else {
          console.error(
            `Order ${id}: card refund failed: ${result.error}. Manual refund required.`,
          );
        }
      } else if (paymentMethod === 'paypal') {
        const result = await refundPayPalPayment(id, totalCents, currency, reason);
        if (result.success) {
          refund = {
            method: 'paypal',
            currency,
            reason,
            refundId: result.refundId,
            status: result.status,
          };
          await pool.query(
            'UPDATE orders SET refund_id = $1, refunded_at = now() WHERE id = $2',
            [result.refundId ?? null, id],
          );
        } else {
          console.error(
            `Order ${id}: PayPal refund failed: ${result.error}. Manual refund required.`,
          );
        }
      } else {
        console.warn(
          `Order ${id} is paid but has no payment_method; refund skipped.`,
        );
      }
    }

    const buyer = await query('SELECT email, name FROM users WHERE id = $1', [
      buyerId,
    ]);
    if (buyer.rows[0]) {
      await sendOrderCancelledNotification(buyer.rows[0], {
        orderId: id,
        totalCents,
        currency,
        reason,
        refunded: refund !== null,
        paymentMethod,
      });
    }

    res.json({
      message: wasPaid
        ? 'Paid order cancelled, stock returned and refund initiated'
        : 'Order cancelled, stock returned',
      cancelReason: reason,
      refund,
    });
  }),
);