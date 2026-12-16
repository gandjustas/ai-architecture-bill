import { Router } from 'express';
import type { PoolClient } from 'pg';
import { pool } from '../db';
import { HttpError } from '../errors';
import { currentUser, requireAdmin, requireAuth, requireRole, type AuthUser } from '../auth';
import {
  MIN_PAYABLE_AMOUNT,
  requireCardNumber,
  requireEmail,
  requireId,
  requireInt,
  requireString,
  type Currency,
} from '../validation';
import { chargeCard, refundCard } from '../payments';
import { createPayment, executePayment, refundCapturedPayment } from '../paypal';
import { notifyOrderCancelled } from '../notifications';
import { computeDiscount, PROMO_CODES } from '../pricing';
import { withTransaction } from '../tx';

export const ordersRouter = Router();

ordersRouter.use(requireAuth);

type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  subtotal_kopecks: number;
  discount_kopecks: number;
  promo_code: string | null;
  total_kopecks: number;
  currency: Currency;
  assembly_started: boolean;
  cancellation_reason: string | null;
  delivery_region: string;
  delivery_address: { region: string; city?: string; street?: string } | null;
  created_at: Date;
  paid_at: Date | null;
}

interface PaymentRow {
  id: number;
  method: 'card' | 'paypal';
  amount_kopecks: number;
  currency: Currency;
  transaction_id: string;
  refund_transaction_id: string | null;
  refunded_kopecks: number;
  created_at: Date;
}

interface RefundRow {
  id: number;
  amount_kopecks: number;
  currency: Currency;
  reason: string;
  created_at: Date;
}

async function providerRefund(
  payment: PaymentRow,
  amountKopecks: number,
  reason: string
): Promise<string> {
  if (payment.method === 'card') {
    const refund = await refundCard(payment.transaction_id, amountKopecks, payment.currency, reason);
    if (!refund.ok) {
      throw new HttpError(502, `refund failed: ${refund.failureReason}`);
    }
    return refund.refundId!;
  }
  const refund = await refundCapturedPayment(
    payment.transaction_id,
    amountKopecks,
    payment.currency,
    reason
  );
  if (refund.status !== 'completed') {
    throw new HttpError(502, `refund failed: ${refund.failureReason}`);
  }
  return refund.id;
}

interface ItemRow {
  product_id: number;
  quantity: number;
  price_kopecks: number;
}

