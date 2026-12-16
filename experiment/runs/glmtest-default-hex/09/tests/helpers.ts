import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { bootstrap } from '../src/composition/container';
import { OrderEventNotifier } from '../src/contexts/orders/domain/ports';

export const ADMIN_EMAIL = 'admin@test.local';
export const ADMIN_PASSWORD = 'admin-password-1';
export const MANAGER_EMAIL = 'manager@test.local';
export const MANAGER_PASSWORD = 'manager-password-1';
export const SUPPORT_EMAIL = 'support@test.local';
export const SUPPORT_PASSWORD = 'support-password-1';

/** Structurally valid Luhn card the stub gateway approves. */
export const CARD_OK = '4242 4242 4242 4242';
/** Structurally valid Luhn card the stub gateway always declines. */
export const CARD_DECLINED = '4000000000000002';
/** Fails the Luhn check -> rejected before the gateway. */
export const CARD_INVALID = '1234567812345678';

/** PayPal account the stub gateway approves. */
export const PAYPAL_OK = 'buyer@example.com';
/** PayPal account the stub gateway always declines. */
export const PAYPAL_DECLINED = 'declined@example.com';
/** Fails the email format check -> rejected before the gateway. */
export const PAYPAL_INVALID = 'not-an-email';

export interface TestApp {
  baseUrl: string;
  close(): Promise<void>;
}

let schemaCounter = 0;

/** Boots an isolated app: own PostgreSQL schema, own HTTP port, own admin. */
export async function startApp(
  options: { notifier?: OrderEventNotifier } = {},
): Promise<TestApp> {
  schemaCounter += 1;
  const schema = `t_${Date.now().toString(36)}_${schemaCounter}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const { app, db, close } = await bootstrap({
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/glmtest_hex',
    schema,
    adminEmail: ADMIN_EMAIL,
    adminPassword: ADMIN_PASSWORD,
    managerEmail: MANAGER_EMAIL,
    managerPassword: MANAGER_PASSWORD,
    supportEmail: SUPPORT_EMAIL,
    supportPassword: SUPPORT_PASSWORD,
    tokenSecret: 'test-secret',
    notifier: options.notifier,
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/api`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await close();
    },
  };
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
}

export async function api(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, body: parsed as ApiResponse['body'] };
}

export async function registerCustomer(
  baseUrl: string,
  email?: string,
  password = 'customer-pass-1',
  region: 'msk' | 'spb' | 'ekb' = 'msk',
): Promise<{ token: string; email: string; region: string }> {
  const finalEmail = email ?? `user-${randomUUID()}@example.com`;
  const register = await api(baseUrl, '/auth/register', {
    method: 'POST',
    body: { email: finalEmail, password, region },
  });
  assert.equal(register.status, 201, `register failed: ${JSON.stringify(register.body)}`);
  const login = await api(baseUrl, '/auth/login', {
    method: 'POST',
    body: { email: finalEmail, password },
  });
  assert.equal(login.status, 200, `login failed: ${JSON.stringify(login.body)}`);
  return { token: login.body.token, email: finalEmail, region };
}

export async function loginAdmin(baseUrl: string): Promise<string> {
  return loginAs(baseUrl, ADMIN_EMAIL, ADMIN_PASSWORD);
}

export async function loginManager(baseUrl: string): Promise<string> {
  return loginAs(baseUrl, MANAGER_EMAIL, MANAGER_PASSWORD);
}

export async function loginSupport(baseUrl: string): Promise<string> {
  return loginAs(baseUrl, SUPPORT_EMAIL, SUPPORT_PASSWORD);
}

async function loginAs(baseUrl: string, email: string, password: string): Promise<string> {
  const res = await api(baseUrl, '/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

export async function createProduct(
  baseUrl: string,
  adminToken: string,
  overrides: {
    title?: string;
    priceMinorUnits?: number;
    currency?: 'RUB' | 'USD' | 'EUR';
    stock?: number;
  } = {},
): Promise<{
  id: string;
  title: string;
  priceMinorUnits: number;
  currency: 'RUB' | 'USD' | 'EUR';
  stock: number;
}> {
  const payload = {
    title: `Product ${randomUUID().slice(0, 8)}`,
    priceMinorUnits: 19900,
    currency: 'RUB',
    stock: 10,
    ...overrides,
  };
  const res = await api(baseUrl, '/products', {
    method: 'POST',
    token: adminToken,
    body: payload,
  });
  assert.equal(res.status, 201, `create product failed: ${JSON.stringify(res.body)}`);
  return res.body.product;
}

/** Adds an item to a customer's cart and asserts it succeeded. */
export async function addToCart(
  baseUrl: string,
  token: string,
  productId: string,
  quantity: number,
): Promise<void> {
  const res = await api(baseUrl, '/cart/items', {
    method: 'POST',
    token,
    body: { productId, quantity },
  });
  assert.equal(res.status, 201, `add to cart failed: ${JSON.stringify(res.body)}`);
}

/** Creates a pending order for a customer from a fresh single-product cart. */
export async function placeOrder(
  baseUrl: string,
  token: string,
  adminToken: string,
  overrides: {
    priceMinorUnits?: number;
    currency?: 'RUB' | 'USD' | 'EUR';
    stock?: number;
    quantity?: number;
    promoCode?: string;
    deliveryRegion?: 'msk' | 'spb' | 'ekb';
    deliveryAddress?: string;
  } = {},
): Promise<{ orderId: string; productId: string; total: number; currency: string }> {
  const admin = adminToken;
  const product = await createProduct(baseUrl, admin, {
    priceMinorUnits: overrides.priceMinorUnits ?? 15000,
    currency: overrides.currency ?? 'RUB',
    stock: overrides.stock ?? 10,
  });
  await addToCart(baseUrl, token, product.id, overrides.quantity ?? 1);
  const res = await api(baseUrl, '/orders', {
    method: 'POST',
    token,
    body: {
      promoCode: overrides.promoCode,
      deliveryAddress: {
        region: overrides.deliveryRegion ?? 'msk',
        address: overrides.deliveryAddress ?? 'Tverskaya 1, apt. 2',
      },
    },
  });
  assert.equal(res.status, 201, `checkout failed: ${JSON.stringify(res.body)}`);
  return {
    orderId: res.body.order.id,
    productId: product.id,
    total: res.body.order.totalMinorUnits,
    currency: res.body.order.currency,
  };
}
