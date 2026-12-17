import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

describe('catalog context: products with price in kopecks and stock', () => {
  let env: TestEnv;
  let adminToken: string;
  let buyerToken: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    buyerToken = (await registerAndLogin(env, uniqueEmail('buyer'))).token;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  it('lets an administrator create a product', async () => {
    const res = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'Mechanical keyboard', priceCents: 599900, stock: 12 });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Mechanical keyboard');
    expect(res.body.priceCents).toBe(599900);
    expect(res.body.stock).toBe(12);
    expect(res.body.id).toBeTruthy();
  });

  it('forbids a buyer from creating products (403)', async () => {
    const res = await env
      .api()
      .post('/api/products')
      .set(auth(buyerToken))
      .send({ name: 'Sneaker', priceCents: 1000, stock: 1 });
    expect(res.status).toBe(403);
  });

  it('lists products with exact kopeck prices', async () => {
    await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'Mouse pad', priceCents: 19999, stock: 40 });

    const res = await env.api().get('/api/products').set(auth(buyerToken));
    expect(res.status).toBe(200);
    const mousePad = res.body.find((p: { name: string }) => p.name === 'Mouse pad');
    expect(mousePad).toBeDefined();
    expect(mousePad.priceCents).toBe(19999);
    expect(mousePad.stock).toBe(40);
  });

  it('lets an administrator update price and stock', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Webcam',
      priceCents: 350000,
      stock: 5,
    });

    const res = await env
      .api()
      .patch(`/api/products/${product.id}`)
      .set(auth(adminToken))
      .send({ priceCents: 329900, stock: 7 });

    expect(res.status).toBe(200);
    expect(res.body.priceCents).toBe(329900);
    expect(res.body.stock).toBe(7);
  });

  it('rejects invalid price/stock values with 400', async () => {
    const negative = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'Bad', priceCents: -100, stock: 1 });
    expect(negative.status).toBe(400);

    const fractional = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'Bad', priceCents: 10.5, stock: 1 });
    expect(fractional.status).toBe(400);

    const noName = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: '  ', priceCents: 100, stock: 1 });
    expect(noName.status).toBe(400);
  });

  it('supports multi-currency products (RUB by default, USD and EUR explicitly)', async () => {
    const defaultCurrency = await createProductAsAdmin(env, adminToken, {
      name: 'Default currency item',
      priceCents: 10000,
      stock: 1,
    });
    expect(defaultCurrency.currency).toBe('RUB');

    const usd = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'USD item', priceCents: 1999, stock: 2, currency: 'USD' });
    expect(usd.status).toBe(201);
    expect(usd.body.currency).toBe('USD');
    expect(usd.body.priceCents).toBe(1999);

    const eur = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'EUR item', priceCents: 4599, stock: 3, currency: 'EUR' });
    expect(eur.status).toBe(201);
    expect(eur.body.currency).toBe('EUR');
  });

  it('rejects an unsupported currency with 400', async () => {
    const res = await env
      .api()
      .post('/api/products')
      .set(auth(adminToken))
      .send({ name: 'GBP item', priceCents: 100, stock: 1, currency: 'GBP' });
    expect(res.status).toBe(400);
  });
});