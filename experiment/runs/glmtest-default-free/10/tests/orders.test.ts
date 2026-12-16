import { describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  addToCart,
  app,
  cancel,
  MOSCOW_ADDRESS,
  checkout,
  createAdmin,
  createProduct,
  declinedCard,
  getCart,
  getOrder,
  getProduct,
  goodCard,
  pay,
  registerUser,
  uniqueEmail,
} from './helpers';

describe('POST /api/orders (checkout)', () => {
  it('creates an order from the cart, deducts stock and clears the cart', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { name: 'Lamp', price: 120000, stock: 5 });
    await addToCart(customer.token, product.id, 2);

    const order = await checkout(customer.token);

    expect(order.status).toBe('pending_payment');
    expect(order.total).toBe(240000);
    expect(order.userId).toBe(customer.user.id);
    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({
      productId: product.id,
      name: 'Lamp',
      unitPrice: 120000,
      quantity: 2,
      lineTotal: 240000,
    });

    // Stock was deducted.
    expect((await getProduct(product.id)).stock).toBe(3);
    // Cart was emptied.
    expect(await getCart(customer.token)).toEqual({ items: [], total: 0, totalsByCurrency: {} });
  });

  it('combines several products and quantities into the total', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const cheap = await createProduct(admin.token, { name: 'Pen', price: 1500, stock: 50 });
    const pricey = await createProduct(admin.token, { name: 'Backpack', price: 459900, stock: 3 });

    await addToCart(customer.token, cheap.id, 10);
    await addToCart(customer.token, pricey.id, 1);

    const order = await checkout(customer.token);
    expect(order.total).toBe(1500 * 10 + 459900);
    expect(order.items).toHaveLength(2);
  });

  it('rejects checkout with an empty cart', async () => {
    const customer = await registerUser();
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ deliveryAddress: MOSCOW_ADDRESS });
    expect(res.status).toBe(400);
  });

  it('rejects checkout when stock became insufficient and keeps the cart intact', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 3);

    // Someone (admin) reduced the available stock after the item was added to the cart.
    await request(app)
      .patch(`/api/products/${product.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ stock: 2 });

    const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${customer.token}`).send({ deliveryAddress: MOSCOW_ADDRESS });
    expect(res.status).toBe(409);

    // Nothing was deducted and the cart survived.
    expect((await getProduct(product.id)).stock).toBe(2);
    const cart = await getCart(customer.token);
    expect(cart.items).toHaveLength(1);
  });

  it('prices the order by the price snapshot, not by later price changes', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 50000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    await request(app)
      .patch(`/api/products/${product.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ price: 99000 });

    const res = await getOrder(customer.token, order.id);
    expect(res.body.items[0].unitPrice).toBe(50000);
    expect(res.body.total).toBe(50000);
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/orders');
    expect(res.status).toBe(401);
  });

  it('does not oversell when two customers check out the last unit simultaneously', async () => {
    const admin = await createAdmin();
    const alice = await registerUser();
    const bob = await registerUser();
    const product = await createProduct(admin.token, { price: 70000, stock: 1 });

    await addToCart(alice.token, product.id, 1);
    await addToCart(bob.token, product.id, 1);

    const [aliceRes, bobRes] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ deliveryAddress: MOSCOW_ADDRESS }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ deliveryAddress: MOSCOW_ADDRESS }),
    ]);

    const statuses = [aliceRes.status, bobRes.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect((await getProduct(product.id)).stock).toBe(0);
  });
});

describe('POST /api/orders/:id/pay', () => {
  it('pays an unpaid order and marks it as paid', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 300000, stock: 2 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    const res = await pay(customer.token, order.id, goodCard);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.payment.status).toBe('succeeded');
    expect(res.body.payment.method).toBe('card');
    expect(res.body.payment.transactionId).toMatch(/^txn_/);
    expect(res.body.payment.cardLast4).toBe('4242');
    expect(res.body.payment.amount).toBe(300000);

    // Stock stays deducted after a successful payment.
    expect((await getProduct(product.id)).stock).toBe(1);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
  });

  it('declines a bad card, keeps the order unpaid and records the attempt', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 50000, stock: 1 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    const res = await pay(customer.token, order.id, declinedCard);

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('pending_payment');
    expect(res.body.payment.status).toBe('declined');

    // The buyer can retry with a valid card.
    const retry = await pay(customer.token, order.id, goodCard);
    expect(retry.status).toBe(200);
    expect(retry.body.order.status).toBe('paid');

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.payments).toHaveLength(2);
  });

  it('rejects paying an already paid order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const res = await pay(customer.token, order.id, goodCard);
    expect(res.status).toBe(409);
  });

  it('rejects paying a cancelled order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await cancel(customer.token, order.id);

    const res = await pay(customer.token, order.id, goodCard);
    expect(res.status).toBe(409);
  });

  it('validates card details', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    const badBodies = [
      { method: 'card', cardNumber: '4242', expiry: '12/30', cvv: '123' }, // too short
      { method: 'card', cardNumber: '4242424242424242', expiry: '13/30', cvv: '123' }, // bad month
      { method: 'card', cardNumber: '4242424242424242', expiry: '12/30', cvv: '12' }, // short cvv
      { method: 'card', cardNumber: 'abcd424242424242', expiry: '12/30', cvv: '123' }, // not digits
      { method: 'card', expiry: '12/30', cvv: '123' }, // missing number
      { cardNumber: '4242424242424242', expiry: '12/30', cvv: '123' }, // method not chosen
      { method: 'crypto' }, // unknown payment method
    ];

    for (const body of badBodies) {
      const res = await pay(customer.token, order.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('pending_payment');
  });

  it('only the owner can pay for an order', async () => {
    const admin = await createAdmin();
    const owner = await registerUser();
    const stranger = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(owner.token, product.id, 1);
    const order = await checkout(owner.token);

    const res = await pay(stranger.token, order.id, goodCard);
    expect(res.status).toBe(404);
    expect((await getOrder(owner.token, order.id)).body.status).toBe('pending_payment');
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/orders/1/pay').send(goodCard);
    expect(res.status).toBe(401);
  });
});

describe('POST /api/orders/:id/cancel', () => {
  it('cancels an unpaid order and returns stock to the warehouse', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 80000, stock: 4 });
    await addToCart(customer.token, product.id, 2);
    const order = await checkout(customer.token);
    expect((await getProduct(product.id)).stock).toBe(2);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect((await getProduct(product.id)).stock).toBe(4);
  });

  it('restores stock for every product in the order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const a = await createProduct(admin.token, { price: 10000, stock: 10 });
    const b = await createProduct(admin.token, { price: 20000, stock: 10 });
    await addToCart(customer.token, a.id, 3);
    await addToCart(customer.token, b.id, 2);
    const order = await checkout(customer.token);

    await cancel(customer.token, order.id);

    expect((await getProduct(a.id)).stock).toBe(10);
    expect((await getProduct(b.id)).stock).toBe(10);
  });

  it('cancels a paid order and refunds the money via the card gateway', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const res = await cancel(customer.token, order.id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', status: 'succeeded', amount: 10000 });

    // Stock is returned after the refund as well.
    expect((await getProduct(product.id)).stock).toBe(5);
  });

  it('rejects cancelling an already cancelled order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await cancel(customer.token, order.id);

    const res = await cancel(customer.token, order.id);
    expect(res.status).toBe(409);
    // Stock is restored only once.
    expect((await getProduct(product.id)).stock).toBe(5);
  });

  it('only the owner can cancel an order', async () => {
    const admin = await createAdmin();
    const owner = await registerUser();
    const stranger = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(owner.token, product.id, 1);
    const order = await checkout(owner.token);

    const res = await cancel(stranger.token, order.id);
    expect(res.status).toBe(404);
    expect((await getProduct(product.id)).stock).toBe(4);
  });

  it('returns 404 for an unknown order', async () => {
    const customer = await registerUser();
    const res = await cancel(customer.token, 999999);
    expect(res.status).toBe(404);
  });
});

describe('order visibility', () => {
  it('a customer sees only their own orders', async () => {
    const admin = await createAdmin();
    const alice = await registerUser({ email: uniqueEmail('alice') });
    const bob = await registerUser({ email: uniqueEmail('bob') });
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });

    await addToCart(alice.token, product.id, 1);
    const aliceOrder = await checkout(alice.token);
    await addToCart(bob.token, product.id, 2);
    const bobOrder = await checkout(bob.token);

    const res = await request(app).get('/api/orders').set('Authorization', `Bearer ${alice.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].id).toBe(aliceOrder.id);
    expect(res.body[0].id).not.toBe(bobOrder.id);
  });

  it('an admin sees all orders', async () => {
    const admin = await createAdmin();
    const alice = await registerUser();
    const bob = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });

    await addToCart(alice.token, product.id, 1);
    const aliceOrder = await checkout(alice.token);
    await addToCart(bob.token, product.id, 2);
    const bobOrder = await checkout(bob.token);

    const res = await request(app).get('/api/orders').set('Authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    const ids = res.body.map((o: { id: number }) => o.id).sort((a: number, b: number) => a - b);
    expect(ids).toEqual([aliceOrder.id, bobOrder.id].sort((a, b) => a - b));
  });

  it('a customer cannot fetch someone else\u2019s order, an admin can', async () => {
    const admin = await createAdmin();
    const alice = await registerUser();
    const bob = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });

    await addToCart(bob.token, product.id, 1);
    const bobOrder = await checkout(bob.token);

    const strangerRes = await getOrder(alice.token, bobOrder.id);
    expect(strangerRes.status).toBe(404);

    const adminRes = await getOrder(admin.token, bobOrder.id);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.userId).toBe(bob.user.id);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/orders');
    expect(res.status).toBe(401);
  });
});
