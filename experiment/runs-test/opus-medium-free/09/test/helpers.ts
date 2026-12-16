import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { createApp } from '../src/app';
import { createPool, migrate } from '../src/db';
import { StubNotifier } from '../src/notifier';
import { PaymentGateway } from '../src/payment';
import { PayPalClient, StubPayPalClient } from '../src/paypal';
import { Role } from '../src/permissions';
import { createUser } from '../src/service';

export const JWT_SECRET = 'test-secret';
export const PUBLIC_BASE_URL = 'http://shop.test';
/** Default shipping address used at checkout; its region matches the default staff region. */
export const DEFAULT_REGION = 'MOW';
export const ADDRESS = { region: DEFAULT_REGION, city: 'Москва', line1: 'ул. Тверская, 1' };
export const addressIn = (region: string) => ({ ...ADDRESS, region });

export const VALID_CARD = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' };

export interface Ctx {
  pool: Pool;
  app: ReturnType<typeof createApp>;
  paypal: PayPalClient;
  notifier: StubNotifier;
}

/** Sets up a fresh database and app for a test file; tables are truncated before each test. */
export function setupTestApp(opts: { paymentGateway?: PaymentGateway; paypalClient?: PayPalClient } = {}): Ctx {
  const ctx = {} as Ctx;
  beforeAll(async () => {
    ctx.pool = createPool();
    await migrate(ctx.pool);
    ctx.paypal = opts.paypalClient ?? new StubPayPalClient(PUBLIC_BASE_URL);
    ctx.notifier = new StubNotifier(false);
    ctx.app = createApp({
      pool: ctx.pool,
      jwtSecret: JWT_SECRET,
      paymentGateway: opts.paymentGateway,
      paypalClient: ctx.paypal,
      publicBaseUrl: PUBLIC_BASE_URL,
      notifier: ctx.notifier,
    });
  });
  beforeEach(async () => {
    await ctx.pool.query(
      'TRUNCATE refunds, payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE',
    );
    ctx.notifier.sent.length = 0;
  });
  afterAll(async () => {
    await ctx.pool?.end();
  });
  return ctx;
}

let counter = 0;

export async function registerCustomer(ctx: Ctx, email = `buyer${++counter}@example.com`) {
  const res = await request(ctx.app).post('/auth/register').send({ email, password: 'password123' });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token as string, id: res.body.user.id as number, email };
}

export async function loginAdmin(ctx: Ctx, region: string | null = DEFAULT_REGION) {
  return loginAs(ctx, 'admin', region);
}

/** Creates a user with the given role (and region, MOW by default) directly in the DB and logs in. */
export async function loginAs(ctx: Ctx, role: Role, region: string | null = DEFAULT_REGION) {
  const email = `${role}${++counter}@example.com`;
  await createUser(ctx.pool, email, 'adminpass123', role, region);
  const res = await request(ctx.app).post('/auth/login').send({ email, password: 'adminpass123' });
  if (res.status !== 200) throw new Error(`admin login failed: ${res.status}`);
  return { token: res.body.token as string, id: res.body.user.id as number };
}

export async function createProduct(
  ctx: Ctx,
  adminToken: string,
  p: { name?: string; priceKopecks: number; stock: number; currency?: string },
) {
  const res = await request(ctx.app)
    .post('/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: p.name ?? 'Product', priceKopecks: p.priceKopecks, stock: p.stock, currency: p.currency });
  if (res.status !== 201) throw new Error(`create product failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.product as { id: number; priceKopecks: number; stock: number; currency: string };
}

export async function stockOf(ctx: Ctx, productId: number): Promise<number> {
  const res = await request(ctx.app).get(`/products/${productId}`);
  return res.body.product.stock;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
