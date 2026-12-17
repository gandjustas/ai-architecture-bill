import express from 'express';
import request, { SuperTest, Test } from 'supertest';
import { Pool } from 'pg';

import { createPool } from '../src/adapters/outbound/postgres/pool';
import { createContainer, Container } from '../src/di/container';
import { createApp } from '../src/app';

export interface TestEnv {
  container: Container;
  app: express.Express;
  pool: Pool;
  api: () => SuperTest<Test>;
}

let counter = 0;

/** Unique email per call so tests do not collide. */
export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}@example.com`;
}

export async function setupTestEnv(): Promise<TestEnv> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }
  const pool = createPool(connectionString);
  const container = createContainer({ pool });
  await container.schema.init();
  await container.schema.reset();
  const app = createApp(container);
  return { container, app, pool, api: () => request(app) };
}

export async function teardownTestEnv(env: TestEnv): Promise<void> {
  await env.pool.end();
}

export interface RegisteredUser {
  token: string;
  id: string;
  role: string;
}

export async function registerAndLogin(
  env: TestEnv,
  email: string,
  role?: 'buyer' | 'admin' | 'manager' | 'support',
  password = 'password123',
  region?: string,
): Promise<RegisteredUser> {
  const reg = await env
    .api()
    .post('/api/auth/register')
    .send({ email, password, ...(role ? { role } : {}), ...(region ? { region } : {}) });
  if (reg.status !== 201) {
    throw new Error(`Register failed (${reg.status}): ${JSON.stringify(reg.body)}`);
  }
  const login = await env.api().post('/api/auth/login').send({ email, password });
  if (login.status !== 200) {
    throw new Error(`Login failed (${login.status}): ${JSON.stringify(login.body)}`);
  }
  return { token: login.body.token, id: login.body.user.id, role: login.body.user.role };
}

export function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export async function createProductAsAdmin(
  env: TestEnv,
  adminToken: string,
  data: { name: string; priceCents: number; stock: number; currency?: string },
): Promise<{ id: string; name: string; priceCents: number; currency: string; stock: number }> {
  const res = await env
    .api()
    .post('/api/products')
    .set(auth(adminToken))
    .send(data);
  if (res.status !== 201) {
    throw new Error(`Create product failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

export async function getStock(env: TestEnv, productId: string): Promise<number> {
  const result = await env.pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
  return result.rows[0].stock;
}

export interface PaymentRow {
  id: string;
  method: string;
  details: string;
  status: string;
  amount_cents: number;
  currency: string;
}

/** Reads the payment record persisted for an order (test-only DB access). */
export async function getPaymentRow(env: TestEnv, orderId: string): Promise<PaymentRow> {
  const rows = await getPaymentRows(env, orderId);
  return rows[0];
}

/** Reads all payment records persisted for an order (test-only DB access). */
export async function getPaymentRows(env: TestEnv, orderId: string): Promise<PaymentRow[]> {
  const result = await env.pool.query(
    'SELECT id, method, details, status, amount_cents, currency FROM payments WHERE order_id = $1 ORDER BY created_at, id',
    [orderId],
  );
  return result.rows;
}

export interface RefundRow {
  method: string;
  amount_cents: number;
  currency: string;
  payment_id: string;
  reason: string;
  refund_items: Array<{ productId: string; quantity: number }>;
}

/** Reads the refund record persisted for an order (test-only DB access). */
export async function getRefundRow(env: TestEnv, orderId: string): Promise<RefundRow> {
  const rows = await getRefundRows(env, orderId);
  return rows[0];
}

/** Reads all refund records persisted for an order (test-only DB access). */
export async function getRefundRows(env: TestEnv, orderId: string): Promise<RefundRow[]> {
  const result = await env.pool.query(
    'SELECT method, amount_cents, currency, payment_id, reason, refund_items FROM refunds WHERE order_id = $1 ORDER BY created_at, id',
    [orderId],
  );
  return result.rows;
}