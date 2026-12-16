import request from 'supertest';
import { createApp } from '../src/app.js';
import { createTokenService } from '../src/auth.js';
import { createPool, migrate } from '../src/db.js';
import { StubPayPalClient, StubPaymentGateway } from '../src/gateway.js';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notifier } from '../src/notifications.js';
import { createUser } from '../src/users.js';

const silentNotifier: Notifier = { async send() {} };

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/ct_sonnet_high_free';

export const GOOD_CARD = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2099, cvc: '123' };
export const REGION = 'moscow';
export const ADDRESS = { region: 'Moscow', city: 'Moscow', street: 'Tverskaya 1' };
export const DECLINED_CARD = { ...GOOD_CARD, number: '4000000000000002' };

export async function setup(
  gateway: PaymentGateway = new StubPaymentGateway(),
  paypal: PayPalClient = new StubPayPalClient(),
  notifier: Notifier = silentNotifier,
) {
  const pool = createPool(DATABASE_URL);
  await migrate(pool);
  const app = createApp({ pool, tokens: createTokenService('test-secret'), gateway, paypal, notifier });
  return { pool, app, api: request(app) };
}
export type Ctx = Awaited<ReturnType<typeof setup>>;

export async function reset(pool: Ctx['pool']) {
  await pool.query(
    'TRUNCATE payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE',
  );
}

let seq = 0;

/** Registers a customer through the API. */
export async function newCustomer(ctx: Ctx) {
  const email = `user${++seq}@example.com`;
  const res = await ctx.api.post('/auth/register').send({ email, password: 'password123' });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id as number, email, token: res.body.token as string };
}

export async function newAdmin(ctx: Ctx) {
  const email = `admin${++seq}@example.com`;
  const user = await createUser(ctx.pool, email, 'password123', 'admin', REGION);
  const res = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
  return { id: user.id, email, token: res.body.token as string };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function newProduct(
  ctx: Ctx,
  adminToken: string,
  priceKopecks = 10000,
  stock = 10,
  name = 'Item',
) {
  const res = await ctx.api
    .post('/products')
    .set(bearer(adminToken))
    .send({ name, priceKopecks, stock });
  if (res.status !== 201) throw new Error(`product failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.product as { id: number; priceKopecks: number; stock: number };
}

export async function stockOf(ctx: Ctx, productId: number): Promise<number> {
  const { rows } = await ctx.pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
  return rows[0].stock;
}

export async function addToCart(ctx: Ctx, token: string, productId: number, quantity: number) {
  return ctx.api.post('/cart/items').set(bearer(token)).send({ productId, quantity });
}

export async function checkout(ctx: Ctx, token: string, body: object = {}) {
  return ctx.api.post('/orders').set(bearer(token)).send({ shippingAddress: ADDRESS, ...body });
}
