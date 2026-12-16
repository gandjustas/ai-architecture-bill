import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import { createTokenService } from '../src/auth';
import { createPool } from '../src/db';
import { STUB_CARDS, StubPaymentGateway } from '../src/payment/gateway';
import { PayPalClient, StubPayPalClient } from '../src/payment/paypal';
import { CardPaymentProvider, PayPalPaymentProvider } from '../src/payment/providers';
import { StubNotifier } from '../src/notifications/notifier';
import { migrate } from '../src/schema';
import type { Role } from '../src/permissions';
import { registerUser } from '../src/services/users';

export interface TestContext {
  pool: Pool;
  app: Express;
  paypal: StubPayPalClient;
  cardGateway: StubPaymentGateway;
  notifier: StubNotifier;
}

/**
 * Builds the app against a fresh schema. `wrapPayPal` lets a test put a fault-injecting
 * client in front of the PayPal stub.
 */
export async function setupTestContext(
  opts: { wrapPayPal?: (stub: StubPayPalClient) => PayPalClient } = {},
): Promise<TestContext> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set to run tests');
  const pool = createPool(url);
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const paypal = new StubPayPalClient('http://localhost/paypal-sandbox/checkoutnow');
  const cardGateway = new StubPaymentGateway();
  const notifier = new StubNotifier();
  const app = createApp({
    pool,
    tokens: createTokenService(process.env.JWT_SECRET!, '1h'),
    payments: {
      card: new CardPaymentProvider(cardGateway),
      paypal: new PayPalPaymentProvider(opts.wrapPayPal ? opts.wrapPayPal(paypal) : paypal),
    },
    notifier,
    paypalSandbox: paypal,
  });
  return { pool, app, paypal, cardGateway, notifier };
}

export async function resetData(pool: Pool): Promise<void> {
  await pool.query(
    'TRUNCATE notifications, refunds, payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE',
  );
}

let counter = 0;
export const uniqueEmail = (prefix = 'user') => `${prefix}${++counter}@example.com`;
export const PASSWORD = 'correct-horse-battery';

export async function registerCustomer(app: Express, email = uniqueEmail('customer')) {
  const res = await request(app).post('/auth/register').send({ email, password: PASSWORD }).expect(201);
  return { token: res.body.token as string, user: res.body.user as { id: number; email: string; role: string } };
}

/** Creates a user with the given role directly in the database and logs them in. */
export async function createStaff(ctx: TestContext, role: Role, email = uniqueEmail(role)) {
  await registerUser(ctx.pool, email, PASSWORD, role);
  const res = await request(ctx.app).post('/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { token: res.body.token as string, user: res.body.user as { id: number; email: string; role: string } };
}

export async function createAdmin(ctx: TestContext, email = uniqueEmail('admin')) {
  return createStaff(ctx, 'admin', email);
}

export async function createProduct(app: Express, adminToken: string, data: { name?: string; priceMinor: number; stock: number; currency?: string }) {
  const res = await request(app)
    .post('/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: data.name ?? 'Product', priceMinor: data.priceMinor, stock: data.stock, currency: data.currency })
    .expect(201);
  return res.body.product as { id: number; priceMinor: number; currency: string; stock: number; name: string };
}

export async function addToCart(app: Express, token: string, productId: number, quantity: number) {
  return request(app).put(`/cart/items/${productId}`).set('Authorization', `Bearer ${token}`).send({ quantity });
}

export async function stockOf(app: Express, productId: number): Promise<number> {
  const res = await request(app).get(`/products/${productId}`).expect(200);
  return res.body.product.stock;
}

const nextYear = new Date().getUTCFullYear() + 1;
export const card = (number: string = STUB_CARDS.success) => ({ number, expMonth: 12, expYear: nextYear, cvc: '123' });

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Places a pending order for a new customer: `quantity` units at `priceMinor`. */
export async function pendingOrder(ctx: TestContext, priceMinor = 19999, quantity = 2, currency?: string) {
  const admin = await createAdmin(ctx);
  const product = await createProduct(ctx.app, admin.token, { priceMinor, stock: 10, currency });
  const customer = await registerCustomer(ctx.app);
  await addToCart(ctx.app, customer.token, product.id, quantity);
  const res = await request(ctx.app).post('/orders').set(bearer(customer.token)).expect(201);
  return { admin, product, customer, order: res.body.order as { id: number; totalMinor: number; currency: string } };
}
