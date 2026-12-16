import express, { NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { authenticate, requirePermission, signToken } from './auth';
import { isRole, permissionsOf, ROLES } from './permissions';
import * as staff from './staff';
import { CURRENCIES, Currency, DEFAULT_CURRENCY, isCurrency } from './currency';
import { badRequest, HttpError } from './errors';
import { Notifier, StubNotifier } from './notifier';
import { parseCard, PaymentGateway, StubPaymentGateway } from './payment';
import { PayPalClient, StubPayPalClient } from './paypal';
import { parseRegion, parseShippingAddress } from './regions';
import * as returns from './returns';
import * as svc from './service';

export interface AppDeps {
  pool: Pool;
  jwtSecret: string;
  /** Card payment gateway (stub by default). */
  paymentGateway?: PaymentGateway;
  /** PayPal client (stub by default). */
  paypalClient?: PayPalClient;
  /** Public base URL of this service, used for the stub PayPal approval page. */
  publicBaseUrl?: string;
  /** Customer notifications (stub by default). */
  notifier?: Notifier;
}

function currencyField(v: unknown): Currency {
  if (!isCurrency(v)) throw badRequest(`currency must be one of: ${CURRENCIES.join(', ')}`);
  return v;
}

function optionalUrl(v: unknown, field: string): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^https?:\/\/\S+$/.test(v) || v.length > 2000) {
    throw badRequest(`${field} must be an http(s) URL`);
  }
  return v;
}

/* ------------------------------- validation ------------------------------- */

function body(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
}

function str(v: unknown, field: string, opts: { min?: number; max?: number } = {}): string {
  if (typeof v !== 'string') throw badRequest(`${field} must be a string`);
  const s = v.trim();
  if (s.length < (opts.min ?? 1)) throw badRequest(`${field} is too short`);
  if (s.length > (opts.max ?? 1000)) throw badRequest(`${field} is too long`);
  return s;
}

function int(v: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw badRequest(`${field} must be an integer between ${min} and ${max}`);
  }
  return v;
}

function idParam(req: Request, name = 'id'): number {
  const raw = req.params[name];
  const n = Number(raw);
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(n) || n <= 0) throw badRequest(`Invalid ${name}`);
  return n;
}

const MAX_STOCK = 2_147_483_647;
const MAX_PRICE = 1_000_000_000_00; // 1 billion rubles in kopecks

/* ---------------------------------- app ----------------------------------- */

