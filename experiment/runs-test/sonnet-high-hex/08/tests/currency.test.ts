import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StubPayPalGateway } from '../src/payments/infrastructure/stub-paypal-gateway';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

describe('multi-currency', () => {
  const card = new RecordingCardProcessor();
  const paypal = new RecordingPayPalGateway();
  const mailer = new RecordingNotificationSender();
  let env: TestEnv;

  beforeAll(async () => {
    env = await TestEnv.start({ cardProcessor: card, paypalGateway: paypal, notificationSender: mailer });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    card.refunds.length = 0;
    card.authorizations.length = 0;
    paypal.refunds.length = 0;
    paypal.currencies.length = 0;
    mailer.sent.length = 0;
  });

  const rows = async (sql: string, params: unknown[] = []) =>
    (await env.application.pool.query(sql, params)).rows;

  describe('product prices', () => {
    it('stores a currency with the price, in minor units', async () => {
      const admin = await env.admin();
      for (const currency of ['RUB', 'USD', 'EUR']) {
        const reply = await env.call('POST', '/products', {
          token: admin.token,
          body: { name: `Item ${currency}`, priceKopecks: 1999, currency, stock: 5 },
        });
        expect(reply.status).toBe(201);
        expect(reply.body).toMatchObject({ priceKopecks: 1999, currency });
      }
      const list = await env.call('GET', '/products');
      expect(list.body.map((p: { currency: string }) => p.currency)).toEqual(['RUB', 'USD', 'EUR']);
    });

    it('defaults to roubles when no currency is given', async () => {
      const admin = await env.admin();
      const product = await env.createProduct(admin);
      expect(product.currency).toBe('RUB');
      expect((await env.call('GET', `/products/${product.id}`)).body.currency).toBe('RUB');
    });

    it.each([['GBP'], ['rub'], [''], [978], [null], [['USD']]])('rejects the currency %j', async (currency) => {
      const admin = await env.admin();
      const reply = await env.call('POST', '/products', {
        token: admin.token,
        body: { name: 'X', priceKopecks: 100, stock: 1, currency },
      });
      expect(reply.status).toBe(400);
      expect(reply.body.error.code).toBe('invalid_currency');
    });

    it('lets an administrator change the currency of a product, and validates it', async () => {
      const admin = await env.admin();
      const product = await env.createProduct(admin, { priceKopecks: 500 });
      const changed = await env.call('PATCH', `/products/${product.id}`, {
        token: admin.token,
        body: { currency: 'EUR', priceKopecks: 450 },
      });
      expect(changed.status).toBe(200);
      expect(changed.body).toMatchObject({ currency: 'EUR', priceKopecks: 450 });
      const bad = await env.call('PATCH', `/products/${product.id}`, { token: admin.token, body: { currency: 'JPY' } });
      expect(bad.status).toBe(400);
      expect((await env.call('GET', `/products/${product.id}`)).body.currency).toBe('EUR');
    });
  });

  describe('cart and checkout never mix currencies', () => {
    it('refuses to add a product in another currency to a non-empty cart', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const rub = await env.createProduct(admin, { currency: 'RUB' });
      const usd = await env.createProduct(admin, { currency: 'USD' });
      expect((await env.addToCart(customer, rub.id, 1)).status).toBe(201);

      const reply = await env.addToCart(customer, usd.id, 1);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('currency_mismatch');

      const cart = (await env.call('GET', '/cart', { token: customer.token })).body;
      expect(cart.items.map((i: { productId: string }) => i.productId)).toEqual([rub.id]);
      expect(cart.currency).toBe('RUB');
    });

    it('allows several products and repeated additions in the same currency', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const a = await env.createProduct(admin, { currency: 'USD', priceKopecks: 1250 });
      const b = await env.createProduct(admin, { currency: 'USD', priceKopecks: 399 });
      await env.addToCart(customer, a.id, 2);
      await env.addToCart(customer, b.id, 1);
      expect((await env.addToCart(customer, a.id, 1)).status).toBe(201);
      const cart = (await env.call('GET', '/cart', { token: customer.token })).body;
      expect(cart).toMatchObject({ currency: 'USD', totalKopecks: 3 * 1250 + 399 });
      expect(cart.items.every((i: { currency: string }) => i.currency === 'USD')).toBe(true);
    });

    it('lets the customer switch currency after emptying the cart or removing the other products', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const rub = await env.createProduct(admin, { currency: 'RUB' });
      const eur = await env.createProduct(admin, { currency: 'EUR' });
      await env.addToCart(customer, rub.id, 1);
      expect((await env.addToCart(customer, eur.id, 1)).status).toBe(409);
      await env.call('DELETE', `/cart/items/${rub.id}`, { token: customer.token });
      expect((await env.addToCart(customer, eur.id, 1)).status).toBe(201);
      await env.call('DELETE', '/cart', { token: customer.token });
      expect((await env.addToCart(customer, rub.id, 1)).status).toBe(201);
    });

    it('refuses checkout when a currency change left the cart mixed, without touching stock or the cart', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const a = await env.createProduct(admin, { currency: 'RUB', stock: 5 });
      const b = await env.createProduct(admin, { currency: 'RUB', stock: 5 });
      await env.addToCart(customer, a.id, 2);
      await env.addToCart(customer, b.id, 1);
      await env.call('PATCH', `/products/${b.id}`, { token: admin.token, body: { currency: 'USD' } });

      const cart = (await env.call('GET', '/cart', { token: customer.token })).body;
      expect(cart.currency).toBeNull();
      expect(cart.totalKopecks).toBeNull();
      expect(cart.items.map((i: { currency: string }) => i.currency)).toEqual(['RUB', 'USD']);

      const reply = await env.checkout(customer);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('currency_mismatch');
      expect(await env.stockOf(a.id)).toBe(5);
      expect(await env.stockOf(b.id)).toBe(5);
      expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toHaveLength(2);
      expect((await env.call('GET', '/orders', { token: customer.token })).body).toEqual([]);

      expect((await env.addToCart(customer, a.id, 1)).status).toBe(409); // still mixed
      await env.call('DELETE', `/cart/items/${b.id}`, { token: customer.token });
      expect((await env.checkout(customer)).status).toBe(201);
    });
  });

  describe('orders', () => {
    it('are created in the currency of their products, with totals in minor units', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const a = await env.createProduct(admin, { currency: 'USD', priceKopecks: 1250, stock: 10 });
      const b = await env.createProduct(admin, { currency: 'USD', priceKopecks: 399, stock: 10 });
      await env.addToCart(customer, a.id, 2);
      await env.addToCart(customer, b.id, 3);
      const order = await env.checkout(customer);
      expect(order.status).toBe(201);
      expect(order.body).toMatchObject({ currency: 'USD', totalKopecks: 2 * 1250 + 3 * 399, status: 'pending' });
      expect(order.body.items).toHaveLength(2);
      expect((await env.call('GET', `/orders/${order.body.id}`, { token: customer.token })).body.currency).toBe('USD');
      expect((await env.call('GET', '/orders', { token: admin.token })).body[0].currency).toBe('USD');
    });

    it('keep their currency when the product is repriced later', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'EUR', priceKopecks: 1000 });
      const order = await env.placeOrder(customer, product.id, 2);
      await env.call('PATCH', `/products/${product.id}`, {
        token: admin.token,
        body: { currency: 'RUB', priceKopecks: 99900 },
      });
      const fetched = (await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body;
      expect(fetched).toMatchObject({ currency: 'EUR', totalKopecks: 2000 });
    });

    it('can be placed by different customers in different currencies at the same time', async () => {
      const admin = await env.admin();
      const alice = await env.registerCustomer();
      const bob = await env.registerCustomer();
      const usd = await env.createProduct(admin, { currency: 'USD', stock: 10 });
      const eur = await env.createProduct(admin, { currency: 'EUR', stock: 10 });
      const [a, b] = await Promise.all([env.placeOrder(alice, usd.id), env.placeOrder(bob, eur.id)]);
      const orders = (await env.call('GET', '/orders', { token: admin.token })).body;
      const currencyOf = (id: string) => orders.find((o: { id: string }) => o.id === id).currency;
      expect(currencyOf(a.id)).toBe('USD');
      expect(currencyOf(b.id)).toBe('EUR');
    });
  });

  describe('payment and refund happen in the currency of the order', () => {
    it('charges a card in the order currency', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'USD', priceKopecks: 2599 });
      const order = await env.placeOrder(customer, product.id, 2);
      const reply = await env.pay(customer, order.id);

      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'paid', currency: 'USD', totalKopecks: 5198 });
      expect(card.authorizations).toEqual([{ amountKopecks: 5198, currency: 'USD' }]);
      const payments = await rows('SELECT amount_kopecks, currency FROM payments');
      expect(payments).toEqual([{ amount_kopecks: 5198, currency: 'USD' }]);
    });

    it('charges PayPal in the order currency', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'EUR', priceKopecks: 1500 });
      const order = await env.placeOrder(customer, product.id, 1);
      const reply = await env.payWithPayPal(customer, order.id);

      expect(reply.status).toBe(200);
      expect(paypal.currencies).toEqual(['EUR']);
      expect(await rows('SELECT currency FROM payments')).toEqual([{ currency: 'EUR' }]);
    });

    it('still charges roubles for roubles-priced orders', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { priceKopecks: 12000 });
      const order = await env.placeOrder(customer, product.id, 1);
      await env.pay(customer, order.id);
      expect(card.authorizations).toEqual([{ amountKopecks: 12000, currency: 'RUB' }]);
    });

    it('refunds a card payment in the currency it was paid in, even if the product was repriced since', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'USD', priceKopecks: 2599, stock: 10 });
      const order = await env.placeOrder(customer, product.id, 2);
      const paid = await env.pay(customer, order.id);
      await env.call('PATCH', `/products/${product.id}`, { token: admin.token, body: { currency: 'RUB' } });

      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'cancelled', currency: 'USD' });
      expect(card.refunds).toEqual([
        { reference: paid.body.paymentId, amountKopecks: 5198, currency: 'USD', reason: 'changed my mind' },
      ]);
      expect(await rows('SELECT amount_kopecks, currency, status FROM refunds')).toEqual([
        { amount_kopecks: 5198, currency: 'USD', status: 'succeeded' },
      ]);
    });

    it('refunds a PayPal payment in the currency it was paid in', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'EUR', priceKopecks: 1500 });
      const order = await env.placeOrder(customer, product.id, 2);
      await env.payWithPayPal(customer, order.id);

      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 3000, currency: 'EUR' });
      expect(paypal.refunds[0].captureId).toContain('PAYPAL-CAPTURE-EUR-');
      expect(await rows('SELECT currency FROM refunds')).toEqual([{ currency: 'EUR' }]);
    });

    it('names the currency in the cancellation notification', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { currency: 'USD', priceKopecks: 1250 });
      const order = await env.placeOrder(customer, product.id, 2);
      await env.pay(customer, order.id);
      await env.cancel(customer, order.id);
      expect(mailer.sent[0].body).toContain('25.00 USD');
    });
  });

  describe('PayPal stub', () => {
    it('refunds only in the currency of the capture', async () => {
      const gateway = new StubPayPalGateway();
      const created = await gateway.createOrder({ amountKopecks: 1000, currency: 'USD', reference: 'p1' });
      const captured = await gateway.capture({ paypalOrderId: created.paypalOrderId, payerEmail: 'a@b.cc' });
      expect(captured.completed).toBe(true);
      const captureId = captured.captureId as string;

      expect((await gateway.refundCapture({ captureId, amountKopecks: 1000, currency: 'RUB', reason: 'r' })).succeeded).toBe(false);
      expect((await gateway.refundCapture({ captureId, amountKopecks: 1000, currency: 'USD', reason: 'r' })).succeeded).toBe(true);
    });
  });
});