async function serializeOrder(row: OrderRow) {
  const { rows: items } = await pool.query<ItemRow & { name: string; refunded_quantity: number }>(
    `SELECT oi.product_id, p.name, oi.quantity, oi.price_kopecks, oi.refunded_quantity
     FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1 ORDER BY oi.product_id`,
    [row.id]
  );
  const { rows: payments } = await pool.query<PaymentRow>(
    `SELECT id, method, amount_kopecks, currency, transaction_id, refund_transaction_id, refunded_kopecks, created_at
     FROM payments WHERE order_id = $1 ORDER BY id`,
    [row.id]
  );
  const { rows: refundRows } = await pool.query<RefundRow>(
    'SELECT id, amount_kopecks, currency, reason, created_at FROM refunds WHERE order_id = $1 ORDER BY id',
    [row.id]
  );
  const refundIds = refundRows.map((r) => r.id);
  const { rows: refundItemRows } = refundIds.length
    ? await pool.query<{ refund_id: number; product_id: number; quantity: number; amount_kopecks: number }>(
        'SELECT refund_id, product_id, quantity, amount_kopecks FROM refund_items WHERE refund_id = ANY($1::int[])',
        [refundIds]
      )
    : { rows: [] as { refund_id: number; product_id: number; quantity: number; amount_kopecks: number }[] };
  const { rows: allocRows } = refundIds.length
    ? await pool.query<{ refund_id: number; payment_id: number; amount_kopecks: number; provider_refund_id: string }>(
        'SELECT refund_id, payment_id, amount_kopecks, provider_refund_id FROM refund_allocations WHERE refund_id = ANY($1::int[])',
        [refundIds]
      )
    : { rows: [] as { refund_id: number; payment_id: number; amount_kopecks: number; provider_refund_id: string }[] };
  const paidKopecks = payments.reduce((sum, p) => sum + p.amount_kopecks, 0);
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    subtotalKopecks: row.subtotal_kopecks,
    discountKopecks: row.discount_kopecks,
    promoCode: row.promo_code,
    totalKopecks: row.total_kopecks,
    currency: row.currency,
    paidKopecks,
    remainingKopecks: row.total_kopecks - paidKopecks,
    payments: payments.map((p) => ({
      id: p.id,
      method: p.method,
      amountKopecks: p.amount_kopecks,
      currency: p.currency,
      transactionId: p.transaction_id,
      refundTransactionId: p.refund_transaction_id,
      refundedKopecks: p.refunded_kopecks,
      createdAt: p.created_at,
    })),
    refunds: refundRows.map((r) => ({
      id: r.id,
      amountKopecks: r.amount_kopecks,
      currency: r.currency,
      reason: r.reason,
      createdAt: r.created_at,
      items: refundItemRows
        .filter((i) => i.refund_id === r.id)
        .map((i) => ({
          productId: i.product_id,
          quantity: i.quantity,
          amountKopecks: i.amount_kopecks,
        })),
      allocations: allocRows
        .filter((a) => a.refund_id === r.id)
        .map((a) => ({
          paymentId: a.payment_id,
          amountKopecks: a.amount_kopecks,
          providerRefundId: a.provider_refund_id,
        })),
    })),
    assemblyStarted: row.assembly_started,
    cancellationReason: row.cancellation_reason,
    deliveryRegion: row.delivery_region,
    deliveryAddress: row.delivery_address,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    items: items.map((i) => ({
      productId: i.product_id,
      name: i.name,
      quantity: i.quantity,
      priceKopecks: i.price_kopecks,
      refundedQuantity: i.refunded_quantity,
    })),
  };
}

async function loadOrderForUpdate(
  client: PoolClient,
  orderId: number,
  user: AuthUser
): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
    [orderId]
  );
  const order = rows[0];
  if (!order || !canAccessOrder(user, order)) {
    throw new HttpError(404, 'order not found');
  }
  return order;
}

function canAccessOrder(user: AuthUser, order: { user_id: number; delivery_region: string }) {
  if (order.user_id === user.id) return true;
  return (
    (user.role === 'admin' || user.role === 'manager') &&
    order.delivery_region === user.region
  );
}

