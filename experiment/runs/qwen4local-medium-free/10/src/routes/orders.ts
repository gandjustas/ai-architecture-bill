import { Router } from 'express';
import { pool, query } from '../db';
import { HttpError, parseId, parseIntField } from '../utils/http';
import { asyncHandler } from '../utils/asyncHandler';
import { requireAuth, requireRole } from '../middleware/auth';
import { processCardPayment, refundCardPayment } from '../services/paymentGateway';
import { createPayPalPayment, refundPayPalPayment } from '../services/paypalGateway';
import { sendOrderCancelledNotification } from '../services/notifications';
import { Currency, MIN_AMOUNT_CENTS } from '../currency';
import { calculateDiscount, PROMOCODE_SALE20 } from '../discounts';
import { normalizeRegion } from '../utils/region';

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
  delivery_region: string | null;
  delivery_address: string | null;
  items?: OrderItemRow[];
  payments?: PaymentRow[];
  refunds?: RefundRow[];
}

export interface RefundRow {
  id: number;
  amount_cents: string | number;
  currency: string;
  reason: string | null;
  status: string;
  created_by: number | null;
  created_at: Date;
}

export function serializeRefund(row: RefundRow) {
  return {
    id: Number(row.id),
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    reason: row.reason,
    status: row.status,
    createdBy: row.created_by === null ? null : Number(row.created_by),
    createdAt: row.created_at,
  };
}

export interface PaymentRow {
  id: number;
  method: PaymentMethod;
  amount_cents: string | number;
  currency: string;
  status: string;
  provider_id: string | null;
  refund_id: string | null;
  refunded_at: Date | null;
  refunded_cents: string | number;
  created_at: Date;
}

export function serializePayment(row: PaymentRow) {
  return {
    id: Number(row.id),
    method: row.method,
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    status: row.status,
    providerId: row.provider_id,
    refundId: row.refund_id,
    refundedAt: row.refunded_at,
    refundedCents: Number(row.refunded_cents),
    createdAt: row.created_at,
  };
}

