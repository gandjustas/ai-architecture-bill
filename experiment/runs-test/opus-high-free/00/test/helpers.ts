import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import { createTokenService } from '../src/auth';
import { createPool } from '../src/db';
import { PaymentGateway, STUB_CARDS, StubPaymentGateway } from '../src/payment/gateway';
import { migrate } from '../src/schema';
import { registerUser } from '../src/services/users';

export interface TestContext {
  pool: Pool;
  app: Express;
}

export async function setupTestContext(gateway: PaymentGateway = new StubPaymentGateway()): Promise<TestContext> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set to run tests');
  const pool = createPool(url);
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const app = createApp({ pool, tokens: createTokenService(process.env.JWT_SECRET!, '1h'), gateway });
  return { pool, app };
}

export async function resetData(pool: Pool): Promise<void> {
  await pool.query(
    'TRUNCATE payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE',
  );
}

let counter = 0;
export const uniqueEmail = (prefix = 'user') => `${prefix}${++counter}@example.com`;
export const PASSWORD = 'correct-horse-battery';

export async function registerCustomer(app: Express, email = uniqueEmail('customer')) {
  const res = await request(app).post('/auth/register').send({ email, password: PASSWORD }).expect(201);
  return { token: res.body.token as string, user: res.body.user as { id: number; email: string; role: string } };
}

export async function createAdmin(ctx: TestContext, email = uniqueEmail('admin')) {
  await registerUser(ctx.pool, email, PASSWORD, 'admin');
  const res = await request(ctx.app).post('/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { token: res.body.token as string, user: res.body.user as { id: number; email: string; role: string } };
}

export async function createProduct(app: Express, adminToken: string, data: { name?: string; priceKopecks: number; stock: number }) {
  const res = await request(app)
    .post('/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: data.name ?? 'Product', priceKopecks: data.priceKopecks, stock: data.stock })
    .expect(201);
  return res.body.product as { id: number; priceKopecks: number; stock: number; name: string };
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
