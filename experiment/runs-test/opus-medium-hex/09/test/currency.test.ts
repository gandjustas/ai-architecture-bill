import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Money } from '../src/payments/application/ports';
import { CardDetails } from '../src/payments/domain/payment';
import { StubCardGateway } from '../src/payments/infrastructure/adapters';
import { FakePayPalClient, PayPalCreateOrderRequest, PayPalMoney } from '../src/payments/infrastructure/paypal/fake-paypal-client';
import { PayPalAdapter } from '../src/payments/infrastructure/paypal/paypal-adapter';
import { bearer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

/** Records the money the providers were asked to move. */
class RecordingCardGateway extends StubCardGateway {
  readonly charges: Money[] = [];
  readonly refunds: Money[] = [];
  async charge(money: Money, card: CardDetails, reference: string) {
    this.charges.push(money);
    return super.charge(money, card, reference);
  }
  async refund(transactionId: string, money: Money, reference: string) {
    this.refunds.push(money);
    return super.refund(transactionId, money, reference);
  }
}

class RecordingPayPalClient extends FakePayPalClient {
  readonly created: PayPalMoney[] = [];
  readonly refunded: (PayPalMoney | undefined)[] = [];
  async createOrder(request: PayPalCreateOrderRequest) {
    this.created.push(request.purchase_units[0].amount);
    return super.createOrder(request);
  }
  async refundCapture(captureId: string, body: { amount?: PayPalMoney; invoice_id?: string } = {}) {
    this.refunded.push(body.amount);
    return super.refundCapture(captureId, body);
  }
}

const card = new RecordingCardGateway();
const paypalClient = new RecordingPayPalClient();
let t: Awaited<ReturnType<typeof setupTestApp>>;

beforeAll(async () => {
  t = await setupTestApp({ cardGateway: card, paypal: new PayPalAdapter(paypalClient) });
});
afterAll(async () => {
  await t.db.close();
});
beforeEach(async () => {
  await t.reset();
  card.charges.length = 0;
  card.refunds.length = 0;
  paypalClient.created.length = 0;
  paypalClient.refunded.length = 0;
});

async function product(name: string, priceKopecks: number, currency?: string, stock = 10) {
  const res = await t
    .http()
    .post('/products')
    .set(bearer(await t.adminToken()))
    .send({ name, priceKopecks, currency, stock })
    .expect(201);
  return res.body;
}

async function addToCart(token: string, productId: string, quantity = 1) {
  return t.http().post('/cart/items').set(bearer(token)).send({ productId, quantity });
}

describe('catalog currencies', () => {
  it('products carry a currency; RUB is the default', async () => {
    expect(await product('Rub item', 1000)).toMatchObject({ priceKopecks: 1000, currency: 'RUB' });
    expect(await product('Usd item', 1999, 'USD')).toMatchObject({ priceKopecks: 1999, currency: 'USD' });
    expect(await product('Eur item', 500, 'eur')).toMatchObject({ currency: 'EUR' });
    const list = await t.http().get('/products').expect(200);
    expect(list.body.map((p: any) => p.currency)).toEqual(['RUB', 'USD', 'EUR']);
  });

  it('rejects unsupported currencies', async () => {
    const admin = bearer(await t.adminToken());
    await t.http().post('/products').set(admin).send({ name: 'X', priceKopecks: 1, currency: 'GBP', stock: 1 }).expect(400);
    const p = await product('Item', 100, 'USD');
    await t.http().patch(`/products/${p.id}`).set(admin).send({ currency: 'JPY' }).expect(400);
  });

  it('admin can change price and currency', async () => {
    const p = await product('Item', 100, 'USD');
    const res = await t.http().patch(`/products/${p.id}`).set(bearer(await t.adminToken())).send({ priceKopecks: 90, currency: 'EUR' }).expect(200);
    expect(res.body).toMatchObject({ priceKopecks: 90, currency: 'EUR' });
  });
});

describe('single currency per order', () => {
  it('cart refuses products in another currency', async () => {
    const c = await t.customer();
    const usd = await product('Usd', 1000, 'USD');
    const usd2 = await product('Usd 2', 250, 'USD');
    const eur = await product('Eur', 900, 'EUR');

    await addToCart(c.token, usd.id).then((r) => expect(r.status).toBe(201));
    const ok = await addToCart(c.token, usd2.id, 2);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ currency: 'USD', totalKopecks: 1500 });

    const mixed = await addToCart(c.token, eur.id);
    expect(mixed.status).toBe(409);
    expect(mixed.body.error.message).toMatch(/currenc/);

    const cart = await t.http().get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.items).toHaveLength(2);
  });

  it('after emptying the cart another currency can be used', async () => {
    const c = await t.customer();
    const usd = await product('Usd', 1000, 'USD');
    const eur = await product('Eur', 900, 'EUR');
    await addToCart(c.token, usd.id);
    await t.http().delete(`/cart/items/${usd.id}`).set(bearer(c.token)).expect(200);
    const res = await addToCart(c.token, eur.id);
    expect(res.status).toBe(201);
    expect(res.body.currency).toBe('EUR');
  });

  it('checkout refuses a cart that became mixed (price currency changed) and writes nothing off', async () => {
    const c = await t.customer();
    const a = await product('A', 1000, 'USD', 5);
    const b = await product('B', 500, 'USD', 5);
    await addToCart(c.token, a.id);
    await addToCart(c.token, b.id);
    await t.http().patch(`/products/${b.id}`).set(bearer(await t.adminToken())).send({ currency: 'EUR' }).expect(200);

    await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(409);
    expect(await t.stockOf(a.id)).toBe(5);
    expect(await t.stockOf(b.id)).toBe(5);
    expect((await t.http().get('/orders').set(bearer(c.token))).body).toEqual([]);
  });

  it('order takes the currency of its products', async () => {
    const c = await t.customer();
    const p = await product('Eur', 1250, 'EUR');
    await addToCart(c.token, p.id, 2);
    const order = (await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
    expect(order).toMatchObject({ currency: 'EUR', totalKopecks: 2500 });
    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.currency).toBe('EUR');
  });
});