function parseDeliveryAddress(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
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
    deliveryRegion: row.delivery_region ?? null,
    deliveryAddress: parseDeliveryAddress(row.delivery_address),
    payments: (row.payments ?? []).map(serializePayment),
    refunds: (row.refunds ?? []).map(serializeRefund),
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

const PAYMENTS_SQL = `(
  SELECT COALESCE(
    json_agg(
      json_build_object(
        'id', p.id,
        'method', p.method,
        'amount_cents', p.amount_cents,
        'currency', p.currency,
        'status', p.status,
        'provider_id', p.provider_id,
        'refund_id', p.refund_id,
        'refunded_at', p.refunded_at,
        'refunded_cents', p.refunded_cents,
        'created_at', p.created_at
      ) ORDER BY p.id
    ) FILTER (WHERE p.id IS NOT NULL),
    '[]'
  )
  FROM payments p WHERE p.order_id = o.id
)`;

const REFUNDS_SQL = `(
  SELECT COALESCE(
    json_agg(
      json_build_object(
        'id', rf.id,
        'amount_cents', rf.amount_cents,
        'currency', rf.currency,
        'reason', rf.reason,
        'status', rf.status,
        'created_by', rf.created_by,
        'created_at', rf.created_at
      ) ORDER BY rf.id
    ) FILTER (WHERE rf.id IS NOT NULL),
    '[]'
  )
  FROM refunds rf WHERE rf.order_id = o.id
)`;

async function fetchOrders(whereSql: string, params: unknown[]): Promise<OrderRow[]> {
  const result = await pool.query(
    `SELECT o.id, o.user_id, o.status, o.total_cents, o.base_total_cents,
            o.discount_cents, o.promo_code, o.currency, o.created_at,
            o.paid_at, o.cancelled_at, o.delivered_at, o.assembly_started,
            o.assembly_started_at, o.cancel_reason,
            o.delivery_region, o.delivery_address,
            ${PAYMENTS_SQL} AS payments, ${REFUNDS_SQL} AS refunds,
            ${ORDER_ITEMS_SQL} AS items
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

    // Delivery address: the order's delivery region is taken from it
    // (required field).
    const deliveryAddress = req.body?.deliveryAddress;
    if (
      !deliveryAddress ||
      typeof deliveryAddress !== 'object' ||
      Array.isArray(deliveryAddress)
    ) {
      throw new HttpError(400, 'Field "deliveryAddress" is required');
    }
    const deliveryRegion = normalizeRegion(
      deliveryAddress.region,
      'deliveryAddress.region',
    );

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
        `INSERT INTO orders (user_id, total_cents, currency, base_total_cents, discount_cents, promo_code, delivery_region, delivery_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, user_id, status, total_cents, base_total_cents, discount_cents, promo_code, currency, created_at, paid_at, cancelled_at, delivered_at, assembly_started, assembly_started_at, cancel_reason, delivery_region, delivery_address`,
        [
          userId,
          totalCents,
          currency,
          baseTotalCents,
          discountCents,
          promoCode,
          deliveryRegion,
          JSON.stringify(deliveryAddress),
        ],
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

      res.status(201).json({ order: serializeOrder({ ...order, items: [], payments: [] }) });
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
    let whereSql = '';
    let params: unknown[] = [];
    if (role === 'buyer') {
      whereSql = 'WHERE o.user_id = $1';
      params = [req.user!.id];
    } else {
      // Managers and administrators see only orders in their own region.
      if (!req.user!.region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      whereSql = 'WHERE o.delivery_region = $1';
      params = [req.user!.region];
    }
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
    if (role === 'admin' || role === 'manager') {
      if (!req.user!.region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      if (order.delivery_region !== req.user!.region) {
        throw new HttpError(403, 'Access denied: order is outside your region');
      }
    } else if (Number(order.user_id) !== req.user!.id) {
      throw new HttpError(403, 'Access denied');
    }
    res.json({ order: serializeOrder(order) });
  }),
);

// POST /api/orders/:id/pay — pay for an order, in whole or in parts.
// The buyer chooses the method for each payment:
// { amountCents?, card: {...} } or { amountCents?, paypal: { email } }.
// If amountCents is omitted, the remaining balance is paid.
// The order is considered paid when the sum of succeeded payments reaches
// the order total. Overpayment is forbidden.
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

    let amountCents: number;
    if (body.amountCents !== undefined) {
      amountCents = parseIntField(body.amountCents, 'amountCents');
      if (amountCents <= 0) {
        throw new HttpError(400, 'Payment amount must be a positive integer');
      }
    } else {
      amountCents = 0; // resolved to the remaining balance inside the transaction
    }

    const method: PaymentMethod = hasCard ? 'card' : 'paypal';

    // Step 1: validate the payment and register it as pending (transactional).
    const client = await pool.connect();
    let paymentId: number;
    let currency: Currency;
    try {
      await client.query('BEGIN');

      const locked = await client.query(
        'SELECT id, user_id, status, total_cents, currency FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      const order = locked.rows[0];
      if (!order) {
        await client.query('ROLLBACK');
        throw new HttpError(404, 'Order not found');
      }
      if (Number(order.user_id) !== req.user!.id) {
        await client.query('ROLLBACK');
        throw new HttpError(403, 'Access denied');
      }
      if (order.status !== 'pending_payment') {
        await client.query('ROLLBACK');
        throw new HttpError(409, `Order cannot be paid: status is "${order.status}"`);
      }

      currency = String(order.currency) as Currency;
      const totalCents = Number(order.total_cents);

      // Business rule: an order below the minimum amount
      // (100 RUB / 2 USD / 2 EUR, in cents) cannot be paid.
      // The check uses the order total after discounts.
      const minAmount = MIN_AMOUNT_CENTS[currency];
      if (totalCents < minAmount) {
        await client.query('ROLLBACK');
        throw new HttpError(
          422,
          `Order total is below the minimum payable amount: ${totalCents} cents ${currency} (minimum ${minAmount} cents ${currency})`,
        );
      }

      const paidResult = await client.query(
        `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS paid
         FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
        [id],
      );
      const paidSoFar = Number(paidResult.rows[0].paid);
      const remaining = totalCents - paidSoFar;

      if (remaining <= 0) {
        await client.query('ROLLBACK');
        throw new HttpError(409, 'Order is already fully paid');
      }
      if (amountCents === 0) amountCents = remaining;
      if (amountCents > remaining) {
        await client.query('ROLLBACK');
        throw new HttpError(
          400,
          `Overpayment is not allowed: the remaining amount is ${remaining} cents ${currency}`,
        );
      }

      const inserted = await client.query(
        `INSERT INTO payments (order_id, method, amount_cents, currency)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [id, method, amountCents, currency],
      );
      paymentId = Number(inserted.rows[0].id);

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    // Step 2: call the gateway chosen by the buyer (outside the transaction).
    let gatewayResult: {
      success: boolean;
      error?: string;
      transactionId?: string;
      paymentId?: string;
      status?: string;
    };
    if (hasCard) {
      gatewayResult = await processCardPayment(id, amountCents, currency, body.card);
    } else {
      gatewayResult = await createPayPalPayment({
        orderId: id,
        amountCents,
        currency,
        payerEmail: String(body.paypal?.email ?? ''),
      });
    }

    // Step 3: record the payment result and, if the order became fully paid,
    // mark it as paid.
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');
      await client2.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [id]);

      if (gatewayResult.success) {
        const providerId =
          method === 'card'
            ? gatewayResult.transactionId
            : gatewayResult.paymentId;
        await client2.query(
          `UPDATE payments SET status = 'succeeded', provider_id = $2
           WHERE id = $1 AND status = 'pending'`,
          [paymentId, providerId ?? null],
        );
        const orderResult = await client2.query(
          'SELECT status, total_cents FROM orders WHERE id = $1',
          [id],
        );
        const sumResult = await client2.query(
          `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS paid
           FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
          [id],
        );
        const fullyPaid =
          orderResult.rows[0]?.status === 'pending_payment' &&
          Number(sumResult.rows[0].paid) >= Number(orderResult.rows[0].total_cents);
        if (fullyPaid) {
          await client2.query(
            `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`,
            [id],
          );
        }
      } else {
        await client2.query(
          `UPDATE payments SET status = 'failed' WHERE id = $1`,
          [paymentId],
        );
      }

      await client2.query('COMMIT');
    } catch (err) {
      await client2.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client2.release();
    }

    if (!gatewayResult.success) {
      throw new HttpError(402, gatewayResult.error ?? 'Payment failed');
    }

    const orders = await fetchOrders('WHERE o.id = $1', [id]);
    const paymentPayload =
      method === 'card'
        ? {
            paymentId,
            method,
            amountCents,
            currency,
            transactionId: gatewayResult.transactionId,
          }
        : {
            paymentId,
            method,
            amountCents,
            currency,
            providerPaymentId: gatewayResult.paymentId,
            status: gatewayResult.status,
          };
    res.json({
      order: serializeOrder(orders[0]),
      payment: paymentPayload,
    });
  }),
);

