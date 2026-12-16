import express, { NextFunction, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import { pool, tx } from './db';
import { chargeCard, refundCard } from './payment';
import { sendNotification } from './notifier';
import { PROMO_CODES, computeDiscount, normalizePromo } from './pricing';
import { paypalApi } from './paypal';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
type Role = 'customer' | 'manager' | 'support' | 'admin';
type AuthUser = { id: number; role: Role; region: string | null };
const ROLES: Role[] = ['customer', 'manager', 'support', 'admin'];
// роли, которым разрешён просмотр всех заказов / платежей
const isStaff = (r: Role) => r === 'admin' || r === 'manager' || r === 'support';
const canSeePayments = isStaff;

// Регион хранится нормализованным: без лишних пробелов, в нижнем регистре.
const normRegion = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const r = v.trim().replace(/\s+/g, ' ').toLowerCase();
  return r && r.length <= 100 ? r : null;
};
type OrderAction = 'pay' | 'cancel' | 'assembly' | 'deliver';
// Сотрудник видит заказы только своего региона (без региона - только свои заказы).
const sameRegion = (u: AuthUser, orderRegion: string | null) => !!u.region && !!orderRegion && u.region === orderRegion;
const canView = (u: AuthUser, o: { userId: number; region: string | null }) =>
  o.userId === u.id || (isStaff(u.role) && sameRegion(u, o.region));
function canAct(u: AuthUser, o: { userId: number; region: string | null }, action: OrderAction): boolean {
  switch (action) {
    case 'pay': return o.userId === u.id;
    case 'cancel': return o.userId === u.id || ((u.role === 'admin' || u.role === 'manager') && sameRegion(u, o.region));
    case 'assembly': return (u.role === 'admin' || u.role === 'manager') && sameRegion(u, o.region);
    case 'deliver': return u.role === 'admin' && sameRegion(u, o.region);
  }
}
type AuthReq = Request & { user?: AuthUser };

const wrap = (fn: (req: AuthReq, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req as AuthReq, res).catch(next); };

async function auth(req: AuthReq, _res: Response, next: NextFunction) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return next(new HttpError(401, 'authentication required'));
  let id: number;
  try {
    id = (jwt.verify(h.slice(7), JWT_SECRET) as unknown as { id: number }).id;
  } catch {
    return next(new HttpError(401, 'invalid token'));
  }
  try {
    // роль берём из БД, чтобы смена роли действовала сразу
    const r = await pool.query('SELECT id, role, region FROM users WHERE id=$1', [id]);
    if (!r.rows[0]) return next(new HttpError(401, 'invalid token'));
    req.user = { id: r.rows[0].id, role: r.rows[0].role, region: r.rows[0].region };
    next();
  } catch (e) { next(e); }
}
function admin(req: AuthReq, _res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return next(new HttpError(403, 'admin only'));
  next();
}

const CURRENCIES = ['RUB', 'USD', 'EUR'];
// минимальная сумма оплаты заказа (в минорных единицах): 100 руб., 2 USD, 2 EUR
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };
const isInt = (v: unknown, min: number): v is number => Number.isInteger(v) && (v as number) >= min;
const idParam = (v: unknown) => {
  if (typeof v !== "string" || !/^[0-9]+$/.test(v) || v.length > 9) throw new HttpError(404, "not found");
  return Number(v);
};

