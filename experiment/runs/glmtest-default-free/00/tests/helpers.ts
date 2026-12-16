import request from 'supertest';
import { createApp } from '../src/app';

/** Shared HTTP app instance used by all tests. */
export const app = createApp();

let counter = 0;

export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}-${counter}@example.com`;
}

interface RegisteredUser {
  token: string;
  user: { id: number; email: string; role: 'customer' | 'admin' };
  email: string;
  password: string;
}

export async function registerUser(
  options: { email?: string; password?: string; role?: 'customer' | 'admin' } = {},
): Promise<RegisteredUser> {
  const email = options.email ?? uniqueEmail();
  const password = options.password ?? 'password123';
  const body: Record<string, unknown> = { email, password };
  if (options.role) {
    body.role = options.role;
  }
  const res = await request(app).post('/api/auth/register').send(body);
  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.token, user: res.body.user, email, password };
}

export async function createAdmin(): Promise<RegisteredUser> {
  return registerUser({ role: 'admin' });
}

export async function login(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) {
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token as string;
}

export interface ProductInput {
  name?: string;
  price: number;
  stock?: number;
}

export interface Product {
  id: number;
  name: string;
  price: number;
  stock: number;
  createdAt: string;
}

export async function createProduct(adminToken: string, product: ProductInput): Promise<Product> {
  const res = await request(app)
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: `Product ${Math.random().toString(36).slice(2, 8)}`, ...product });
  if (res.status !== 201) {
    throw new Error(`createProduct failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as Product;
}

export async function getProduct(productId: number): Promise<Product> {
  const res = await request(app).get(`/api/products/${productId}`);
  if (res.status !== 200) {
    throw new Error(`getProduct failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as Product;
}

export async function addToCart(token: string, productId: number, quantity = 1): Promise<{ items: unknown[]; total: number }> {
  const res = await request(app)
    .post('/api/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({ productId, quantity });
  if (res.status !== 201) {
    throw new Error(`addToCart failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

export async function getCart(token: string): Promise<{ items: { productId: number; name: string; price: number; quantity: number; lineTotal: number }[]; total: number }> {
  const res = await request(app).get('/api/cart').set('Authorization', `Bearer ${token}`);
  if (res.status !== 200) {
    throw new Error(`getCart failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

export interface OrderItem {
  productId: number;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface Order {
  id: number;
  userId: number;
  status: 'pending_payment' | 'paid' | 'cancelled';
  total: number;
  items: OrderItem[];
  payments: unknown[];
  createdAt: string;
}

export async function checkout(token: string): Promise<Order> {
  const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${token}`);
  if (res.status !== 201) {
    throw new Error(`checkout failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as Order;
}

export const goodCard = { cardNumber: '4242424242424242', expiry: '12/30', cvv: '123' };
export const declinedCard = { cardNumber: '4000000000000000', expiry: '12/30', cvv: '123' };
