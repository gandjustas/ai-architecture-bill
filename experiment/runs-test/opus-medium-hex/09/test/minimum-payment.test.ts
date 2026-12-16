import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MIN_PAYABLE_TOTAL, Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/domain/errors';
import { bearer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

const now = new Date();
const orderOf = (unitPriceKopecks: number, quantity: number, currency: string) =>
  Order.place({
    deliveryAddress: { region: 'MOSCOW', city: 'Moscow', street: 'Tverskaya 1' },
    id: 'o',
    customerId: 'c',
    lines: [{ productId: 'p', productName: 'P', unitPriceKopecks, quantity, currency }],
    now,
  });

describe('minimum payable total (domain)', () => {
  it('is 100 RUB, 2 USD, 2 EUR', () => {
    expect(MIN_PAYABLE_TOTAL).toEqual({ RUB: 10000, USD: 200, EUR: 200 });
  });

  it.each([
    ['RUB', 9999, false],
    ['RUB', 10000, true],
    ['USD', 199, false],
    ['USD', 200, true],
    ['EUR', 199, false],
    ['EUR', 200, true],
  ] as const)('%s total %d payable: %s', (currency, total, payable) => {
    const order = orderOf(total, 1, currency);
    if (payable) {
      expect(() => order.assertPayable()).not.toThrow();
    } else {
      expect(() => order.assertPayable()).toThrow(DomainError);
      expect(() => order.markPaid(now)).toThrow(/minimum payable amount/);
      expect(order.status).toBe('pending_payment');
    }
  });

  it('applies to the order total, not to a single line', () => {
    expect(() => orderOf(5000, 2, 'RUB').assertPayable()).not.toThrow();
    expect(() => orderOf(100, 2, 'USD').assertPayable()).not.toThrow();
  });
});

describe('minimum payable total (API)', () => {
  let t: Awaited<ReturnType<typeof setupTestApp>>;

  beforeAll(async () => {
    t = await setupTestApp();
  });
  afterAll(async () => {
    await t.db.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function order(token: string, priceKopecks: number, currency: string, quantity = 1) {
    const p = await t
      .http()
      .post('/products')
      .set(bearer(await t.adminToken()))
      .send({ name: 'Item', priceKopecks, currency, stock: 10 })
      .expect(201);
    await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.body.id, quantity }).expect(201);
    return (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
  }

  it('card payment below 100 RUB is rejected with 422 and nothing is charged', async () => {
    const c = await t.customer();
    const o = await order(c.token, 9999, 'RUB');
    const res = await t.http().post(`/orders/${o.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(422);
    expect(res.body.error).toMatchObject({ code: 'BUSINESS_RULE' });
    expect(res.body.error.message).toContain('100.00 RUB');
    expect((await t.http().get(`/orders/${o.id}`).set(bearer(c.token))).body.status).toBe('pending_payment');
    expect((await t.db.query('SELECT count(*)::int AS n FROM payments')).rows[0].n).toBe(0);
  });

  it('exactly 100 RUB can be paid', async () => {
    const c = await t.customer();
    const o = await order(c.token, 5000, 'RUB', 2);
    await t.http().post(`/orders/${o.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
  });

  it('PayPal checkout below 2 USD is rejected; 2 USD passes', async () => {
    const c = await t.customer();
    const small = await order(c.token, 199, 'USD');
    await t.http().post(`/orders/${small.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(422);
    const ok = await order(c.token, 200, 'USD');
    await t.http().post(`/orders/${ok.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
  });

  it('applies to EUR as well', async () => {
    const c = await t.customer();
    const small = await order(c.token, 150, 'EUR');
    const res = await t.http().post(`/orders/${small.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(422);
    expect(res.body.error.message).toContain('2.00 EUR');
  });

  it('a small unpaid order can still be cancelled', async () => {
    const c = await t.customer();
    const o = await order(c.token, 500, 'RUB');
    await t.http().post(`/orders/${o.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
  });
});