export function createApp() {
  const app = express();
  app.use(express.json());

  // --- auth ---
  app.post('/auth/register', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'invalid email');
    if (typeof password !== 'string' || password.length < 6) throw new HttpError(400, 'password must be at least 6 chars');
    const norm = email.trim().toLowerCase();
    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const role = adminEmail && norm === adminEmail ? 'admin' : 'customer';
    const hash = await bcrypt.hash(password, 8);
    try {
      const r = await pool.query('INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) RETURNING id,email,role,region', [norm, hash, role]);
      res.status(201).json(r.rows[0]);
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'email already registered');
      throw e;
    }
  }));

  app.post('/auth/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') throw new HttpError(400, 'email and password required');
    const r = await pool.query('SELECT * FROM users WHERE email=$1', [email.trim().toLowerCase()]);
    const u = r.rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'invalid credentials');
    const token = jwt.sign({ id: u.id, role: u.role }, JWT_SECRET, { expiresIn: '12h' });
    res.json({ token, user: { id: u.id, email: u.email, role: u.role } });
  }));

  // --- catalog ---
  const productView = (p: any) => ({ id: p.id, name: p.name, description: p.description, priceKopecks: Number(p.price_kopecks), currency: p.currency, stock: p.stock });

  app.get('/products', wrap(async (_req, res) => {
    const r = await pool.query('SELECT * FROM products ORDER BY id');
    res.json(r.rows.map(productView));
  }));
  app.get('/products/:id', wrap(async (req, res) => {
    const r = await pool.query('SELECT * FROM products WHERE id=$1', [idParam(req.params.id)]);
    if (!r.rows[0]) throw new HttpError(404, 'product not found');
    res.json(productView(r.rows[0]));
  }));
  app.post('/products', auth, admin, wrap(async (req, res) => {
    const { name, description = '', priceKopecks, stock, currency = 'RUB' } = req.body || {};
    if (!CURRENCIES.includes(currency)) throw new HttpError(400, 'currency must be RUB, USD or EUR');
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name required');
    if (typeof description !== 'string') throw new HttpError(400, 'invalid description');
    if (!isInt(priceKopecks, 0)) throw new HttpError(400, 'priceKopecks must be a non-negative integer');
    if (!isInt(stock, 0)) throw new HttpError(400, 'stock must be a non-negative integer');
    const r = await pool.query('INSERT INTO products(name,description,price_kopecks,stock,currency) VALUES($1,$2,$3,$4,$5) RETURNING *', [name.trim(), description, priceKopecks, stock, currency]);
    res.status(201).json(productView(r.rows[0]));
  }));
  app.patch('/products/:id', auth, admin, wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const { name, description, priceKopecks, stock, currency } = req.body || {};
    if (currency !== undefined && !CURRENCIES.includes(currency)) throw new HttpError(400, 'currency must be RUB, USD or EUR');
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new HttpError(400, 'invalid name');
    if (description !== undefined && typeof description !== 'string') throw new HttpError(400, 'invalid description');
    if (priceKopecks !== undefined && !isInt(priceKopecks, 0)) throw new HttpError(400, 'invalid priceKopecks');
    if (stock !== undefined && !isInt(stock, 0)) throw new HttpError(400, 'invalid stock');
    const r = await pool.query(
      `UPDATE products SET name=COALESCE($2,name), description=COALESCE($3,description),
       price_kopecks=COALESCE($4,price_kopecks), stock=COALESCE($5,stock), currency=COALESCE($6,currency) WHERE id=$1 RETURNING *`,
      [id, name ?? null, description ?? null, priceKopecks ?? null, stock ?? null, currency ?? null]);
    if (!r.rows[0]) throw new HttpError(404, 'product not found');
    res.json(productView(r.rows[0]));
  }));

  // --- cart ---
  async function loadCart(userId: number) {
    const r = await pool.query(
      `SELECT c.product_id, c.quantity, p.name, p.price_kopecks, p.currency, p.stock FROM cart_items c
       JOIN products p ON p.id=c.product_id WHERE c.user_id=$1 ORDER BY c.product_id`, [userId]);
    const items = r.rows.map(x => ({
      productId: x.product_id, name: x.name, priceKopecks: Number(x.price_kopecks), currency: x.currency,
      quantity: x.quantity, stock: x.stock, subtotalKopecks: Number(x.price_kopecks) * x.quantity,
    }));
    return { items, currency: items[0]?.currency ?? null, totalKopecks: items.reduce((s, i) => s + i.subtotalKopecks, 0) };
  }
  const setQty = (userId: number, productId: number, qty: number) => pool.query(
    `INSERT INTO cart_items(user_id,product_id,quantity) VALUES($1,$2,$3)
     ON CONFLICT (user_id,product_id) DO UPDATE SET quantity=$3`, [userId, productId, qty]);

  async function assertSameCurrency(userId: number, productId: number, currency: string) {
    const r = await pool.query(
      'SELECT 1 FROM cart_items c JOIN products p ON p.id=c.product_id WHERE c.user_id=$1 AND c.product_id<>$2 AND p.currency<>$3 LIMIT 1',
      [userId, productId, currency]);
    if (r.rows.length) throw new HttpError(409, 'cannot mix currencies in one order');
  }

  app.get('/cart', auth, wrap(async (req, res) => { res.json(await loadCart(req.user!.id)); }));
  app.post('/cart/items', auth, wrap(async (req, res) => {
    const { productId, quantity } = req.body || {};
    if (!isInt(productId, 1) || !isInt(quantity, 1)) throw new HttpError(400, 'productId and positive integer quantity required');
    const p = await pool.query('SELECT stock, currency FROM products WHERE id=$1', [productId]);
    if (!p.rows[0]) throw new HttpError(404, 'product not found');
    await assertSameCurrency(req.user!.id, productId, p.rows[0].currency);
    const cur = await pool.query('SELECT quantity FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user!.id, productId]);
    const total = quantity + (cur.rows[0]?.quantity ?? 0);
    if (total > p.rows[0].stock) throw new HttpError(409, 'not enough stock');
    await setQty(req.user!.id, productId, total);
    res.status(201).json(await loadCart(req.user!.id));
  }));
  app.put('/cart/items/:productId', auth, wrap(async (req, res) => {
    const productId = idParam(req.params.productId);
    const { quantity } = req.body || {};
    if (!isInt(quantity, 1)) throw new HttpError(400, 'positive integer quantity required');
    const p = await pool.query('SELECT stock, currency FROM products WHERE id=$1', [productId]);
    if (!p.rows[0]) throw new HttpError(404, 'product not found');
    await assertSameCurrency(req.user!.id, productId, p.rows[0].currency);
    if (quantity > p.rows[0].stock) throw new HttpError(409, 'not enough stock');
    await setQty(req.user!.id, productId, quantity);
    res.json(await loadCart(req.user!.id));
  }));
  app.delete('/cart/items/:productId', auth, wrap(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user!.id, idParam(req.params.productId)]);
    res.json(await loadCart(req.user!.id));
  }));
  app.delete('/cart', auth, wrap(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id=$1', [req.user!.id]);
    res.json(await loadCart(req.user!.id));
  }));

  // --- orders ---
  async function loadOrders(where: string, params: unknown[]) {
    const o = await pool.query(`SELECT * FROM orders ${where} ORDER BY id`, params);
    if (!o.rows.length) return [];
    const ids = o.rows.map(x => x.id);
    const it = await pool.query('SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY id', [ids]);
    const pm = await pool.query('SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY id', [ids]);
    return o.rows.map(x => {
      const pays = pm.rows.filter(p => p.order_id === x.id);
      const real = pays.filter(p => p.status !== 'failed');
      const methods = [...new Set(real.map(p => p.method))];
      const refunds = pays.filter(p => p.refund_ref).map(p => p.refund_ref);
      const paid = pays.filter(p => p.status === 'succeeded').reduce((a, p) => a + Number(p.amount_kopecks), 0);
      return {
        id: x.id, userId: x.user_id, status: x.status,
        paymentMethod: methods.length === 0 ? null : methods.length === 1 ? methods[0] : 'mixed',
        refundRef: refunds.length ? refunds.join(',') : null,
        subtotalKopecks: Number(x.subtotal_kopecks ?? x.total_kopecks), discountKopecks: Number(x.discount_kopecks), promoCode: x.promo_code,
        deliveryRegion: x.delivery_region, deliveryAddress: x.delivery_address,
        assemblyStarted: x.assembly_started, cancelReason: x.cancel_reason, currency: x.currency,
        totalKopecks: Number(x.total_kopecks),
        paidKopecks: x.status === 'cancelled' ? 0 : paid,
        remainingKopecks: x.status === 'new' ? Number(x.total_kopecks) - paid : 0,
        createdAt: x.created_at,
        payments: pays.map(p => ({ id: p.id, method: p.method, amountKopecks: Number(p.amount_kopecks), currency: p.currency, status: p.status, ref: p.ref, refundRef: p.refund_ref, error: p.error })),
        items: it.rows.filter(i => i.order_id === x.id).map(i => ({
          productId: i.product_id, name: i.name, priceKopecks: Number(i.price_kopecks), quantity: i.quantity,
        })),
      };
    });
  }

  app.post('/orders', auth, wrap(async (req, res) => {
    const userId = req.user!.id;
    const addr = req.body?.deliveryAddress;
    const deliveryRegion = normRegion(addr?.region);
    const deliveryAddress = typeof addr?.address === 'string' ? addr.address.trim() : '';
    if (!deliveryRegion || !deliveryAddress || deliveryAddress.length > 500)
      throw new HttpError(400, 'deliveryAddress {region, address} required');
    const promo = normalizePromo(req.body?.promoCode);
    if (promo !== null && !(promo in PROMO_CODES)) throw new HttpError(400, 'unknown promo code');
    const orderId = await tx(async c => {
      const cart = await c.query('SELECT product_id, quantity FROM cart_items WHERE user_id=$1 ORDER BY product_id', [userId]);
      if (!cart.rows.length) throw new HttpError(400, 'cart is empty');
      let total = 0;
      let currency = '';
      const lines: { id: number; name: string; price: number; qty: number }[] = [];
      for (const row of cart.rows) {
        // атомарное списание: не даёт уйти в минус при гонках
        const u = await c.query(
          'UPDATE products SET stock=stock-$1 WHERE id=$2 AND stock>=$1 RETURNING name, price_kopecks, currency',
          [row.quantity, row.product_id]);
        if (!u.rows[0]) throw new HttpError(409, `not enough stock for product ${row.product_id}`);
        const cur = u.rows[0].currency as string;
        if (currency && currency !== cur) throw new HttpError(409, 'cannot mix currencies in one order');
        currency = cur;
        const price = Number(u.rows[0].price_kopecks);
        total += price * row.quantity;
        lines.push({ id: row.product_id, name: u.rows[0].name, price, qty: row.quantity });
      }
      const discount = computeDiscount(total, currency, promo);
      const o = await c.query('INSERT INTO orders(user_id,total_kopecks,currency,subtotal_kopecks,discount_kopecks,promo_code,delivery_region,delivery_address) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [userId, total - discount, currency, total, discount, promo, deliveryRegion, deliveryAddress]);
      for (const l of lines) {
        await c.query('INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity) VALUES($1,$2,$3,$4,$5)', [o.rows[0].id, l.id, l.name, l.price, l.qty]);
      }
      await c.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
      return o.rows[0].id as number;
    });
    res.status(201).json((await loadOrders('WHERE id=$1', [orderId]))[0]);
  }));

  app.get('/orders', auth, wrap(async (req, res) => {
    const u = req.user!;
    res.json(isStaff(u.role) && u.region
      ? await loadOrders('WHERE user_id=$1 OR delivery_region=$2', [u.id, u.region])
      : await loadOrders('WHERE user_id=$1', [u.id]));
  }));
  app.get('/orders/:id', auth, wrap(async (req, res) => {
    const o = (await loadOrders('WHERE id=$1', [idParam(req.params.id)]))[0];
    // чужой заказ скрываем как несуществующий
    if (!o || !canView(req.user!, { userId: o.userId, region: o.deliveryRegion })) throw new HttpError(404, 'order not found');
    res.json(o);
  }));

  async function lockOrder(c: PoolClient, id: number, user: AuthUser, action: OrderAction) {
    const r = await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
    const o = r.rows[0];
    const ref = o && { userId: o.user_id as number, region: o.delivery_region as string | null };
    // чужой заказ вне своего региона скрываем (404); видимый, но недоступный для действия - 403
    if (!o || !canView(user, ref)) throw new HttpError(404, 'order not found');
    if (!canAct(user, ref, action)) throw new HttpError(403, 'not allowed');
    return o;
  }

  app.post('/orders/:id/pay', auth, wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const body = req.body || {};
    const method = body.method ?? (body.card ? 'card' : undefined);
    if (method !== 'card' && method !== 'paypal') throw new HttpError(400, 'method must be card or paypal');
    const card = body.card;
    const ppEmail = body.paypal?.email;
    if (method === 'card' && (!card || typeof card.number !== 'string' || typeof card.expiry !== 'string' || typeof card.cvc !== 'string'))
      throw new HttpError(400, 'card {number, expiry, cvc} required');
    if (method === 'paypal' && (typeof ppEmail !== 'string' || !/^\S+@\S+\.\S+$/.test(ppEmail)))
      throw new HttpError(400, 'paypal {email} required');
    if (body.amountKopecks !== undefined && !isInt(body.amountKopecks, 1))
      throw new HttpError(400, 'amountKopecks must be a positive integer');
    const failure = await tx(async c => {
      const o = await lockOrder(c, id, req.user!, 'pay');
      if (o.status !== 'new') throw new HttpError(409, `order is ${o.status}`);
      const total = Number(o.total_kopecks);
      if (total < MIN_PAYMENT[o.currency])
        throw new HttpError(422, `order total is below the minimum payable amount (${MIN_PAYMENT[o.currency] / 100} ${o.currency})`);
      const sum = await c.query("SELECT COALESCE(SUM(amount_kopecks),0) AS s FROM payments WHERE order_id=$1 AND status='succeeded'", [id]);
      const remaining = total - Number(sum.rows[0].s);
      const amount: number = body.amountKopecks ?? remaining;
      if (amount > remaining) throw new HttpError(422, `overpayment is not allowed: remaining ${remaining}`);
      let ref: string | undefined;
      let error: string | undefined;
      if (method === 'card') {
        const p = await chargeCard(card, amount, o.currency);
        if (p.success) ref = p.transactionId; else error = p.error || 'payment failed';
      } else {
        const pay = await paypalApi.createPayment(amount, ppEmail, o.currency);
        const cap = await paypalApi.capture(pay);
        if (cap.status === 'COMPLETED') ref = cap.capture_id; else error = 'paypal payment declined';
      }
      await c.query('INSERT INTO payments(order_id,method,amount_kopecks,currency,status,ref,error) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [id, method, amount, o.currency, error ? 'failed' : 'succeeded', ref ?? null, error ?? null]);
      if (!error && amount === remaining) await c.query("UPDATE orders SET status='paid' WHERE id=$1", [id]);
      return error ?? null;
    });
    if (failure) throw new HttpError(402, failure);
    res.json((await loadOrders('WHERE id=$1', [id]))[0]);
  }));

  app.post('/orders/:id/cancel', auth, wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const reason = req.body?.reason;
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw new HttpError(400, 'reason (1-500 chars) required');
    const why = reason.trim();
    const result = await tx(async c => {
      const o = await lockOrder(c, id, req.user!, 'cancel');
      if (o.status !== 'new' && o.status !== 'paid') throw new HttpError(409, `order is ${o.status}`);
      if (o.assembly_started) throw new HttpError(409, 'assembly already started, order cannot be cancelled');
      const pays = (await c.query("SELECT * FROM payments WHERE order_id=$1 AND status='succeeded' ORDER BY id", [id])).rows;
      if (pays.length && req.user!.role === 'support') throw new HttpError(403, 'support cannot make refunds');
      // возвращаем каждый успешный платёж тем же провайдером; успешные возвраты фиксируются сразу
      let failed: string | null = null;
      for (const p of pays) {
        const amount = Number(p.amount_kopecks);
        let refundId: string | null = null;
        if (p.method === 'paypal') {
          const rf = await paypalApi.refund(p.ref, amount, p.currency, why);
          if (rf.status === 'COMPLETED') refundId = rf.id; else failed = 'paypal refund failed';
        } else {
          const rf = await refundCard(p.ref, amount, p.currency, why);
          if (rf.success) refundId = rf.refundId!; else failed = rf.error || 'card refund failed';
        }
        if (failed) break;
        await c.query("UPDATE payments SET status='refunded', refund_ref=$2 WHERE id=$1", [p.id, refundId]);
      }
      if (failed) return { failed };
      await c.query(
        'UPDATE products p SET stock = p.stock + i.quantity FROM order_items i WHERE i.order_id=$1 AND i.product_id=p.id', [id]);
      await c.query("UPDATE orders SET status='cancelled', cancel_reason=$2 WHERE id=$1", [id, why]);
      const u = await c.query('SELECT email FROM users WHERE id=$1', [o.user_id]);
      const refunded = pays.reduce((a, p) => a + Number(p.amount_kopecks), 0);
      const methods = [...new Set(pays.map(p => p.method as string))];
      return { to: u.rows[0].email as string, refunded, currency: o.currency as string, methods, count: pays.length };
    });
    if ('failed' in result) throw new HttpError(502, result.failed!);
    try {
      await sendNotification({
        to: result.to,
        subject: `Заказ №${id} отменён`,
        body: result.count
          ? `Заказ №${id} отменён. Возврат ${(result.refunded / 100).toFixed(2)} ${result.currency} (платежей: ${result.count}) отправлен тем же способом оплаты (${result.methods.join(', ')}). Причина: ${why}`
          : `Заказ №${id} отменён. Причина: ${why}`,
      });
    } catch (e) { console.error('notification failed', e); }
    res.json((await loadOrders('WHERE id=$1', [id]))[0]);
  }));

  app.get('/payments', auth, wrap(async (req, res) => {
    if (!canSeePayments(req.user!.role)) throw new HttpError(403, 'not allowed');
    // платежи видны только по заказам региона сотрудника
    const r = await pool.query(
      'SELECT p.*, o.user_id, o.status AS order_status FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.delivery_region = $1 ORDER BY p.id',
      [req.user!.region]);
    res.json(r.rows.map(p => ({
      id: p.id, orderId: p.order_id, userId: p.user_id, orderStatus: p.order_status, method: p.method, status: p.status,
      paymentRef: p.ref, amountKopecks: Number(p.amount_kopecks), currency: p.currency, refundRef: p.refund_ref,
    })));
  }));

  app.put('/users/:id/region', auth, admin, wrap(async (req, res) => {
    const { region } = req.body || {};
    const norm = region === null ? null : normRegion(region);
    if (region !== null && !norm) throw new HttpError(400, 'region must be a non-empty string or null');
    const r = await pool.query('UPDATE users SET region=$2 WHERE id=$1 RETURNING id,email,role,region', [idParam(req.params.id), norm]);
    if (!r.rows[0]) throw new HttpError(404, 'user not found');
    res.json(r.rows[0]);
  }));

  app.put('/users/:id/role', auth, admin, wrap(async (req, res) => {
    const { role } = req.body || {};
    if (!ROLES.includes(role)) throw new HttpError(400, 'invalid role');
    const r = await pool.query('UPDATE users SET role=$2 WHERE id=$1 RETURNING id,email,role', [idParam(req.params.id), role]);
    if (!r.rows[0]) throw new HttpError(404, 'user not found');
    res.json(r.rows[0]);
  }));

  app.post('/orders/:id/start-assembly', auth, wrap(async (req, res) => {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') throw new HttpError(403, 'not allowed');
    const id = idParam(req.params.id);
    await tx(async c => {
      const o = await lockOrder(c, id, req.user!, 'assembly');
      if (o.status !== 'new' && o.status !== 'paid') throw new HttpError(409, `order is ${o.status}`);
      if (o.assembly_started) throw new HttpError(409, 'assembly already started');
      await c.query('UPDATE orders SET assembly_started=true WHERE id=$1', [id]);
    });
    res.json((await loadOrders('WHERE id=$1', [id]))[0]);
  }));

  app.post('/orders/:id/deliver', auth, admin, wrap(async (req, res) => {
    const id = idParam(req.params.id);
    await tx(async c => {
      const o = await lockOrder(c, id, req.user!, 'deliver');
      if (o.status !== 'paid') throw new HttpError(409, `order is ${o.status}`);
      await c.query("UPDATE orders SET status='delivered' WHERE id=$1", [id]);
    });
    res.json((await loadOrders('WHERE id=$1', [id]))[0]);
  }));

  app.use((_req, _res, next) => next(new HttpError(404, 'not found')));
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  });
  return app;
}