// POST /api/orders/:id/refund — refund money for selected order items
// without cancelling the order (managers/administrators, own region only).
// Rules:
// - the refund amount is computed from the returned items with the order
//   discount applied proportionally;
// - one order may have several refunds, in total not exceeding the paid
//   amount;
// - returned items go back to the warehouse;
// - if the order was paid with several payments, the refund is distributed
//   across them (FIFO, within each payment's remaining capacity).
ordersRouter.post(
  '/:id/refund',
  requireAuth,
  requireRole('admin', 'manager'),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const user = req.user!;
    if (!user.region) {
      throw new HttpError(403, 'Region is not assigned to your account');
    }

    const body = req.body ?? {};
    const itemsRaw = body.items;
    if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
      throw new HttpError(400, 'Field "items" must be a non-empty array');
    }
    const requested = itemsRaw.map((entry: { orderItemId?: unknown; quantity?: unknown }) => {
      const orderItemId = parseId(
        String(entry?.orderItemId ?? ''),
        'items[].orderItemId',
      );
      const quantity = parseIntField(entry?.quantity, 'items[].quantity');
      if (quantity <= 0) {
        throw new HttpError(400, 'Field "items[].quantity" must be positive');
      }
      return { orderItemId, quantity };
    });
    const reason =
      String(body.reason ?? '').trim() || `Partial refund for order #${id}`;

    const client = await pool.connect();
    let refundId: number;
    let refundAmount: number;
    let currency: Currency;
    let allocations: Array<{
      paymentId: number;
      method: PaymentMethod;
      amountCents: number;
    }>;
    try {
      await client.query('BEGIN');

      const locked = await client.query(
        'SELECT id, status, total_cents, base_total_cents, currency, delivery_region FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      const order = locked.rows[0];
      if (!order) {
        await client.query('ROLLBACK');
        throw new HttpError(404, 'Order not found');
      }
      if (order.delivery_region !== user.region) {
        await client.query('ROLLBACK');
        throw new HttpError(403, 'Order is outside your region');
      }
      if (order.status === 'cancelled') {
        await client.query('ROLLBACK');
        throw new HttpError(409, 'Cancelled orders cannot be refunded');
      }

      currency = String(order.currency) as Currency;
      const totalCents = Number(order.total_cents);
      const baseTotalCents = Number(order.base_total_cents);

      // Order items and quantities already returned by previous refunds.
      const itemsResult = await client.query(
        `SELECT oi.id, oi.unit_price_cents, oi.quantity,
                COALESCE(
                  (SELECT SUM(ri.quantity)
                   FROM refund_items ri
                   JOIN refunds rf ON rf.id = ri.refund_id
                   WHERE ri.order_item_id = oi.id AND rf.status <> 'failed'),
                  0
                )::int AS returned_quantity
         FROM order_items oi
         WHERE oi.order_id = $1`,
        [id],
      );
      const itemMap = new Map(
        itemsResult.rows.map((row) => [Number(row.id), row]),
      );

      let refundBaseCents = 0;
      for (const item of requested) {
        const row = itemMap.get(item.orderItemId);
        if (!row) {
          await client.query('ROLLBACK');
          throw new HttpError(
            404,
            `Order item ${item.orderItemId} not found in this order`,
          );
        }
        const remaining = Number(row.quantity) - Number(row.returned_quantity);
        if (item.quantity > remaining) {
          await client.query('ROLLBACK');
          throw new HttpError(
            409,
            `Order item ${item.orderItemId}: requested ${item.quantity}, remaining ${remaining}`,
          );
        }
        refundBaseCents += Number(row.unit_price_cents) * item.quantity;
      }

      // Refund amount: base prices of the returned items with the order
      // discount applied proportionally.
      if (baseTotalCents <= 0 || refundBaseCents <= 0) {
        await client.query('ROLLBACK');
        throw new HttpError(400, 'Refund amount must be positive');
      }
      refundAmount = Math.floor(
        (refundBaseCents * totalCents) / baseTotalCents,
      );
      if (refundAmount <= 0) {
        await client.query('ROLLBACK');
        throw new HttpError(400, 'Refund amount must be positive');
      }

      // Paid and already refunded amounts (across all refunds).
      const moneyResult = await client.query(
        `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE status = 'succeeded'), 0)::bigint AS paid,
                COALESCE(SUM(refunded_cents), 0)::bigint AS refunded
         FROM payments
         WHERE order_id = $1`,
        [id],
      );
      const paidSum = Number(moneyResult.rows[0].paid);
      const refundedSum = Number(moneyResult.rows[0].refunded);
      if (paidSum <= 0) {
        await client.query('ROLLBACK');
        throw new HttpError(
          409,
          'Order has no successful payments to refund',
        );
      }
      if (refundAmount > paidSum - refundedSum) {
        await client.query('ROLLBACK');
        throw new HttpError(
          400,
          `Refund exceeds the remaining paid amount: requested ${refundAmount}, available ${paidSum - refundedSum} cents ${currency}`,
        );
      }

      // Distribute the refund across successful payments (FIFO), respecting
      // each payment's remaining capacity.
      const paymentsResult = await client.query(
        `SELECT id, method, amount_cents, refunded_cents
         FROM payments
         WHERE order_id = $1 AND status = 'succeeded'
         ORDER BY id`,
        [id],
      );
      allocations = [];
      let remainingRefund = refundAmount;
      for (const payment of paymentsResult.rows) {
        if (remainingRefund <= 0) break;
        const capacity =
          Number(payment.amount_cents) - Number(payment.refunded_cents);
        if (capacity <= 0) continue;
        const take = Math.min(remainingRefund, capacity);
        allocations.push({
          paymentId: Number(payment.id),
          method: String(payment.method) as PaymentMethod,
          amountCents: take,
        });
        remainingRefund -= take;
      }

      // Register the refund and its items.
      const inserted = await client.query(
        `INSERT INTO refunds (order_id, amount_cents, currency, reason, created_by, allocations)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [id, refundAmount, currency, reason, user.id, JSON.stringify(allocations)],
      );
      refundId = Number(inserted.rows[0].id);
      for (const item of requested) {
        await client.query(
          'INSERT INTO refund_items (refund_id, order_item_id, quantity) VALUES ($1, $2, $3)',
          [refundId, item.orderItemId, item.quantity],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    // Call the refund gateways per allocation (outside the transaction).
    const allocationResults: Array<{
      paymentId: number;
      method: PaymentMethod;
      amountCents: number;
      success: boolean;
      refundId?: string;
      error?: string;
    }> = [];
    let allSucceeded = true;
    for (const alloc of allocations) {
      let result: {
        success: boolean;
        error?: string;
        refundId?: string;
      };
      if (alloc.method === 'card') {
        result = await refundCardPayment(id, alloc.amountCents, currency, reason);
      } else {
        result = await refundPayPalPayment(id, alloc.amountCents, currency, reason);
      }
      allocationResults.push({
        paymentId: alloc.paymentId,
        method: alloc.method,
        amountCents: alloc.amountCents,
        success: result.success,
        refundId: result.refundId,
        error: result.error,
      });
      if (!result.success) allSucceeded = false;
    }

    // Finalize: on success move the amounts into payments.refunded_cents and
    // return the items to the warehouse; on failure keep the refund as failed.
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');
      if (allSucceeded) {
        for (const alloc of allocations) {
          await client2.query(
            'UPDATE payments SET refunded_cents = refunded_cents + $1 WHERE id = $2',
            [alloc.amountCents, alloc.paymentId],
          );
        }
        await client2.query(
          `UPDATE products p
           SET stock = stock + ri.quantity
           FROM refund_items ri
           JOIN order_items oi ON oi.id = ri.order_item_id
           WHERE ri.refund_id = $1 AND p.id = oi.product_id`,
          [refundId],
        );
        await client2.query(
          `UPDATE refunds SET status = 'succeeded' WHERE id = $1`,
          [refundId],
        );
      } else {
        await client2.query(
          `UPDATE refunds SET status = 'failed' WHERE id = $1`,
          [refundId],
        );
      }
      await client2.query('COMMIT');
    } catch (err) {
      await client2.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client2.release();
    }

    if (!allSucceeded) {
      const failed = allocationResults.filter((r) => !r.success);
      console.error(
        `Order ${id}: refund ${refundId} failed at provider:`,
        failed.map((r) => `${r.method} payment ${r.paymentId}: ${r.error}`).join('; '),
      );
      throw new HttpError(
        402,
        'Refund failed at the payment provider; no funds were moved',
      );
    }

    res.json({
      refund: {
        id: refundId,
        orderId: id,
        amountCents: refundAmount,
        currency,
        reason,
        status: 'succeeded',
        allocations: allocationResults,
        items: requested,
      },
    });
  }),
);

// POST /api/orders/:id/cancel — cancel an order.
// - delivered and already cancelled orders cannot be cancelled;
// - once assembly has started, the order cannot be cancelled anymore
//   (neither paid nor unpaid);
// - a cancellation reason is provided by the canceller and is passed to the
//   refunds and to the buyer notification;
// - stock is always returned to the warehouse;
// - all successful payments are refunded via their own providers
//   (card / PayPal gateway stub).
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
    let totalCents = 0;
    let currency: Currency = 'RUB';
    let buyerId = 0;
    try {
      await client.query('BEGIN');

      const locked = await client.query(
        'SELECT id, user_id, status, total_cents, currency, assembly_started, delivery_region FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      const order = locked.rows[0];
      if (!order) {
        await client.query('ROLLBACK');
        throw new HttpError(404, 'Order not found');
      }
      // Buyers can cancel their own orders; administrators can cancel only
      // orders in their own region; other roles cannot cancel.
      const isOwner = Number(order.user_id) === req.user!.id;
      if (req.user!.role === 'admin') {
        if (!req.user!.region || order.delivery_region !== req.user!.region) {
          await client.query('ROLLBACK');
          throw new HttpError(
            403,
            'Administrators can cancel only orders in their own region',
          );
        }
      } else if (!(isOwner && req.user!.role === 'buyer')) {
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

      totalCents = Number(order.total_cents);
      currency = String(order.currency) as Currency;
      buyerId = Number(order.user_id);

      // Return stock to the warehouse. Quantities already returned by
      // earlier partial refunds are not returned again.
      await client.query(
        `UPDATE products p
         SET stock = stock + oi.quantity - COALESCE(rr.returned_quantity, 0)
         FROM order_items oi
         LEFT JOIN (
           SELECT ri.order_item_id, SUM(ri.quantity)::int AS returned_quantity
           FROM refund_items ri
           JOIN refunds rf ON rf.id = ri.refund_id
           WHERE rf.order_id = $1 AND rf.status <> 'failed'
           GROUP BY ri.order_item_id
         ) rr ON rr.order_item_id = oi.id
         WHERE oi.order_id = $1 AND p.id = oi.product_id`,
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

    // Refunds and notification happen after the order state is committed.
    // Every successful payment is refunded via its own provider, carrying
    // the cancellation reason.
    const refunds: Array<{
      paymentId: number;
      method: PaymentMethod;
      amountCents: number;
      refundId?: string;
      status?: string;
    }> = [];
    let refundedCents = 0;

    const successfulPayments = await query(
      `SELECT id, method, amount_cents, refunded_cents
       FROM payments
       WHERE order_id = $1 AND status = 'succeeded'
       ORDER BY id`,
      [id],
    );
    for (const row of successfulPayments.rows) {
      const paymentId = Number(row.id);
      const paymentMethod = String(row.method) as PaymentMethod;
      // Refund only the remaining capacity of the payment: earlier partial
      // refunds may have already returned part of it.
      const amount =
        Number(row.amount_cents) - Number(row.refunded_cents);
      if (amount <= 0) continue;
      let result: {
        success: boolean;
        error?: string;
        refundId?: string;
        status?: string;
      };
      if (paymentMethod === 'card') {
        result = await refundCardPayment(id, amount, currency, reason);
      } else {
        result = await refundPayPalPayment(id, amount, currency, reason);
      }
      if (result.success) {
        await query(
          `UPDATE payments
           SET refunded_cents = refunded_cents + $2,
               status = CASE WHEN refunded_cents + $2 >= amount_cents
                             THEN 'refunded' ELSE status END,
               refund_id = $3, refunded_at = now()
           WHERE id = $1`,
          [paymentId, amount, result.refundId ?? null],
        );
        refunds.push({
          paymentId,
          method: paymentMethod,
          amountCents: amount,
          refundId: result.refundId,
          status: result.status,
        });
        refundedCents += amount;
      } else {
        console.error(
          `Order ${id}: refund of payment ${paymentId} failed: ${result.error}. Manual refund required.`,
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
        refundedCents,
      });
    }

    res.json({
      message:
        refundedCents > 0
          ? 'Order cancelled, stock returned and refunds initiated'
          : 'Order cancelled, stock returned',
      cancelReason: reason,
      refunds,
      refundedCents,
    });
  }),
);