import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate } from '../auth.js';
import type { TokenService } from '../auth.js';
import { withTransaction } from '../db.js';
import type { Queryable, Tx } from '../db.js';
import { HttpError, badRequest, conflict, notFound } from '../errors.js';
import { parsePaymentRequest } from '../payment-methods.js';
import type { PaymentProviders } from '../payment-methods.js';
import { MAX_PRICE_KOPECKS, parseId } from '../validation.js';
import { parsePaging } from './products.js';

type OrderStatus = 'pending' | 'paid' | 'cancelled';
const STATUSES: readonly string[] = ['pending', 'paid', 'cancelled'];

interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  total_kopecks: number;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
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
  method: 'card' | 'paypal';
  card_last4: string | null;
  payer_email: string | null;
  status: 'succeeded' | 'declined';
  failure_reason: string | null;
  created_at: Date;
}

async function hydrate(q: Queryable, orders: OrderRow[]) {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const [items, payments] = await Promise.all([
    q.query<ItemRow>('SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY id', [ids]),
    q.query<PaymentRow>('SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY id', [ids]),
  ]);
  return orders.map((o) => ({
    id: o.id,
    userId: o.user_id,
    status: o.status,
    totalKopecks: o.total_kopecks,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    cancelledAt: o.cancelled_at,
    items: items.rows
      .filter((i) => i.order_id === o.id)
      .map((i) => ({
        productId: i.product_id,
        name: i.product_name,
        priceKopecks: i.price_kopecks,
        quantity: i.quantity,
      })),
    payments: payments.rows
      .filter((p) => p.order_id === o.id)
      .map((p) => ({
        id: p.id,
        amountKopecks: p.amount_kopecks,
        method: p.method,
        cardLast4: p.card_last4,
        payerEmail: p.payer_email,
        status: p.status,
        failureReason: p.failure_reason,
        createdAt: p.created_at,
      })),
  }));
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

export function ordersRouter(pool: Pool, tokens: TokenService, providers: PaymentProviders): Router {
  const r = Router();
  r.use(authenticate(tokens));

  // Checkout: turn the cart into an order and reserve (deduct) stock atomically.
  r.post('/', async (req, res) => {
    const userId = req.user!.id;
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
        stock: number;
        active: boolean;
      }>('SELECT id, name, price_kopecks, stock, active FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
        cart.map((c) => c.product_id),
      ]);
      const byId = new Map(products.map((p) => [p.id, p]));

      const problems: { productId: number; requested: number; available: number }[] = [];
      let total = 0;
      for (const line of cart) {
        const p = byId.get(line.product_id);
        const available = p && p.active ? p.stock : 0;
        if (!p || line.quantity > available) {
          problems.push({ productId: line.product_id, requested: line.quantity, available });
          continue;
        }
        total += p.price_kopecks * line.quantity;
      }
      if (problems.length > 0) {
        throw conflict('insufficient_stock', 'Not enough stock for some items', { items: problems });
      }
      if (!Number.isSafeInteger(total) || total > MAX_PRICE_KOPECKS * 10) {
        throw badRequest('Order total is too large');
      }

      const { rows: created } = await tx.query<{ id: number }>(
        `INSERT INTO orders (user_id, status, total_kopecks) VALUES ($1, 'pending', $2) RETURNING id`,
        [userId, total],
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
    res.status(201).json({ order: (await hydrate(pool, rows))[0] });
  });

  // Customers see their own orders, admins see all (optionally filtered).
  r.get('/', async (req, res) => {
    const { limit, offset } = parsePaging(req.query);
    const where: string[] = [];
    const vals: unknown[] = [];
    if (req.user!.role !== 'admin') {
      vals.push(req.user!.id);
      where.push(`user_id = $${vals.length}`);
    } else if (req.query.userId !== undefined) {
      vals.push(parseId(req.query.userId, 'userId'));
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
    res.json({ orders: await hydrate(pool, rows) });
  });

  r.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = rows[0];
    // Other people's orders look like they do not exist.
    if (!order || (req.user!.role !== 'admin' && order.user_id !== req.user!.id)) {
      throw notFound('Order not found');
    }
    res.json({ order: (await hydrate(pool, rows))[0] });
  });

  // Pay with a card or PayPal (only the owner pays). The order row is locked, so double payment is impossible.
  r.post('/:id/pay', async (req, res) => {
    const id = parseId(req.params.id);
    const attempt = parsePaymentRequest(req.body, providers);
    const outcome = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || order.user_id !== req.user!.id) throw notFound('Order not found');
      if (order.status !== 'pending') {
        throw conflict('order_not_payable', `Order is already ${order.status}`);
      }
      let result;
      try {
        result = await attempt.charge({ id: order.id, totalKopecks: order.total_kopecks });
      } catch (err) {
        console.error('payment provider failure', err);
        throw new HttpError(502, 'gateway_error', 'Payment provider is unavailable');
      }
      await tx.query(
        `INSERT INTO payments (order_id, amount_kopecks, method, card_last4, payer_email, status, gateway_ref, failure_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          order.total_kopecks,
          attempt.method,
          attempt.cardLast4,
          attempt.payerEmail,
          result.approved ? 'succeeded' : 'declined',
          result.approved ? result.reference : null,
          result.approved ? null : result.reason,
        ],
      );
      if (result.approved) {
        await tx.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [id]);
        return { paid: true as const };
      }
      return { paid: false as const, reason: result.reason };
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = (await hydrate(pool, rows))[0];
    if (!outcome.paid) {
      res.status(402).json({
        error: { code: 'payment_declined', message: 'Payment was declined', reason: outcome.reason },
        order,
      });
      return;
    }
    res.json({ order });
  });

  // Cancel an unpaid order (owner or admin) and return the stock.
  r.post('/:id/cancel', async (req, res) => {
    const id = parseId(req.params.id);
    await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const order = rows[0];
      if (!order || (req.user!.role !== 'admin' && order.user_id !== req.user!.id)) {
        throw notFound('Order not found');
      }
      if (order.status !== 'pending') {
        throw conflict('order_not_cancellable', `Order is already ${order.status}`);
      }
      await restock(tx, id);
      await tx.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);
    });
    const { rows } = await pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    res.json({ order: (await hydrate(pool, rows))[0] });
  });

  return r;
}