export function createApp({
  pool,
  jwtSecret,
  paymentGateway = new StubPaymentGateway(),
  publicBaseUrl = 'http://localhost:3000',
  paypalClient = new StubPayPalClient(publicBaseUrl),
  notifier = new StubNotifier(),
}: AppDeps) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // Role and region are re-read from the DB on each request so changes apply immediately.
  const auth = authenticate(jwtSecret, (id) => staff.getUserAccess(pool, id));
  const shopper = requirePermission('shop');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  /* auth */
  app.post('/auth/register', async (req, res) => {
    const b = body(req);
    const email = str(b.email, 'email', { max: 254 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('email is invalid');
    const password = str(b.password, 'password', { min: 8, max: 72 });
    // Optional home region of the buyer (the order region always comes from the shipping address).
    const region = b.region === undefined || b.region === null ? null : parseRegion(b.region);
    const user = await svc.createUser(pool, email, password, 'customer', region);
    res.status(201).json({ user, token: signToken(user, jwtSecret) });
  });

  app.post('/auth/login', async (req, res) => {
    const b = body(req);
    const email = str(b.email, 'email', { max: 254 });
    const password = str(b.password, 'password', { max: 72 });
    const user = await svc.verifyCredentials(pool, email, password);
    res.json({ user, token: signToken(user, jwtSecret) });
  });

  app.get('/auth/me', auth, (req, res) => {
    res.json({ user: req.user, permissions: permissionsOf(req.user!.role) });
  });

  /* users & roles (admin) */
  app.get('/users', auth, requirePermission('users:manage'), async (_req, res) => {
    res.json({ users: await staff.listUsers(pool) });
  });

  app.put('/users/:id/role', auth, requirePermission('users:manage'), async (req, res) => {
    const role = body(req).role;
    if (!isRole(role)) throw badRequest(`role must be one of: ${ROLES.join(', ')}`);
    res.json({ user: await staff.setUserRole(pool, req.user!, idParam(req), role) });
  });

  app.put('/users/:id/region', auth, requirePermission('users:manage'), async (req, res) => {
    const region = body(req).region;
    res.json({ user: await staff.setUserRegion(pool, req.user!, idParam(req), region === null ? null : parseRegion(region)) });
  });

  /* payments (support, admin) — only for orders of the staff member's region */
  app.get('/payments', auth, requirePermission('payments:read'), async (req, res) => {
    const orderId = req.query.orderId === undefined ? undefined : Number(req.query.orderId);
    if (orderId !== undefined && (!Number.isSafeInteger(orderId) || orderId <= 0)) throw badRequest('Invalid orderId');
    const status = staff.parsePaymentStatus(req.query.status);
    res.json({ payments: await staff.listPayments(pool, req.user!, { orderId, status }) });
  });

  /* catalog */
  app.get('/products', async (_req, res) => {
    res.json({ products: await svc.listProducts(pool) });
  });

  app.get('/products/:id', async (req, res) => {
    res.json({ product: await svc.getProduct(pool, idParam(req)) });
  });

  app.post('/products', auth, requirePermission('products:manage'), async (req, res) => {
    const b = body(req);
    const product = await svc.createProduct(pool, {
      name: str(b.name, 'name', { max: 200 }),
      description: b.description === undefined ? '' : str(b.description, 'description', { min: 0, max: 5000 }),
      priceKopecks: int(b.priceKopecks, 'priceKopecks', 0, MAX_PRICE),
      currency: b.currency === undefined ? DEFAULT_CURRENCY : currencyField(b.currency),
      stock: int(b.stock, 'stock', 0, MAX_STOCK),
    });
    res.status(201).json({ product });
  });

  app.patch('/products/:id', auth, requirePermission('products:manage'), async (req, res) => {
    const b = body(req);
    const product = await svc.updateProduct(pool, idParam(req), {
      name: b.name === undefined ? undefined : str(b.name, 'name', { max: 200 }),
      description: b.description === undefined ? undefined : str(b.description, 'description', { min: 0, max: 5000 }),
      priceKopecks: b.priceKopecks === undefined ? undefined : int(b.priceKopecks, 'priceKopecks', 0, MAX_PRICE),
      currency: b.currency === undefined ? undefined : currencyField(b.currency),
      stock: b.stock === undefined ? undefined : int(b.stock, 'stock', 0, MAX_STOCK),
    });
    res.json({ product });
  });

  /* cart (customers only) */
  app.get('/cart', auth, shopper, async (req, res) => {
    res.json(await svc.getCart(pool, req.user!.id));
  });

  app.post('/cart/items', auth, shopper, async (req, res) => {
    const b = body(req);
    const productId = int(b.productId, 'productId', 1);
    const quantity = b.quantity === undefined ? 1 : int(b.quantity, 'quantity', 1, MAX_STOCK);
    res.json(await svc.addToCart(pool, req.user!.id, productId, quantity));
  });

  app.put('/cart/items/:productId', auth, shopper, async (req, res) => {
    const quantity = int(body(req).quantity, 'quantity', 0, MAX_STOCK);
    res.json(await svc.setCartQuantity(pool, req.user!.id, idParam(req, 'productId'), quantity));
  });

  app.delete('/cart/items/:productId', auth, shopper, async (req, res) => {
    res.json(await svc.removeFromCart(pool, req.user!.id, idParam(req, 'productId')));
  });

  app.delete('/cart', auth, shopper, async (req, res) => {
    res.json(await svc.clearCart(pool, req.user!.id));
  });

  /* orders */
  app.post('/orders', auth, shopper, async (req, res) => {
    // Shipping address (required: its region becomes the order's region) and optional promo code.
    const shippingAddress = parseShippingAddress(body(req).shippingAddress);
    const promo = body(req).promoCode;
    const promoCode = promo === undefined || promo === null ? undefined : str(promo, 'promoCode', { max: 50 });
    res.status(201).json({ order: await svc.checkout(pool, req.user!.id, shippingAddress, promoCode) });
  });

  app.get('/orders', auth, async (req, res) => {
    res.json({ orders: await svc.listOrders(pool, req.user!) });
  });

  app.get('/orders/:id', auth, async (req, res) => {
    res.json({ order: await svc.getOrder(pool, req.user!, idParam(req)) });
  });

  app.get('/orders/:id/payments', auth, async (req, res) => {
    res.json({ payments: await staff.getOrderPayments(pool, req.user!, idParam(req)) });
  });

  /**
   * Pays an order with the method chosen by the buyer:
   *  - { method: "card", cardNumber, expMonth, expYear, cvc } — charged immediately;
   *  - { method: "paypal", returnUrl?, cancelUrl? } — returns an approveUrl; after the buyer
   *    approves on PayPal, call POST /orders/:id/pay/paypal/capture.
   */
  app.post('/orders/:id/pay', auth, async (req, res) => {
    const b = body(req);
    const orderId = idParam(req);
    // Partial payment: optional amount (minor units); defaults to the remaining balance.
    const amount = b.amountKopecks === undefined ? undefined : int(b.amountKopecks, 'amountKopecks', 1, MAX_PRICE);
    if (b.method === 'card') {
      const card = parseCard(b);
      if (typeof card === 'string') throw badRequest(card);
      res.json({ order: await svc.payOrderByCard(pool, paymentGateway, req.user!, orderId, card, amount) });
      return;
    }
    if (b.method === 'paypal') {
      const urls = { returnUrl: optionalUrl(b.returnUrl, 'returnUrl'), cancelUrl: optionalUrl(b.cancelUrl, 'cancelUrl') };
      const checkout = await svc.startPayPalPayment(pool, paypalClient, req.user!, orderId, urls, amount);
      res.status(202).json({ payment: { method: 'paypal', ...checkout } });
      return;
    }
    throw badRequest('method must be one of: card, paypal');
  });

  app.post('/orders/:id/pay/paypal/capture', auth, async (req, res) => {
    const paypalOrderId = str(body(req).paypalOrderId, 'paypalOrderId', { max: 64 });
    res.json({ order: await svc.capturePayPalPayment(pool, paypalClient, req.user!, idParam(req), paypalOrderId) });
  });

  /* Stub of PayPal's buyer approval page (only when the PayPal stub is in use). */
  if (paypalClient instanceof StubPayPalClient) {
    const stub = paypalClient;
    app.get('/paypal-stub/checkout/:paypalOrderId', (req, res) => {
      const id = String(req.params.paypalOrderId);
      const order = stub.getOrder(id);
      if (!order) throw badRequest('Unknown PayPal order');
      const decision = String(req.query.decision ?? 'approve');
      const ctx = order.request.application_context ?? {};
      if (decision === 'cancel') {
        if (ctx.cancel_url) return res.redirect(303, ctx.cancel_url);
        return res.json({ paypalOrderId: id, status: order.status });
      }
      if (decision !== 'approve' && decision !== 'decline') throw badRequest('decision must be approve, decline or cancel');
      stub.approve(id, { fundingDeclined: decision === 'decline' });
      if (ctx.return_url) {
        const url = new URL(ctx.return_url);
        url.searchParams.set('token', id);
        return res.redirect(303, url.toString());
      }
      res.json({ paypalOrderId: id, status: stub.getOrder(id)!.status });
    });
  }

  /** Cancels a not-yet-delivered order; a paid order is refunded via the provider it was paid with. */
  app.post('/orders/:id/cancel', auth, async (req, res) => {
    const orderId = idParam(req);
    const reason = str(body(req).reason, 'reason', { min: 3, max: 500 });
    const providers = { cardGateway: paymentGateway, paypal: paypalClient };
    res.json(await svc.cancelOrder(pool, providers, notifier, req.user!, orderId, reason));
  });

  /*
   * Partial refunds (manager/admin of the order's region): return some items of a paid or
   * delivered order without cancelling it. Body: {items: [{productId, quantity}], reason}.
   */
  app.post('/orders/:id/returns', auth, requirePermission('orders:refund'), async (req, res) => {
    const orderId = idParam(req);
    const b = body(req);
    if (!Array.isArray(b.items)) throw badRequest('items must be a non-empty array of {productId, quantity}');
    if (b.items.length > 1000) throw badRequest('Too many items');
    const items = b.items.map((it: unknown, i: number) => {
      const o = it && typeof it === 'object' ? (it as Record<string, unknown>) : {};
      return {
        productId: int(o.productId, `items[${i}].productId`, 1),
        quantity: int(o.quantity, `items[${i}].quantity`, 1, MAX_STOCK),
      };
    });
    const reason = str(b.reason, 'reason', { min: 3, max: 500 });
    const providers = { cardGateway: paymentGateway, paypal: paypalClient };
    res.status(201).json(await returns.createReturn(pool, providers, notifier, req.user!, orderId, items, reason));
  });

  /** Retries the money transfer of a return whose refund failed. */
  app.post('/orders/:id/returns/:returnId/retry', auth, requirePermission('orders:refund'), async (req, res) => {
    const providers = { cardGateway: paymentGateway, paypal: paypalClient };
    res.json(
      await returns.retryReturn(pool, providers, notifier, req.user!, idParam(req), idParam(req, 'returnId')),
    );
  });

  app.get('/orders/:id/returns', auth, async (req, res) => {
    res.json({ returns: await returns.listReturns(pool, req.user!, idParam(req)) });
  });

  /** Sets «сборка начата». After that the order can no longer be cancelled. */
  app.post('/orders/:id/start-assembly', auth, requirePermission('orders:assemble'), async (req, res) => {
    res.json({ order: await svc.startAssembly(pool, req.user!, idParam(req)) });
  });

  app.post('/orders/:id/deliver', auth, requirePermission('orders:deliver'), async (req, res) => {
    res.json({ order: await svc.markDelivered(pool, req.user!, idParam(req)) });
  });

  /* fallbacks */
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      const extra = err instanceof returns.ReturnRefundFailedError ? { returnId: err.returnId } : {};
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...extra } });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'bad_request', message: 'Malformed JSON' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'internal', message: 'Internal server error' } });
  });

  return app;
}