describe('payments and refunds in the order currency', () => {
  async function order(token: string, currency: string, price: number, qty = 1) {
    const p = await product(`Item ${currency}`, price, currency);
    await addToCart(token, p.id, qty);
    return (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
  }

  it('card: charge and refund in USD', async () => {
    const c = await t.customer('usd@shop.test');
    const o = await order(c.token, 'USD', 1999, 2);

    const pay = await t.http().post(`/orders/${o.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    expect(pay.body).toMatchObject({ amountKopecks: 3998, currency: 'USD' });
    expect(card.charges).toEqual([{ amountKopecks: 3998, currency: 'USD' }]);

    const cancel = await t.http().post(`/orders/${o.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(cancel.body.refund).toMatchObject({ method: 'card', amountKopecks: 3998, currency: 'USD' });
    expect(card.refunds).toEqual([{ amountKopecks: 3998, currency: 'USD' }]);

    const rows = (await t.db.query('SELECT currency FROM payments UNION ALL SELECT currency FROM refunds')).rows;
    expect(rows).toEqual([{ currency: 'USD' }, { currency: 'USD' }]);
    expect(t.notifications.sent[0].body).toContain('39.98 USD');
  });

  it('PayPal: checkout, capture and refund in EUR', async () => {
    const c = await t.customer();
    const o = await order(c.token, 'EUR', 4550);

    const start = await t.http().post(`/orders/${o.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    expect(start.body.currency).toBe('EUR');
    expect(paypalClient.created).toEqual([{ currency_code: 'EUR', value: '45.50' }]);
    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(201);

    const cancel = await t.http().post(`/orders/${o.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(cancel.body.refund).toMatchObject({ method: 'paypal', amountKopecks: 4550, currency: 'EUR' });
    expect(paypalClient.refunded).toEqual([{ currency_code: 'EUR', value: '45.50' }]);
    expect(card.charges).toEqual([]);
  });

  it('RUB stays the default end to end', async () => {
    const c = await t.customer();
    const o = await order(c.token, 'RUB', 10000);
    const pay = await t.http().post(`/orders/${o.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    expect(pay.body.currency).toBe('RUB');
    expect(card.charges).toEqual([{ amountKopecks: 10000, currency: 'RUB' }]);
  });
});
