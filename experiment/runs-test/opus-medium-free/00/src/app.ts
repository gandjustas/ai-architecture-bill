import express, { NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { authenticate, requireRole, signToken } from './auth';
import { badRequest, HttpError } from './errors';
import { parseCard, PaymentGateway, StubPaymentGateway } from './payment';
import * as svc from './service';

export interface AppDeps {
  pool: Pool;
  jwtSecret: string;
  paymentGateway?: PaymentGateway;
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

export function createApp({ pool, jwtSecret, paymentGateway = new StubPaymentGateway() }: AppDeps) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const auth = authenticate(jwtSecret);
  const admin = requireRole('admin');
  const customer = requireRole('customer');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  /* auth */
  app.post('/auth/register', async (req, res) => {
    const b = body(req);
    const email = str(b.email, 'email', { max: 254 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('email is invalid');
    const password = str(b.password, 'password', { min: 8, max: 72 });
    const user = await svc.createUser(pool, email, password, 'customer');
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
    res.json({ user: req.user });
  });

  /* catalog */
  app.get('/products', async (_req, res) => {
    res.json({ products: await svc.listProducts(pool) });
  });

  app.get('/products/:id', async (req, res) => {
    res.json({ product: await svc.getProduct(pool, idParam(req)) });
  });

  app.post('/products', auth, admin, async (req, res) => {
    const b = body(req);
    const product = await svc.createProduct(pool, {
      name: str(b.name, 'name', { max: 200 }),
      description: b.description === undefined ? '' : str(b.description, 'description', { min: 0, max: 5000 }),
      priceKopecks: int(b.priceKopecks, 'priceKopecks', 0, MAX_PRICE),
      stock: int(b.stock, 'stock', 0, MAX_STOCK),
    });
    res.status(201).json({ product });
  });

  app.patch('/products/:id', auth, admin, async (req, res) => {
    const b = body(req);
    const product = await svc.updateProduct(pool, idParam(req), {
      name: b.name === undefined ? undefined : str(b.name, 'name', { max: 200 }),
      description: b.description === undefined ? undefined : str(b.description, 'description', { min: 0, max: 5000 }),
      priceKopecks: b.priceKopecks === undefined ? undefined : int(b.priceKopecks, 'priceKopecks', 0, MAX_PRICE),
      stock: b.stock === undefined ? undefined : int(b.stock, 'stock', 0, MAX_STOCK),
    });
    res.json({ product });
  });

  /* cart (customers only) */
  app.get('/cart', auth, customer, async (req, res) => {
    res.json(await svc.getCart(pool, req.user!.id));
  });

  app.post('/cart/items', auth, customer, async (req, res) => {
    const b = body(req);
    const productId = int(b.productId, 'productId', 1);
    const quantity = b.quantity === undefined ? 1 : int(b.quantity, 'quantity', 1, MAX_STOCK);
    res.json(await svc.addToCart(pool, req.user!.id, productId, quantity));
  });

  app.put('/cart/items/:productId', auth, customer, async (req, res) => {
    const quantity = int(body(req).quantity, 'quantity', 0, MAX_STOCK);
    res.json(await svc.setCartQuantity(pool, req.user!.id, idParam(req, 'productId'), quantity));
  });

  app.delete('/cart/items/:productId', auth, customer, async (req, res) => {
    res.json(await svc.removeFromCart(pool, req.user!.id, idParam(req, 'productId')));
  });

  app.delete('/cart', auth, customer, async (req, res) => {
    res.json(await svc.clearCart(pool, req.user!.id));
  });

  /* orders */
  app.post('/orders', auth, customer, async (req, res) => {
    res.status(201).json({ order: await svc.checkout(pool, req.user!.id) });
  });

  app.get('/orders', auth, async (req, res) => {
    res.json({ orders: await svc.listOrders(pool, req.user!) });
  });

  app.get('/orders/:id', auth, async (req, res) => {
    res.json({ order: await svc.getOrder(pool, req.user!, idParam(req)) });
  });

  app.post('/orders/:id/pay', auth, async (req, res) => {
    const card = parseCard(body(req));
    if (typeof card === 'string') throw badRequest(card);
    res.json({ order: await svc.payOrder(pool, paymentGateway, req.user!, idParam(req), card) });
  });

  app.post('/orders/:id/cancel', auth, async (req, res) => {
    res.json({ order: await svc.cancelOrder(pool, req.user!, idParam(req)) });
  });

  /* fallbacks */
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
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
