import { Express } from 'express';
import request from 'supertest';
import { createServices, ServiceOptions } from '../src/composition';
import { buildApp } from '../src/http/app';
import { createPool, Database } from '../src/infrastructure/db';
import { migrate } from '../src/infrastructure/migrate';

export interface TestContext {
  app: Express;
  db: Database;
}

export async function setupTestApp(options?: ServiceOptions): Promise<TestContext> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required for tests');
  const db = new Database(createPool(connectionString));
  await migrate(db);
  const app = buildApp(createServices(db, 'test-secret', options));
  return { app, db };
}

export async function truncateAll(db: Database): Promise<void> {
  await db.query('TRUNCATE refunds, payments, order_items, orders, cart_items, products, users CASCADE');
}

export async function registerUser(
  app: Express,
  email: string,
  role: 'customer' | 'manager' | 'support' | 'admin' = 'customer',
  region = 'RU-MOW',
): Promise<{ token: string; userId: string }> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'password123', role, region })
    .expect(201);
  return { token: res.body.token, userId: res.body.user.id };
}

export async function createProduct(
  app: Express,
  adminToken: string,
  data: { name: string; priceKopecks: number; stock: number; currency?: 'RUB' | 'USD' | 'EUR' },
): Promise<{ id: string; name: string; priceKopecks: number; currency: string; stock: number }> {
  const res = await request(app)
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(data)
    .expect(201);
  return res.body.product;
}

export async function addToCart(
  app: Express,
  token: string,
  productId: string,
  quantity: number,
): Promise<void> {
  await request(app)
    .post('/api/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({ productId, quantity })
    .expect(200);
}

export async function checkout(app: Express, token: string, promoCode?: string, region = 'RU-MOW') {
  const body: Record<string, unknown> = { deliveryAddress: { region } };
  if (promoCode !== undefined) body.promoCode = promoCode;
  const res = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .send(body)
    .expect(201);
  return res.body.order;
}

export async function getStock(db: Database, productId: string): Promise<number> {
  const { rows } = await db.query<{ stock: number }>('SELECT stock FROM products WHERE id = $1', [
    productId,
  ]);
  return rows[0].stock;
}