ordersRouter.post('/', async (req, res) => {
  const user = currentUser(req);
  let promoCode: string | null = null;
  if (req.body?.promoCode !== undefined) {
    const raw = requireString(req.body.promoCode, 'promoCode').toUpperCase();
    if (!(raw in PROMO_CODES)) {
      throw new HttpError(400, 'unknown promo code');
    }
    promoCode = raw;
  }
  const addressInput = req.body?.deliveryAddress;
  if (typeof addressInput !== 'object' || addressInput === null) {
    throw new HttpError(400, 'deliveryAddress is required');
  }
  const deliveryAddress: { region: string; city?: string; street?: string } = {
    region: requireString(addressInput.region, 'deliveryAddress.region'),
  };
  if (addressInput.city !== undefined) {
    deliveryAddress.city = requireString(addressInput.city, 'deliveryAddress.city');
  }
  if (addressInput.street !== undefined) {
    deliveryAddress.street = requireString(addressInput.street, 'deliveryAddress.street');
  }
  const orderId = await withTransaction(async (client) => {
    const { rows: cart } = await client.query<ItemRow>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id',
      [user.id]
    );
    if (cart.length === 0) throw new HttpError(400, 'cart is empty');

    const ids = cart.map((c) => c.product_id);
    const { rows: products } = await client.query<
      ItemRow & { stock: number; name: string; currency: Currency }
    >(
      'SELECT id AS product_id, name, price_kopecks, currency, stock FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
      [ids]
    );
    const byId = new Map(products.map((p) => [p.product_id, p]));

    const currencies = new Set(products.map((p) => p.currency));
    if (currencies.size > 1) {
      throw new HttpError(
        409,
        `cart mixes currencies (${[...currencies].join(', ')}); an order must use a single currency`
      );
    }
    const currency = products[0].currency;

    let subtotal = 0;
    for (const item of cart) {
      const product = byId.get(item.product_id);
      if (!product) throw new HttpError(409, `product ${item.product_id} no longer exists`);
      if (item.quantity > product.stock) {
        throw new HttpError(
          409,
          `insufficient stock for product ${item.product_id}: requested ${item.quantity}, available ${product.stock}`
        );
      }
      subtotal += item.quantity * product.price_kopecks;
    }
    const discount = computeDiscount(subtotal, currency, promoCode);
    const total = subtotal - discount;

    for (const item of cart) {
      await client.query(
        'UPDATE products SET stock = stock - $2 WHERE id = $1',
        [item.product_id, item.quantity]
      );
    }

    const { rows: orderRows } = await client.query<{ id: number }>(
      `INSERT INTO orders (user_id, status, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency, delivery_region, delivery_address)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        user.id,
        subtotal,
        discount,
        promoCode,
        total,
        currency,
        deliveryAddress.region,
        JSON.stringify(deliveryAddress),
      ]
    );
    const newOrderId = orderRows[0].id;
    for (const item of cart) {
      const product = byId.get(item.product_id)!;
      await client.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)',
        [newOrderId, item.product_id, item.quantity, product.price_kopecks]
      );
    }
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return newOrderId;
  });

  const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [orderId]);
  res.status(201).json({ order: await serializeOrder(rows[0]) });
});

ordersRouter.get('/', async (req, res) => {
  const user = currentUser(req);
  const { rows } =
    user.role === 'admin' || user.role === 'manager'
      ? await pool.query<OrderRow>(
          'SELECT * FROM orders WHERE delivery_region = $1 OR user_id = $2 ORDER BY id',
          [user.region, user.id]
        )
      : await pool.query<OrderRow>('SELECT * FROM orders WHERE user_id = $1 ORDER BY id', [
          user.id,
        ]);
  res.json({ orders: await Promise.all(rows.map(serializeOrder)) });
});

ordersRouter.get('/:id', async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
  const order = rows[0];
  if (!order || !canAccessOrder(user, order)) {
    throw new HttpError(404, 'order not found');
  }
  res.json({ order: await serializeOrder(order) });
});

ordersRouter.post('/:id/pay', async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const method = req.body?.method ?? 'card';
  if (method !== 'card' && method !== 'paypal') {
    throw new HttpError(400, "method must be 'card' or 'paypal'");
  }
  const cardNumber = method === 'card' ? requireCardNumber(req.body?.cardNumber) : null;
  const paypalEmail = method === 'paypal' ? requireEmail(req.body?.paypalEmail) : null;

  const updated = await withTransaction(async (client) => {
    const order = await loadOrderForUpdate(client, id, user);
    if (order.status !== 'pending') {
      throw new HttpError(409, `order cannot be paid in status '${order.status}'`);
    }
    const minimum = MIN_PAYABLE_AMOUNT[order.currency];
    if (order.total_kopecks < minimum) {
      throw new HttpError(
        409,
        `order total ${order.total_kopecks} is below the minimum payable amount of ${minimum} ${order.currency} minor units`
      );
    }

    const { rows: sumRows } = await client.query<{ paid: number }>(
      'SELECT COALESCE(SUM(amount_kopecks), 0)::int AS paid FROM payments WHERE order_id = $1',
      [id]
    );
    const paidKopecks = sumRows[0].paid;
    const remaining = order.total_kopecks - paidKopecks;
    const amount =
      req.body?.amountKopecks === undefined
        ? remaining
        : requireInt(req.body.amountKopecks, 'amountKopecks', 1);
    if (amount > remaining) {
      throw new HttpError(
        409,
        `overpayment: amount ${amount} exceeds remaining ${remaining}`
      );
    }

    let transactionId: string;
    if (method === 'card') {
      const charge = await chargeCard(cardNumber!, amount, order.currency);
      if (!charge.ok) {
        throw new HttpError(402, `payment declined: ${charge.declineReason}`);
      }
      transactionId = charge.transactionId!;
    } else {
      const created = await createPayment(amount, order.currency);
      const executed = await executePayment(created.id, paypalEmail!);
      if (executed.state !== 'approved') {
        throw new HttpError(402, `payment declined: ${executed.failureReason}`);
      }
      transactionId = executed.transactionId!;
    }
    await client.query(
      'INSERT INTO payments (order_id, method, amount_kopecks, currency, transaction_id) VALUES ($1, $2, $3, $4, $5)',
      [id, method, amount, order.currency, transactionId]
    );

    if (paidKopecks + amount >= order.total_kopecks) {
      const { rows } = await client.query<OrderRow>(
        "UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING *",
        [id]
      );
      return rows[0];
    }
    return order;
  });
  res.json({ order: await serializeOrder(updated) });
});

ordersRouter.post('/:id/deliver', requireAdmin, async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const updated = await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const order = rows[0];
    if (!order || !canAccessOrder(user, order)) throw new HttpError(404, 'order not found');
    if (order.status !== 'paid') {
      throw new HttpError(409, `order cannot be delivered in status '${order.status}'`);
    }
    const { rows: updatedRows } = await client.query<OrderRow>(
      "UPDATE orders SET status = 'delivered' WHERE id = $1 RETURNING *",
      [id]
    );
    return updatedRows[0];
  });
  res.json({ order: await serializeOrder(updated) });
});

ordersRouter.post('/:id/start-assembly', requireRole('manager', 'admin'), async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const updated = await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const order = rows[0];
    if (!order || !canAccessOrder(user, order)) throw new HttpError(404, 'order not found');
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new HttpError(409, `assembly cannot be started in status '${order.status}'`);
    }
    if (order.assembly_started) {
      throw new HttpError(409, 'assembly already started');
    }
    const { rows: updatedRows } = await client.query<OrderRow>(
      'UPDATE orders SET assembly_started = TRUE WHERE id = $1 RETURNING *',
      [id]
    );
    return updatedRows[0];
  });
  res.json({ order: await serializeOrder(updated) });
});

ordersRouter.post('/:id/refund', requireRole('manager', 'admin'), async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const reason = requireString(req.body?.reason, 'reason');
  const itemsInput = req.body?.items;
  if (!Array.isArray(itemsInput) || itemsInput.length === 0) {
    throw new HttpError(400, 'items must be a non-empty array');
  }
  const requested = itemsInput.map((i) => ({
    productId: requireId(i?.productId, 'items.productId'),
    quantity: requireInt(i?.quantity, 'items.quantity', 1),
  }));
  const seen = new Set<number>();
  for (const r of requested) {
    if (seen.has(r.productId)) throw new HttpError(400, 'duplicate product in items');
    seen.add(r.productId);
  }

  const refundId = await withTransaction(async (client) => {
    const order = await loadOrderForUpdate(client, id, user);
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'cancelled order cannot be refunded');
    }

    const { rows: orderItems } = await client.query<ItemRow & { refunded_quantity: number }>(
      'SELECT product_id, quantity, price_kopecks, refunded_quantity FROM order_items WHERE order_id = $1',
      [id]
    );
    const byId = new Map(orderItems.map((i) => [i.product_id, i]));
    let amount = 0;
    const lines: { productId: number; quantity: number; amount: number }[] = [];
    for (const r of requested) {
      const item = byId.get(r.productId);
      if (!item) throw new HttpError(400, `product ${r.productId} is not in the order`);
      const remaining = item.quantity - item.refunded_quantity;
      if (r.quantity > remaining) {
        throw new HttpError(409, `product ${r.productId}: only ${remaining} left to refund`);
      }
      // Proportional share of the discounted order total, rounded down per line.
      const lineAmount =
        order.subtotal_kopecks > 0
          ? Math.floor(
              (item.price_kopecks * r.quantity * order.total_kopecks) / order.subtotal_kopecks
            )
          : 0;
      amount += lineAmount;
      lines.push({ productId: r.productId, quantity: r.quantity, amount: lineAmount });
    }
    if (amount <= 0) throw new HttpError(409, 'refund amount is zero');

    const { rows: payments } = await client.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY id FOR UPDATE',
      [id]
    );
    const capacity = payments.reduce(
      (sum, p) => sum + (p.amount_kopecks - p.refunded_kopecks),
      0
    );
    if (amount > capacity) {
      throw new HttpError(409, `refund ${amount} exceeds refundable paid amount ${capacity}`);
    }

    const { rows: refundRows } = await client.query<{ id: number }>(
      'INSERT INTO refunds (order_id, amount_kopecks, currency, reason) VALUES ($1, $2, $3, $4) RETURNING id',
      [id, amount, order.currency, reason]
    );
    const newRefundId = refundRows[0].id;

    for (const line of lines) {
      await client.query(
        'INSERT INTO refund_items (refund_id, product_id, quantity, amount_kopecks) VALUES ($1, $2, $3, $4)',
        [newRefundId, line.productId, line.quantity, line.amount]
      );
      await client.query(
        'UPDATE order_items SET refunded_quantity = refunded_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [id, line.productId, line.quantity]
      );
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [
        line.productId,
        line.quantity,
      ]);
    }

    let left = amount;
    for (const payment of payments) {
      if (left <= 0) break;
      const slice = Math.min(left, payment.amount_kopecks - payment.refunded_kopecks);
      if (slice <= 0) continue;
      const providerRefundId = await providerRefund(payment, slice, reason);
      await client.query(
        'INSERT INTO refund_allocations (refund_id, payment_id, amount_kopecks, provider_refund_id) VALUES ($1, $2, $3, $4)',
        [newRefundId, payment.id, slice, providerRefundId]
      );
      await client.query(
        'UPDATE payments SET refunded_kopecks = refunded_kopecks + $2 WHERE id = $1',
        [payment.id, slice]
      );
      left -= slice;
    }
    return newRefundId;
  });

  const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
  const order = await serializeOrder(rows[0]);
  res.status(201).json({ refund: order.refunds.find((r) => r.id === refundId), order });
});

ordersRouter.post('/:id/cancel', async (req, res) => {
  const user = currentUser(req);
  const id = requireId(req.params.id, 'id');
  const reason = requireString(req.body?.reason, 'reason');

  const { order, refundIds, refundedTotal } = await withTransaction(async (client) => {
    const order = await loadOrderForUpdate(client, id, user);
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new HttpError(409, `order cannot be cancelled in status '${order.status}'`);
    }
    if (order.assembly_started) {
      throw new HttpError(409, 'order cannot be cancelled after assembly has started');
    }

    const { rows: payments } = await client.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY id FOR UPDATE',
      [id]
    );
    if (payments.length > 0 && user.role === 'support') {
      throw new HttpError(403, 'support cannot issue refunds');
    }

    const refundIds: string[] = [];
    let refundedTotal = 0;
    for (const payment of payments) {
      const slice = payment.amount_kopecks - payment.refunded_kopecks;
      if (slice <= 0) continue;
      const refundId = await providerRefund(payment, slice, reason);
      await client.query(
        'UPDATE payments SET refund_transaction_id = $2, refunded_kopecks = amount_kopecks WHERE id = $1',
        [payment.id, refundId]
      );
      refundIds.push(refundId);
      refundedTotal += slice;
    }

    await client.query(
      `UPDATE products p SET stock = p.stock + (oi.quantity - oi.refunded_quantity)
       FROM order_items oi
       WHERE oi.order_id = $1 AND p.id = oi.product_id`,
      [id]
    );
    const { rows } = await client.query<OrderRow>(
      "UPDATE orders SET status = 'cancelled', cancellation_reason = $2 WHERE id = $1 RETURNING *",
      [id, reason]
    );
    return { order: rows[0], refundIds, refundedTotal };
  });

  await notifyOrderCancelled(order.user_id, order.id, refundedTotal, refundIds, reason);
  res.json({ order: await serializeOrder(order) });
});