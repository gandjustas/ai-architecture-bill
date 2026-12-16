import express, { Request, Response, NextFunction } from 'express';
import { pool } from './db';
import { hashPassword, verifyPassword, generateToken } from './auth';
import { chargeCard, refundCard } from './gateway';
import { refundPayPalOrder } from './paypal';
import { sendNotification } from './notify';
import { createPayPalOrder, capturePayPalOrder } from './paypal';

const MIN_PAYMENT_CENTS: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 }; // 100 RUB / 2 USD / 2 EUR

function minimumPaymentCents(currency: string): number {
  return MIN_PAYMENT_CENTS[currency] ?? Infinity;
}

interface UserRow {
  id: number;
  email: string;
  role: 'buyer' | 'admin' | 'manager' | 'support';
  password_hash: string;
  token: string | null;
}

function auth(req: Request): UserRow | undefined {
  return (req as any).user;
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const token = header.slice(7);
  pool
    .query('select id, email, role, password_hash, token from users where token = $1', [token])
    .then(({ rows }) => {
      if (!rows[0]) return res.status(401).json({ error: 'unauthorized' });
      (req as any).user = rows[0] as UserRow;
      next();
    })
    .catch(next);
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (auth(req)?.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  next();
}

function publicUser(u: UserRow) {
  return { id: u.id, email: u.email, role: u.role };
}

function validateEmail(email: any): string | null {
  if (typeof email !== 'string') return null;
  const trimmed = email.trim().toLowerCase();
  if (!trimmed.includes('@') || trimmed.length > 254) return null;
  return trimmed;
}

export function buildApp() {
  const app = express();
  app.use(express.json());

  // ---------- auth ----------
  app.post('/api/auth/register', async (req, res, next) => {
    try {
      const email = validateEmail(req.body?.email);
      const password = req.body?.password;
      if (!email || typeof password !== 'string' || password.length < 6) {
        return res.status(400).json({ error: 'email and password (min 6 chars) required' });
      }
      const existing = await pool.query('select id from users where email = $1', [email]);
      if (existing.rows[0]) return res.status(409).json({ error: 'email already registered' });
      const token = generateToken();
      const { rows } = await pool.query(
        `insert into users (email, password_hash, role, token) values ($1, $2, 'buyer', $3) returning id, email, role`,
        [email, hashPassword(password), token]
      );
      res.status(201).json({ token, user: rows[0] });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const email = validateEmail(req.body?.email);
      const password = req.body?.password;
      if (!email || typeof password !== 'string') {
        return res.status(400).json({ error: 'email and password required' });
      }
      const { rows } = await pool.query('select * from users where email = $1', [email]);
      const user = rows[0] as UserRow | undefined;
      if (!user || !verifyPassword(password, user.password_hash)) {
        return res.status(401).json({ error: 'invalid credentials' });
      }
      const token = generateToken();
      await pool.query('update users set token = $1 where id = $2', [token, user.id]);
      res.json({ token, user: publicUser(user) });
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: publicUser(auth(req)!) });
  });

  app.post('/api/auth/logout', requireAuth, async (req, res, next) => {
    try {
      await pool.query('update users set token = null where id = $1', [auth(req)!.id]);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ---------- products ----------
  app.get('/api/products', async (req, res, next) => {
    try {
      const { rows } = await pool.query('select id, name, price_cents, stock, currency from products order by id');
      res.json({ products: rows });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/products', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const name = req.body?.name;
      const priceCents = Number(req.body?.price_cents);
      const stock = Number(req.body?.stock ?? 0);
      const currency = req.body?.currency ?? 'RUB';
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'name required' });
      }
      if (!Number.isInteger(priceCents) || priceCents < 0) {
        return res.status(400).json({ error: 'price_cents must be a non-negative integer' });
      }
      if (!Number.isInteger(stock) || stock < 0) {
        return res.status(400).json({ error: 'stock must be a non-negative integer' });
      }
      if (!['RUB', 'USD', 'EUR'].includes(currency)) {
        return res.status(400).json({ error: 'currency must be RUB, USD or EUR' });
      }
      const { rows } = await pool.query(
        'insert into products (name, price_cents, stock, currency) values ($1, $2, $3, $4) returning id, name, price_cents, stock, currency',
        [name.trim(), priceCents, stock, currency]
      );
      res.status(201).json({ product: rows[0] });
    } catch (e) {
      next(e);
    }
  });

  // ---------- cart ----------
  app.get('/api/cart', requireAuth, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `select c.product_id, c.qty, p.name, p.price_cents, p.stock, p.currency
           from cart_items c join products p on p.id = c.product_id
          where c.user_id = $1 order by c.product_id`,
        [auth(req)!.id]
      );
      const total = rows.reduce((sum, r) => sum + r.qty * r.price_cents, 0);
      res.json({ items: rows, total_cents: total });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/cart', requireAuth, async (req, res, next) => {
    try {
      const productId = Number(req.body?.product_id);
      const qty = Number(req.body?.qty ?? 1);
      if (!Number.isInteger(productId) || productId < 1) {
        return res.status(400).json({ error: 'product_id required' });
      }
      if (!Number.isInteger(qty) || qty < 1) {
        return res.status(400).json({ error: 'qty must be a positive integer' });
      }
      const product = await pool.query('select id from products where id = $1', [productId]);
      if (!product.rows[0]) return res.status(404).json({ error: 'product not found' });
      await pool.query(
        `insert into cart_items (user_id, product_id, qty) values ($1, $2, $3)
         on conflict (user_id, product_id) do update set qty = cart_items.qty + excluded.qty`,
        [auth(req)!.id, productId, qty]
      );
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  app.delete('/api/cart/:productId', requireAuth, async (req, res, next) => {
    try {
      const productId = Number(req.params.productId);
      await pool.query('delete from cart_items where user_id = $1 and product_id = $2', [auth(req)!.id, productId]);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ---------- orders ----------
  app.post('/api/orders/checkout', requireAuth, async (req, res, next) => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows: items } = await client.query(
        `select c.product_id, c.qty, p.name, p.price_cents, p.stock, p.currency
           from cart_items c join products p on p.id = c.product_id
          where c.user_id = $1
          for update of p`,
        [auth(req)!.id]
      );
      if (items.length === 0) {
        await client.query('rollback');
        return res.status(400).json({ error: 'cart is empty' });
      }
      const currencies = [...new Set(items.map((i: any) => i.currency))];
      if (currencies.length > 1) {
        await client.query('rollback');
        return res.status(400).json({ error: 'cart contains products in different currencies' });
      }
      const currency = currencies[0] as string;
      for (const item of items) {
        if (item.stock < item.qty) {
          await client.query('rollback');
          return res.status(409).json({ error: `not enough stock for product ${item.product_id}` });
        }
      }
      const subtotal = items.reduce((sum: number, i: any) => sum + i.qty * i.price_cents, 0);
      // скидка: 10% если суммарно больше 5000 RUB; 20% по промокоду SALE20; большая применяется, не сложение; максимум 50%
      const promoCode = typeof req.body?.promo_code === 'string' ? req.body.promo_code.trim().toUpperCase() : '';
      const thresholdDiscount = currency === 'RUB' && subtotal > 500000 ? 0.1 : 0;
      const promoDiscount = promoCode === 'SALE20' ? 0.2 : 0;
      const discountRate = Math.min(Math.max(thresholdDiscount, promoDiscount), 0.5);
      const discountAmount = Math.round(subtotal * discountRate);
      const discountCode = discountRate === 0 ? null : promoDiscount > thresholdDiscount ? 'SALE20' : 'RUB_10';
      const total = subtotal - discountAmount;
      const { rows: orderRows } = await client.query(
        `insert into orders (user_id, status, total_cents, currency, discount_cents, discount_code)
          values ($1, 'pending', $2, $3, $4, $5)
          returning id, status, total_cents, currency, discount_cents, discount_code, created_at`,
        [auth(req)!.id, total, currency, discountAmount, discountCode]
      );
      const order = orderRows[0];
      for (const item of items) {
        await client.query(
          'insert into order_items (order_id, product_id, qty, price_cents) values ($1, $2, $3, $4)',
          [order.id, item.product_id, item.qty, item.price_cents]
        );
        await client.query('update products set stock = stock - $1 where id = $2', [item.qty, item.product_id]);
      }
      await client.query('delete from cart_items where user_id = $1', [auth(req)!.id]);
      await client.query('commit');
      res.status(201).json({ order: { ...order, subtotal_cents: subtotal, items } });
    } catch (e) {
      await client.query('rollback').catch(() => {});
      next(e);
    } finally {
      client.release();
    }
  });

  app.get('/api/orders', requireAuth, async (req, res, next) => {
    try {
      const role = auth(req)!.role;
      let where = '';
      let params: any[] = [];
      if (role === 'buyer') {
        where = 'where o.user_id = $1';
        params = [auth(req)!.id];
      } else if (role === 'support') {
        // поддержка видит платежи (заказы с оплатой), не читает остальные
        where = 'where o.payment_method is not null';
      }
      const { rows } = await pool.query(
        `select o.id, o.user_id, o.status, o.total_cents, o.currency, o.discount_cents, o.discount_code, o.payment_method, o.transaction_code, o.assembly_started, o.cancel_reason, o.created_at, o.paid_at, o.cancelled_at, u.email as user_email
           from orders o join users u on u.id = o.user_id
          ${where}
          order by o.id desc`,
        params
      );
      const ids = rows.map((r) => r.id);
      const itemsByOrder = new Map<number, any[]>();
      if (ids.length) {
        const { rows: itemRows } = await pool.query(
          `select oi.order_id, oi.product_id, oi.qty, oi.price_cents, p.name
             from order_items oi join products p on p.id = oi.product_id
            where oi.order_id = any($1::int[]) order by oi.id`,
          [ids]
        );
        for (const r of itemRows) {
          if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
          itemsByOrder.get(r.order_id)!.push(r);
        }
      }
      res.json({
        orders: rows.map((r) => ({ ...r, items: itemsByOrder.get(r.id) ?? [] })),
      });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/orders/:id/pay', requireAuth, async (req, res, next) => {
    try {
      const orderId = Number(req.params.id);
      const method = req.body?.method;
      const { rows: orderRows } = await pool.query('select * from orders where id = $1', [orderId]);
      const order = orderRows[0];
      if (!order) return res.status(404).json({ error: 'order not found' });
      if (order.user_id !== auth(req)!.id) return res.status(403).json({ error: 'forbidden' });
      if (order.status !== 'pending') return res.status(409).json({ error: `order is ${order.status}` });

      const minCents = minimumPaymentCents(order.currency);
      if (order.total_cents < minCents) {
        return res.status(400).json({ error: `minimum payment is ${minCents / 100} ${order.currency}` });
      }

      if (method === 'card') {
        const cardNumber = req.body?.card_number;
        if (typeof cardNumber !== 'string' || !cardNumber.trim()) {
          return res.status(400).json({ error: 'card_number required' });
        }
        const result = chargeCard(cardNumber, order.total_cents, order.currency);
        if (!result.ok) {
          return res.status(402).json({ error: 'payment failed', code: result.code });
        }
        const { rows: updated } = await pool.query(
          `update orders set status = 'paid', paid_at = now(), payment_method = 'card', transaction_code = $2 where id = $1 returning id, status, total_cents, currency, created_at, paid_at`,
          [orderId, result.code]
        );
        return res.json({ order: updated[0], method: 'card', transaction_code: result.code, currency: order.currency });
      }

      if (method === 'paypal') {
        const paypalOrder = createPayPalOrder(orderId, order.total_cents, order.currency);
        return res.json({
          method: 'paypal',
          status: 'pending_approval',
          paypal_order_id: paypalOrder.id,
          approval_url: paypalOrder.approval_url,
          currency: paypalOrder.currency,
        });
      }

      return res.status(400).json({ error: "method must be 'card' or 'paypal'" });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/orders/:id/pay/capture', requireAuth, async (req, res, next) => {
    try {
      const orderId = Number(req.params.id);
      const paypalOrderId = req.body?.paypal_order_id;
      if (typeof paypalOrderId !== 'string' || !paypalOrderId.trim()) {
        return res.status(400).json({ error: 'paypal_order_id required' });
      }
      const { rows: orderRows } = await pool.query('select * from orders where id = $1', [orderId]);
      const order = orderRows[0];
      if (!order) return res.status(404).json({ error: 'order not found' });
      if (order.user_id !== auth(req)!.id) return res.status(403).json({ error: 'forbidden' });
      if (order.status !== 'pending') return res.status(409).json({ error: `order is ${order.status}` });

      const minCents = minimumPaymentCents(order.currency);
      if (order.total_cents < minCents) {
        return res.status(400).json({ error: `minimum payment is ${minCents / 100} ${order.currency}` });
      }

      const result = capturePayPalOrder(paypalOrderId, orderId, order.currency);
      if (!result.ok) {
        return res.status(402).json({ error: 'payment failed', code: result.code });
      }
      const { rows: updated } = await pool.query(
        `update orders set status = 'paid', paid_at = now(), payment_method = 'paypal', transaction_code = $2 where id = $1 returning id, status, total_cents, currency, created_at, paid_at`,
        [orderId, paypalOrderId]
      );
      res.json({ order: updated[0], method: 'paypal', transaction_code: paypalOrderId, currency: order.currency });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/orders/:id/deliver', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const orderId = Number(req.params.id);
      const { rows: orderRows } = await pool.query('select * from orders where id = $1', [orderId]);
      const order = orderRows[0];
      if (!order) return res.status(404).json({ error: 'order not found' });
      if (order.status !== 'paid') return res.status(409).json({ error: `order is ${order.status}` });
      const { rows: updated } = await pool.query(
        `update orders set status = 'delivered', delivered_at = now() where id = $1 returning id, status, total_cents, currency, assembly_started, created_at, paid_at, delivered_at`,
        [orderId]
      );
      res.json({ order: updated[0] });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/orders/:id/assemble', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const orderId = Number(req.params.id);
      const { rows: orderRows } = await pool.query('select * from orders where id = $1', [orderId]);
      const order = orderRows[0];
      if (!order) return res.status(404).json({ error: 'order not found' });
      if (order.assembly_started) return res.status(409).json({ error: 'assembly already started' });
      if (order.status !== 'pending' && order.status !== 'paid') {
        return res.status(409).json({ error: `order is ${order.status}` });
      }
      const { rows: updated } = await pool.query(
        `update orders set assembly_started = true where id = $1 returning id, status, total_cents, currency, assembly_started`,
        [orderId]
      );
      res.json({ order: updated[0] });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const orderId = Number(req.params.id);
      await client.query('begin');
      const { rows: orderRows } = await client.query('select * from orders where id = $1 for update', [orderId]);
      const order = orderRows[0];
      if (!order) {
        await client.query('rollback');
        return res.status(404).json({ error: 'order not found' });
      }
      const role = auth(req)!.role;
      const canCancel = role === 'admin' || order.user_id === auth(req)!.id;
      if (!canCancel) {
        await client.query('rollback');
        return res.status(403).json({ error: 'forbidden' });
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason) {
        await client.query('rollback');
        return res.status(400).json({ error: 'reason required' });
      }
      if (order.status === 'cancelled') {
        await client.query('rollback');
        return res.status(409).json({ error: 'order is cancelled' });
      }
      if (order.status === 'delivered') {
        await client.query('rollback');
        return res.status(409).json({ error: 'order is delivered' });
      }
      if (order.assembly_started) {
        await client.query('rollback');
        return res.status(409).json({ error: 'order assembly already started' });
      }

      // Возврат денег через того же провайдера, которым платили
      let refund: { ok: boolean; code: string; currency?: string; reason?: string } | null = null;
      if (order.status === 'paid') {
        if (order.payment_method === 'card') {
          refund = refundCard(order.transaction_code, order.total_cents, order.currency, reason);
        } else if (order.payment_method === 'paypal') {
          refund = refundPayPalOrder(order.transaction_code, orderId, order.currency, reason);
        } else {
          await client.query('rollback');
          return res.status(409).json({ error: 'cannot refund: unknown payment method' });
        }
        if (!refund || !refund.ok) {
          await client.query('rollback');
          return res.status(402).json({ error: 'refund failed', code: refund ? refund.code : 'invalid' });
        }
      }

      const { rows: items } = await client.query('select product_id, qty from order_items where order_id = $1', [orderId]);
      for (const item of items) {
        await client.query('update products set stock = stock + $1 where id = $2', [item.qty, item.product_id]);
      }
      const refundedAt = refund ? new Date() : null;
      await client.query(
        `update orders set status = 'cancelled', cancelled_at = now(), refunded_at = $2, refund_code = $3, cancel_reason = $4 where id = $1`,
        [orderId, refundedAt, refund ? refund.code : null, reason]
      );

      const { rows: userRows } = await client.query('select email from users where id = $1', [order.user_id]);
      const buyerEmail = userRows[0]?.email;
      if (buyerEmail) {
        const refundLine = refund
          ? `Возврат произведён: код ${refund.code}, сумма ${(order.total_cents / 100).toFixed(2)} ${order.currency}.`
          : 'Оплата не взималась, возврат не нужен.';
        await sendNotification(
          buyerEmail,
          `Заказ #${orderId} отменён`,
          `Заказ #${orderId} отменён. ${refundLine} Причина: ${reason}`,
          orderId,
          client
        );
      }

      await client.query('commit');
      res.json({
        order: {
          id: orderId,
          status: 'cancelled',
          currency: order.currency,
          cancel_reason: reason,
          refunded_at: refundedAt,
          refund_code: refund ? refund.code : null,
          refund_reason: refund ? refund.reason : null,
        },
      });
    } catch (e) {
      await client.query('rollback').catch(() => {});
      next(e);
    } finally {
      client.release();
    }
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
