import express, { Request, Response, NextFunction } from 'express';
import { pool } from './db';
import { hashPassword, verifyPassword, generateToken } from './auth';
import { chargeCard, refundCard } from './gateway';
import { refundPayPalOrder } from './paypal';
import { sendNotification } from './notify';
import { createPayPalOrder, capturePayPalOrder, getPayPalOrder } from './paypal';

const MIN_PAYMENT_CENTS: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 }; // 100 RUB / 2 USD / 2 EUR

function minimumPaymentCents(currency: string): number {
  return MIN_PAYMENT_CENTS[currency] ?? Infinity;
}

interface UserRow {
  id: number;
  email: string;
  role: 'buyer' | 'admin' | 'manager' | 'support';
  region: string;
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
    .query('select id, email, role, region, password_hash, token from users where token = $1', [token])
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
  return { id: u.id, email: u.email, role: u.role, region: u.region };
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
      const region = typeof req.body?.region === 'string' ? req.body.region.trim() : '';
      if (req.body?.region !== undefined && req.body?.region !== null && region.length === 0) {
        return res.status(400).json({ error: 'region must not be empty' });
      }
      const existing = await pool.query('select id from users where email = $1', [email]);
      if (existing.rows[0]) return res.status(409).json({ error: 'email already registered' });
      const token = generateToken();
      const { rows } = await pool.query(
        `insert into users (email, password_hash, role, region, token) values ($1, $2, 'buyer', $3, $4) returning id, email, role, region`,
        [email, hashPassword(password), region, token]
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
      const deliveryAddress = typeof req.body?.delivery_address === 'string' ? req.body.delivery_address.trim() : '';
      if (!deliveryAddress) {
        await client.query('rollback');
        return res.status(400).json({ error: 'delivery_address required' });
      }
      // регион доставки — первая часть адреса до первой запятой
      const deliveryRegion = deliveryAddress.split(',')[0].trim() || deliveryAddress;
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
        `insert into orders (user_id, status, total_cents, currency, delivery_region, discount_cents, discount_code)
          values ($1, 'pending', $2, $3, $6, $4, $5)
          returning id, status, total_cents, currency, delivery_region, discount_cents, discount_code, created_at`,
        [auth(req)!.id, total, currency, discountAmount, discountCode, deliveryRegion]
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
      const region = auth(req)!.region;
      let where = '';
      let params: any[] = [];
      if (role === 'buyer') {
        where = 'where o.user_id = $1';
        params = [auth(req)!.id];
      } else if (role === 'manager' || role === 'admin') {
        where = 'where o.delivery_region = $1';
        params = [region];
      } else if (role === 'support') {
        // поддержка видит платежи за свой регион, не читает остальные
        where = "where o.delivery_region = $1 and exists (select 1 from payments p where p.order_id = o.id and p.status = 'success')";
        params = [region];
      }
      const { rows } = await pool.query(
        `select o.id, o.user_id, o.status, o.total_cents, o.currency, o.delivery_region, o.discount_cents, o.discount_code, o.assembly_started, o.cancel_reason, o.created_at, o.paid_at, o.cancelled_at,
                (select coalesce(sum(p.amount_cents), 0) from payments p where p.order_id = o.id and p.status = 'success') as paid_cents,
                u.email as user_email
           from orders o join users u on u.id = o.user_id
          ${where}
          order by o.id desc`,
        params
      );
      const ids = rows.map((r) => r.id);
      const itemsByOrder = new Map<number, any[]>();
      const paymentsByOrder = new Map<number, any[]>();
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
        const { rows: paymentRows } = await pool.query(
          `select id, order_id, method, status, amount_cents, currency, transaction_code, created_at, refunded_at, refund_code
             from payments where order_id = any($1::int[]) order by id`,
          [ids]
        );
        for (const r of paymentRows) {
          if (!paymentsByOrder.has(r.order_id)) paymentsByOrder.set(r.order_id, []);
          paymentsByOrder.get(r.order_id)!.push(r);
        }
      }
      res.json({
        orders: rows.map((r) => ({
          ...r,
          paid_cents: Number(r.paid_cents),
          remaining_cents: Math.max(0, r.total_cents - Number(r.paid_cents)),
          items: itemsByOrder.get(r.id) ?? [],
          payments: paymentsByOrder.get(r.id) ?? [],
        })),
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

      const { rows: paidRows } = await pool.query(
        `select coalesce(sum(amount_cents), 0) as s from payments where order_id = $1 and status = 'success'`,
        [orderId]
      );
      const paidSoFar = Number(paidRows[0].s);
      const remaining = order.total_cents - paidSoFar;
      if (remaining <= 0) return res.status(409).json({ error: 'order is already paid' });

      let amount = remaining;
      if (req.body?.amount_cents !== undefined && req.body?.amount_cents !== null) {
        amount = Number(req.body.amount_cents);
        if (!Number.isInteger(amount) || amount <= 0) {
          return res.status(400).json({ error: 'amount_cents must be a positive integer' });
        }
        if (amount > remaining) {
          return res.status(400).json({ error: 'overpayment is not allowed' });
        }
      }

      if (method === 'card') {
        const cardNumber = req.body?.card_number;
        if (typeof cardNumber !== 'string' || !cardNumber.trim()) {
          return res.status(400).json({ error: 'card_number required' });
        }
        const result = chargeCard(cardNumber, amount, order.currency);
        if (!result.ok) {
          return res.status(402).json({ error: 'payment failed', code: result.code });
        }
        const client = await pool.connect();
        try {
          await client.query('begin');
          await client.query(
            `insert into payments (order_id, method, status, amount_cents, currency, transaction_code) values ($1, 'card', 'success', $2, $3, $4)`,
            [orderId, amount, order.currency, result.code]
          );
          const paidNew = paidSoFar + amount;
          let updated;
          if (paidNew >= order.total_cents) {
            const { rows } = await client.query(
              `update orders set status = 'paid', paid_at = now() where id = $1 returning id, status, total_cents, currency, paid_at, created_at`,
              [orderId]
            );
            updated = rows[0];
          } else {
            const { rows } = await client.query(
              `select id, status, total_cents, currency, paid_at, created_at from orders where id = $1`,
              [orderId]
            );
            updated = rows[0];
          }
          await client.query('commit');
          return res.json({
            order: { ...updated, paid_cents: paidNew, remaining_cents: Math.max(0, order.total_cents - paidNew) },
            method: 'card',
            payment: { method: 'card', amount_cents: amount, transaction_code: result.code, currency: order.currency },
            transaction_code: result.code,
            currency: order.currency,
          });
        } catch (e) {
          await client.query('rollback').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      }

      if (method === 'paypal') {
        const paypalOrder = createPayPalOrder(orderId, amount, order.currency);
        return res.json({
          method: 'paypal',
          status: 'pending_approval',
          paypal_order_id: paypalOrder.id,
          approval_url: paypalOrder.approval_url,
          amount_cents: amount,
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

      const { rows: paidRows } = await pool.query(
        `select coalesce(sum(amount_cents), 0) as s from payments where order_id = $1 and status = 'success'`,
        [orderId]
      );
      const paidSoFar = Number(paidRows[0].s);
      const remaining = order.total_cents - paidSoFar;
      if (remaining <= 0) return res.status(409).json({ error: 'order is already paid' });

      // проверить, что захват не переплатит, до того как шлюз захватит деньги
      const info = getPayPalOrder(paypalOrderId);
      if (!info || info.shopOrderId !== orderId || info.currency !== order.currency) {
        return res.status(402).json({ error: 'payment failed', code: 'invalid_order' });
      }
      if (info.amountCents > remaining) {
        return res.status(400).json({ error: 'overpayment is not allowed' });
      }

      const result = capturePayPalOrder(paypalOrderId, orderId, order.currency);
      if (!result.ok) {
        return res.status(402).json({ error: 'payment failed', code: result.code });
      }

      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(
          `insert into payments (order_id, method, status, amount_cents, currency, transaction_code) values ($1, 'paypal', 'success', $2, $3, $4)`,
          [orderId, info.amountCents, order.currency, paypalOrderId]
        );
        const paidNew = paidSoFar + info.amountCents;
        let updated;
        if (paidNew >= order.total_cents) {
          const { rows } = await client.query(
            `update orders set status = 'paid', paid_at = now() where id = $1 returning id, status, total_cents, currency, paid_at, created_at`,
            [orderId]
          );
          updated = rows[0];
        } else {
          const { rows } = await client.query(
            `select id, status, total_cents, currency, paid_at, created_at from orders where id = $1`,
            [orderId]
          );
          updated = rows[0];
        }
        await client.query('commit');
        return res.json({
          order: { ...updated, paid_cents: paidNew, remaining_cents: Math.max(0, order.total_cents - paidNew) },
          method: 'paypal',
          transaction_code: paypalOrderId,
          amount_cents: info.amountCents,
          currency: order.currency,
        });
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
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

  // ---------- частичные возвраты ----------
  app.post('/api/orders/:id/refund', requireAuth, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const orderId = Number(req.params.id);
      const role = auth(req)!.role;
      if (role !== 'admin' && role !== 'manager') {
        return res.status(403).json({ error: 'forbidden' });
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason) return res.status(400).json({ error: 'reason required' });

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
      if (!rawItems || rawItems.length === 0) {
        return res.status(400).json({ error: 'items required' });
      }
      const wanted = new Map<number, number>();
      for (const it of rawItems) {
        const pid = Number(it?.product_id);
        const qty = Number(it?.qty);
        if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(qty) || qty <= 0) {
          return res.status(400).json({ error: 'each item must have a positive product_id and qty' });
        }
        wanted.set(pid, (wanted.get(pid) ?? 0) + qty);
      }

      await client.query('begin');
      const { rows: orderRows } = await client.query('select * from orders where id = $1 for update', [orderId]);
      const order = orderRows[0];
      if (!order) {
        await client.query('rollback');
        return res.status(404).json({ error: 'order not found' });
      }
      if (order.delivery_region !== auth(req)!.region) {
        await client.query('rollback');
        return res.status(403).json({ error: 'forbidden' });
      }
      if (order.status === 'cancelled' || order.status === 'delivered') {
        await client.query('rollback');
        return res.status(409).json({ error: `order is ${order.status}` });
      }
      if (order.status !== 'paid') {
        await client.query('rollback');
        return res.status(400).json({ error: 'order is not paid' });
      }

      const { rows: orderedItems } = await client.query(
        'select product_id, qty, price_cents from order_items where order_id = $1',
        [orderId]
      );
      const orderedQty = new Map<number, number>();
      const orderedPrice = new Map<number, number>();
      for (const it of orderedItems) {
        orderedQty.set(it.product_id, (orderedQty.get(it.product_id) ?? 0) + it.qty);
        orderedPrice.set(it.product_id, it.price_cents);
      }
      const { rows: refundedItemRows } = await client.query(
        `select ri.product_id, sum(ri.qty) as qty
           from refund_items ri join refunds r on r.id = ri.refund_id
          where r.order_id = $1 group by ri.product_id`,
        [orderId]
      );
      const refundedQty = new Map<number, number>();
      for (const r of refundedItemRows) refundedQty.set(Number(r.product_id), Number(r.qty));

      let returnedSubtotal = 0;
      const itemsOut: { product_id: number; qty: number }[] = [];
      for (const [productId, qty] of wanted) {
        const ordered = orderedQty.get(productId);
        if (!ordered) {
          await client.query('rollback');
          return res.status(400).json({ error: `position not found in order: product ${productId}` });
        }
        const already = refundedQty.get(productId) ?? 0;
        if (already + qty > ordered) {
          await client.query('rollback');
          return res.status(400).json({ error: `cannot refund more than ordered quantity for product ${productId}` });
        }
        returnedSubtotal += qty * (orderedPrice.get(productId) ?? 0);
        itemsOut.push({ product_id: productId, qty });
      }

      // сумма возврата по возвращаемым позициям с учётом скидки заказа
      const subtotal = orderedItems.reduce((s: number, i: any) => s + i.qty * i.price_cents, 0);
      const rate = subtotal > 0 ? order.total_cents / subtotal : 1;
      const refundAmount = Math.round(returnedSubtotal * rate);
      if (refundAmount <= 0) {
        await client.query('rollback');
        return res.status(400).json({ error: 'refund amount is zero' });
      }

      const { rows: paidRows } = await client.query(
        `select coalesce(sum(amount_cents), 0) as paid, coalesce(sum(refunded_cents), 0) as refunded
           from payments where order_id = $1 and status = 'success'`,
        [orderId]
      );
      const paid = Number(paidRows[0].paid);
      const alreadyRefunded = Number(paidRows[0].refunded);
      if (alreadyRefunded + refundAmount > paid) {
        await client.query('rollback');
        return res.status(400).json({ error: 'refund exceeds the paid amount' });
      }

      // распределение возврата по платежам (по порядку)
      const { rows: payments } = await client.query(
        `select id, method, amount_cents, refunded_cents, currency, transaction_code
           from payments where order_id = $1 and status = 'success' order by id`,
        [orderId]
      );
      let left = refundAmount;
      const refundLines: { method: string; code: string; amount_cents: number }[] = [];
      for (const p of payments) {
        const balance = p.amount_cents - (p.refunded_cents ?? 0);
        if (balance <= 0) continue;
        const share = Math.min(balance, left);
        left -= share;
        let ref: { ok: boolean; code: string; currency?: string; reason?: string };
        if (p.method === 'card') {
          ref = refundCard(p.transaction_code, share, p.currency, reason);
        } else if (p.method === 'paypal') {
          ref = refundPayPalOrder(p.transaction_code, orderId, p.currency, share, reason);
        } else {
          await client.query('rollback');
          return res.status(409).json({ error: 'cannot refund: unknown payment method' });
        }
        if (!ref || !ref.ok) {
          await client.query('rollback');
          return res.status(402).json({ error: 'refund failed', code: ref ? ref.code : 'invalid' });
        }
        const newRefunded = (p.refunded_cents ?? 0) + share;
        await client.query(
          `update payments set refunded_cents = $2,
            status = case when $2 >= amount_cents then 'refunded' else status end,
            refunded_at = case when $2 >= amount_cents then now() else refunded_at end,
            refund_code = case when $2 >= amount_cents then $3 else refund_code end
            where id = $1`,
          [p.id, newRefunded, ref.code]
        );
        refundLines.push({ method: p.method, code: ref.code, amount_cents: share });
      }

      const { rows: refundRows } = await client.query(
        `insert into refunds (order_id, amount_cents, currency, reason, code)
          values ($1, $2, $3, $4, $5) returning id, amount_cents, currency, reason, code`,
        [orderId, refundAmount, order.currency, reason, refundLines[0].code]
      );
      const refund = refundRows[0];
      for (const item of itemsOut) {
        await client.query('insert into refund_items (refund_id, product_id, qty) values ($1, $2, $3)', [refund.id, item.product_id, item.qty]);
        await client.query('update products set stock = stock + $1 where id = $2', [item.qty, item.product_id]);
      }
      await client.query('commit');
      res.json({ refund: { ...refund, refunds: refundLines, items: itemsOut } });
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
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
      const isOwner = order.user_id === auth(req)!.id;
      const isRegionStaff = (role === 'admin' || role === 'manager') && order.delivery_region === auth(req)!.region;
      const canCancel = isOwner || isRegionStaff;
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

      // Возврат всех успешных платежей через того же провайдера, которым платили
      const refundedPayments: { method: string; code: string; amount_cents: number }[] = [];
      if (order.status === 'paid') {
        const { rows: successPayments } = await client.query(
          `select id, method, amount_cents, refunded_cents, currency, transaction_code from payments where order_id = $1 and status = 'success' order by id`,
          [orderId]
        );
        for (const p of successPayments) {
          const balance = p.amount_cents - (p.refunded_cents ?? 0);
          if (balance <= 0) continue;
          let refund: { ok: boolean; code: string; currency?: string; reason?: string };
          if (p.method === 'card') {
            refund = refundCard(p.transaction_code, balance, order.currency, reason);
          } else if (p.method === 'paypal') {
            refund = refundPayPalOrder(p.transaction_code, orderId, order.currency, balance, reason);
          } else {
            await client.query('rollback');
            return res.status(409).json({ error: 'cannot refund: unknown payment method' });
          }
          if (!refund || !refund.ok) {
            await client.query('rollback');
            return res.status(402).json({ error: 'refund failed', code: refund ? refund.code : 'invalid' });
          }
          await client.query(
            `update payments set status = 'refunded', refunded_at = now(), refund_code = $2, refunded_cents = amount_cents where id = $1`,
            [p.id, refund.code]
          );
          refundedPayments.push({ method: p.method, code: refund.code, amount_cents: balance });
        }
      }
      const refund = refundedPayments.length
        ? { ok: true, code: refundedPayments[0].code, reason, currency: order.currency }
        : null;

      const { rows: items } = await client.query('select product_id, qty from order_items where order_id = $1', [orderId]);
      const { rows: refundedItemRows } = await client.query(
        `select ri.product_id, sum(ri.qty) as qty
           from refund_items ri join refunds r on r.id = ri.refund_id
          where r.order_id = $1 group by ri.product_id`,
        [orderId]
      );
      const refundedQty = new Map<number, number>();
      for (const r of refundedItemRows) refundedQty.set(Number(r.product_id), Number(r.qty));
      for (const item of items) {
        const remaining = item.qty - (refundedQty.get(item.product_id) ?? 0);
        if (remaining > 0) {
          await client.query('update products set stock = stock + $1 where id = $2', [remaining, item.product_id]);
        }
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
          ? 'Возврат произведён: ' + refundedPayments.map((p) => `код ${p.code}, сумма ${(p.amount_cents / 100).toFixed(2)} ${order.currency}`).join('; ') + '.'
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
          refunds: refundedPayments,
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
