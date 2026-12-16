import request from 'supertest';
import { AppConfig, buildApp } from '../src/composition-root';
import { StubNotificationSender } from '../src/notifications/infrastructure/adapters';
import { Database } from '../src/shared/infrastructure/database';
import { migrate } from '../src/shared/infrastructure/migrations';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/ct_opus_medium_hex';

export const REGION = 'MOSCOW';
export const ADMIN = { email: 'admin@shop.test', password: 'admin-password', region: REGION };
/** Default delivery address used at checkout (region MOSCOW, same as the admin's). */
export const ADDRESS = { region: 'Moscow', city: 'Moscow', street: 'Tverskaya 1' };
export const VALID_CARD = { cardNumber: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' };
export const DECLINED_CARD = { ...VALID_CARD, cardNumber: '4000000000000002' };

export async function setupTestApp(overrides: Partial<AppConfig> = {}) {
  const db = Database.connect(DATABASE_URL);
  await migrate(db);
  const notifications = new StubNotificationSender();
  const { app, ensureAdmin } = buildApp(db, { tokenSecret: 'test-secret', notificationSender: notifications, ...overrides });
  const http = () => request(app);

  async function reset() {
    await db.query('TRUNCATE users, products, cart_items, orders, order_items, payments, refunds CASCADE');
    await ensureAdmin.execute(ADMIN);
    notifications.sent.length = 0;
  }

  async function login(email: string, password: string): Promise<string> {
    const res = await http().post('/auth/login').send({ email, password }).expect(200);
    return res.body.token;
  }

  async function adminToken() {
    return login(ADMIN.email, ADMIN.password);
  }

  async function customer(email = `c${Math.random().toString(36).slice(2)}@shop.test`) {
    const password = 'customer-pass';
    const reg = await http().post('/auth/register').send({ email, password }).expect(201);
    return { id: reg.body.id as string, token: await login(email, password) };
  }

  async function product(name: string, priceKopecks: number, stock: number) {
    const res = await http()
      .post('/products')
      .set('Authorization', `Bearer ${await adminToken()}`)
      .send({ name, priceKopecks, stock })
      .expect(201);
    return res.body as { id: string; name: string; priceKopecks: number; stock: number };
  }

  async function stockOf(productId: string): Promise<number> {
    const res = await http().get(`/products/${productId}`).expect(200);
    return res.body.stock;
  }

  return { db, http, notifications, reset, login, adminToken, customer, product, stockOf };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export const PAYPAL_DECLINED_PAYER = 'declined@paypal.test';
