import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { gateway } from '../src/modules/payments/gateway';
import { paypalGateway } from '../src/modules/payments/paypal';
import { app, MOSCOW_ADDRESS } from './helpers';
import {
  addToCart,
  cancel,
  capturePaypal,
  checkout,
  createAdmin,
  createProduct,
  getCart,
  getOrder,
  getProduct,
  goodCard,
  pay,
  paypalAccount,
  registerUser,
  startPaypal,
} from './helpers';

const usdProduct = { name: 'USB Cable', price: 999, currency: 'USD' as const, stock: 10 };
const eurProduct = { name: 'Adapter', price: 1500, currency: 'EUR' as const, stock: 10 };

async function create(adminToken: string, product: { name: string; price: number; currency?: string; stock?: number }) {
  return createProduct(adminToken, product);
}

describe('product currency', () => {
  it('defaults to RUB when currency is omitted', async () => {
    const admin = await createAdmin();
    const product = await createProduct(admin.token, { name: 'Rub thing', price: 10000, stock: 1 });
    expect(product.currency).toBe('RUB');
  });

  it('creates products in USD and EUR and exposes the currency', async () => {
    const admin = await createAdmin();
    const usd = await create(admin.token, usdProduct);
    const eur = await create(admin.token, eurProduct);

    expect(usd.currency).toBe('USD');
    expect(eur.currency).toBe('EUR');

    const list = await request(app).get('/api/products');
    const listed = list.body.find((p: { id: number }) => p.id === usd.id);
    expect(listed).toMatchObject({ price: 999, currency: 'USD' });
    expect(await getProduct(eur.id)).toMatchObject({ currency: 'EUR' });
  });

  it('rejects an unknown currency', async () => {
    const admin = await createAdmin();
    const res = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Bitcoin thing', price: 100, currency: 'BTC', stock: 1 });
    expect(res.status).toBe(400);
  });

  it('allows the admin to change the currency of a product', async () => {
    const admin = await createAdmin();
    const product = await createProduct(admin.token, { name: 'Switchable', price: 5000, stock: 3 });

    const res = await request(app)
      .patch(`/api/products/${product.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ currency: 'EUR' });

    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('EUR');
  });
});

describe('cart keeps per-currency totals', () => {
  it('sums items per currency and reports a single total only for one currency', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const rub = await createProduct(admin.token, { name: 'Rub item', price: 10000, stock: 5 });
    const usd = await create(admin.token, usdProduct);

    await addToCart(customer.token, rub.id, 2);
    const cart = await getCart(customer.token);
    expect(cart.total).toBe(20000);
    expect(cart.totalsByCurrency).toEqual({ RUB: 20000 });

    await addToCart(customer.token, usd.id, 3);
    const mixed = await getCart(customer.token);
    expect(mixed.items).toHaveLength(2);
    expect(mixed.items.map((item) => item.currency).sort()).toEqual(['RUB', 'USD']);
    expect(mixed.total).toBeNull();
    expect(mixed.totalsByCurrency).toEqual({ RUB: 20000, USD: 2997 });
  });
});

describe('an order uses a single currency', () => {
  it('rejects checkout of a mixed-currency cart and keeps the cart intact', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const rub = await createProduct(admin.token, { name: 'Rub item', price: 10000, stock: 5 });
    const usd = await create(admin.token, usdProduct);
    await addToCart(customer.token, rub.id, 1);
    await addToCart(customer.token, usd.id, 1);

    const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${customer.token}`).send({ deliveryAddress: MOSCOW_ADDRESS });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('different currencies');
    // Nothing was deducted and the cart survived.
    expect((await getProduct(rub.id)).stock).toBe(5);
    expect((await getProduct(usd.id)).stock).toBe(10);
    expect((await getCart(customer.token)).items).toHaveLength(2);
  });

  it('creates the order in the currency of its items', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const usd = await create(admin.token, usdProduct);
    const eur = await create(admin.token, eurProduct);

    await addToCart(customer.token, usd.id, 2);
    const usdOrder = await checkout(customer.token);
    expect(usdOrder.currency).toBe('USD');
    expect(usdOrder.total).toBe(1998);

    await addToCart(customer.token, eur.id, 1);
    const eurOrder = await checkout(customer.token);
    expect(eurOrder.currency).toBe('EUR');
    expect(eurOrder.total).toBe(1500);
  });
});

describe('payments and refunds happen in the order currency', () => {
  it('charges a card in the order currency', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const usd = await create(admin.token, usdProduct);
    await addToCart(customer.token, usd.id, 1);
    const order = await checkout(customer.token);

    const res = await pay(customer.token, order.id, goodCard);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.payment.currency).toBe('USD');
    expect(res.body.payment.amount).toBe(999);
  });

  it('captures PayPal in the order currency and refunds in the same currency', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const eur = await create(admin.token, eurProduct);
    await addToCart(customer.token, eur.id, 1);
    const order = await checkout(customer.token);

    const session = await startPaypal(customer.token, order.id);
    expect(session.body.approvalUrl).toContain('currency=EUR');

    const captured = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });
    expect(captured.status).toBe(200);
    expect(captured.body.payment.currency).toBe('EUR');
    expect(captured.body.payment.amount).toBe(1500);

    const cancelled = await cancel(customer.token, order.id);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    expect(cancelled.body.refunds[0]).toMatchObject({ provider: 'paypal', amount: 1500, currency: 'EUR' });
  });

  it('refunds a card payment in the order currency', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const usd = await create(admin.token, usdProduct);
    await addToCart(customer.token, usd.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', amount: 999, currency: 'USD' });
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.currency).toBe('USD');
  });
});

describe('gateway stubs enforce the charge currency on refunds', () => {
  it('card gateway declines a refund in a different currency', () => {
    const charge = gateway.charge(10000, { cardNumber: '4242424242424242', expiry: '12/30', cvv: '123' }, 'RUB');
    expect(charge.status).toBe('succeeded');

    const wrongCurrency = gateway.refund(charge.transactionId!, 10000, 'USD');
    expect(wrongCurrency).toMatchObject({ status: 'declined', failureReason: 'currency_mismatch' });

    const sameCurrency = gateway.refund(charge.transactionId!, 10000, 'RUB');
    expect(sameCurrency.status).toBe('succeeded');
  });

  it('paypal gateway declines a refund in a different currency', () => {
    const session = paypalGateway.createPayment({ orderId: 1, amountKopecks: 5000, currency: 'EUR', description: 'x' });
    const capture = paypalGateway.capturePayment({
      paymentId: session.id,
      approvalToken: session.approvalToken,
      accountEmail: 'buyer@example.com',
      amountKopecks: 5000,
      currency: 'EUR',
    });
    expect(capture.status).toBe('succeeded');

    const wrongCurrency = paypalGateway.refund(capture.transactionId!, 5000, 'USD');
    expect(wrongCurrency).toMatchObject({ status: 'declined', failureReason: 'currency_mismatch' });

    const sameCurrency = paypalGateway.refund(capture.transactionId!, 5000, 'EUR');
    expect(sameCurrency.status).toBe('succeeded');
  });
});
