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

const APPROVED_CARD = '4111111111111111';

/**
 * Business rule: an order cannot be paid when its total is below the
 * minimum amount — 100 RUB (10000 kopecks) or the 2 USD / 2 EUR
 * equivalent (200 minor units).
 */
describe('minimum payable order amount', () => {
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

  async function checkoutProduct(name: string, priceCents: number, currency: string, quantity = 1) {
    const product = await createProductAsAdmin(env, adminToken, {
      name,
      priceCents,
      stock: 10,
      currency,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity });
    return (await env.api().post('/api/orders').set(auth(buyerToken))).body;
  }

  async function pay(orderId: string) {
    return env
      .api()
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
  }

  it('rejects paying a RUB order below 100 rubles', async () => {
    const order = await checkoutProduct('Cheap RUB item', 5000, 'RUB'); // 50.00 RUB
    expect(order.totalCents).toBe(5000);

    const res = await pay(order.id);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('BAD_REQUEST');
    expect(res.body.message).toContain('minimum');
    expect(res.body.message).toContain('50.00 RUB');
    expect(res.body.message).toContain('100.00 RUB');

    // The order stays pending and can be paid once the rule is not violated.
    const fetched = await env.api().get(`/api/orders/${order.id}`).set(auth(buyerToken));
    expect(fetched.body.status).toBe('pending');
  });

  it('aggregates quantities when checking the minimum', async () => {
    const order = await checkoutProduct('Two cheap items', 4000, 'RUB', 2); // 80.00 RUB
    expect(order.totalCents).toBe(8000);

    const res = await pay(order.id);
    expect(res.status).toBe(400);
  });

  it('accepts paying a RUB order of exactly 100 rubles', async () => {
    const order = await checkoutProduct('Exactly 100 RUB item', 10000, 'RUB');
    const res = await pay(order.id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('paid');
  });

  it('enforces the 2 USD equivalent', async () => {
    const tooSmall = await checkoutProduct('Cheap USD item', 199, 'USD'); // 1.99 USD
    const smallRes = await pay(tooSmall.id);
    expect(smallRes.status).toBe(400);
    expect(smallRes.body.message).toContain('1.99 USD');
    expect(smallRes.body.message).toContain('2.00 USD');

    const exact = await checkoutProduct('Exactly 2 USD item', 200, 'USD');
    const okRes = await pay(exact.id);
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('paid');
  });

  it('enforces the 2 EUR equivalent', async () => {
    const tooSmall = await checkoutProduct('Cheap EUR item', 100, 'EUR'); // 1.00 EUR
    const smallRes = await pay(tooSmall.id);
    expect(smallRes.status).toBe(400);

    const exact = await checkoutProduct('Exactly 2 EUR item', 200, 'EUR');
    const okRes = await pay(exact.id);
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('paid');
  });

  it('does not affect cancellation of unpaid cheap orders', async () => {
    const order = await checkoutProduct('Cheap cancellable item', 3000, 'RUB');
    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');
  });
});