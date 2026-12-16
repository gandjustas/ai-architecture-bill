import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, DECLINED_CARD, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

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

async function orderFor(token: string, items: { productId: string; quantity: number }[]) {
  for (const item of items) {
    await t.http().post('/cart/items').set(bearer(token)).send(item).expect(201);
  }
  const res = await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201);
  return res.body;
}

describe('users', () => {
  it('registers a customer and logs in', async () => {
    const reg = await t.http().post('/auth/register').send({ email: 'Bob@Shop.test', password: 'secret-123' }).expect(201);
    expect(reg.body).toMatchObject({ email: 'bob@shop.test', role: 'customer' });
    expect(reg.body.passwordHash).toBeUndefined();

    const login = await t.http().post('/auth/login').send({ email: 'bob@shop.test', password: 'secret-123' }).expect(200);
    expect(login.body.token).toEqual(expect.any(String));
    const me = await t.http().get('/auth/me').set(bearer(login.body.token)).expect(200);
    expect(me.body).toMatchObject({ email: 'bob@shop.test', role: 'customer' });
  });

  it('rejects duplicate email, weak password and wrong credentials', async () => {
    await t.http().post('/auth/register').send({ email: 'a@shop.test', password: 'secret-123' }).expect(201);
    await t.http().post('/auth/register').send({ email: 'a@shop.test', password: 'secret-123' }).expect(409);
    await t.http().post('/auth/register').send({ email: 'b@shop.test', password: 'short' }).expect(400);
    await t.http().post('/auth/register').send({ email: 'not-an-email', password: 'secret-123' }).expect(400);
    await t.http().post('/auth/login').send({ email: 'a@shop.test', password: 'wrong-pass' }).expect(401);
  });

  it('cannot self-register as admin; requires a valid token', async () => {
    const reg = await t.http().post('/auth/register').send({ email: 'x@shop.test', password: 'secret-123', role: 'admin' }).expect(201);
    expect(reg.body.role).toBe('customer');
    await t.http().get('/orders').expect(401);
    await t.http().get('/orders').set(bearer('forged.token')).expect(401);
  });

  it('admin account has the admin role', async () => {
    const me = await t.http().get('/auth/me').set(bearer(await t.adminToken())).expect(200);
    expect(me.body.role).toBe('admin');
  });
});

describe('catalog', () => {
  it('admin creates products with price in kopecks and stock; anyone can browse', async () => {
    const p = await t.product('Keyboard', 349_990, 5);
    expect(p).toMatchObject({ name: 'Keyboard', priceKopecks: 349_990, stock: 5 });
    const list = await t.http().get('/products').expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ id: p.id, priceKopecks: 349_990, stock: 5 });
  });

  it('customers cannot manage products', async () => {
    const c = await t.customer();
    await t.http().post('/products').set(bearer(c.token)).send({ name: 'X', priceKopecks: 100, stock: 1 }).expect(403);
    const p = await t.product('Mouse', 1000, 1);
    await t.http().patch(`/products/${p.id}`).set(bearer(c.token)).send({ stock: 100 }).expect(403);
  });

  it('validates price and stock', async () => {
    const admin = bearer(await t.adminToken());
    await t.http().post('/products').set(admin).send({ name: 'X', priceKopecks: 10.5, stock: 1 }).expect(400);
    await t.http().post('/products').set(admin).send({ name: 'X', priceKopecks: 100, stock: -1 }).expect(400);
    await t.http().post('/products').set(admin).send({ name: '', priceKopecks: 100, stock: 1 }).expect(400);
  });

  it('admin updates stock', async () => {
    const p = await t.product('Mouse', 1000, 1);
    const res = await t.http().patch(`/products/${p.id}`).set(bearer(await t.adminToken())).send({ stock: 7 }).expect(200);
    expect(res.body.stock).toBe(7);
    expect(await t.stockOf(p.id)).toBe(7);
  });

  it('returns 404 for unknown product', async () => {
    await t.http().get('/products/00000000-0000-0000-0000-000000000000').expect(404);
    await t.http().get('/products/not-a-uuid').expect(404);
  });
});

describe('cart', () => {
  it('adds, changes and removes items and computes totals', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 10);
    const b = await t.product('B', 250, 10);

    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 2 }).expect(201);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 1 }).expect(201);
    let cart = await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: b.id, quantity: 4 }).expect(201);
    expect(cart.body.totalKopecks).toBe(3 * 1000 + 4 * 250);

    cart = await t.http().put(`/cart/items/${b.id}`).set(bearer(c.token)).send({ quantity: 1 }).expect(200);
    expect(cart.body.totalKopecks).toBe(3250);

    cart = await t.http().delete(`/cart/items/${a.id}`).set(bearer(c.token)).expect(200);
    expect(cart.body.items).toEqual([
      { productId: b.id, name: 'B', unitPriceKopecks: 250, quantity: 1, lineTotalKopecks: 250 },
    ]);

    const view = await t.http().get('/cart').set(bearer(c.token)).expect(200);
    expect(view.body.totalKopecks).toBe(250);
  });

  it('rejects unknown products and invalid quantities', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 10);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 }).expect(404);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 0 }).expect(400);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 1.5 }).expect(400);
    await t.http().delete(`/cart/items/${a.id}`).set(bearer(c.token)).expect(404);
  });

  it('carts are per customer', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const a = await t.product('A', 1000, 10);
    await t.http().post('/cart/items').set(bearer(c1.token)).send({ productId: a.id, quantity: 1 }).expect(201);
    const cart2 = await t.http().get('/cart').set(bearer(c2.token)).expect(200);
    expect(cart2.body.items).toEqual([]);
  });
});

describe('checkout', () => {
  it('creates an order from the cart, writes off stock and empties the cart', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 5);
    const b = await t.product('B', 199, 3);

    const order = await orderFor(c.token, [
      { productId: a.id, quantity: 2 },
      { productId: b.id, quantity: 3 },
    ]);
    expect(order).toMatchObject({ status: 'pending_payment', customerId: c.id, totalKopecks: 2 * 1000 + 3 * 199 });
    expect(order.items).toHaveLength(2);

    expect(await t.stockOf(a.id)).toBe(3);
    expect(await t.stockOf(b.id)).toBe(0);
    const cart = await t.http().get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.items).toEqual([]);
  });

  it('keeps the price snapshot even if the catalog price changes later', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 1 }]);
    await t.http().patch(`/products/${a.id}`).set(bearer(await t.adminToken())).send({ priceKopecks: 5000 }).expect(200);
    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.totalKopecks).toBe(1000);
  });

  it('fails atomically when stock is insufficient', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 5);
    const b = await t.product('B', 100, 1);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 2 }).expect(201);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: b.id, quantity: 2 }).expect(201);

    await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(409);

    expect(await t.stockOf(a.id)).toBe(5);
    expect(await t.stockOf(b.id)).toBe(1);
    const cart = await t.http().get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.items).toHaveLength(2);
    const orders = await t.http().get('/orders').set(bearer(c.token)).expect(200);
    expect(orders.body).toEqual([]);
  });

  it('rejects checkout of an empty cart', async () => {
    const c = await t.customer();
    await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(400);
  });

  it('never oversells under concurrent checkouts', async () => {
    const a = await t.product('Hot item', 1000, 3);
    const customers = await Promise.all([1, 2, 3, 4, 5].map(() => t.customer()));
    for (const c of customers) {
      await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 1 }).expect(201);
    }
    const results = await Promise.all(customers.map((c) => t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await t.stockOf(a.id)).toBe(0);
  });
});

describe('payment', () => {
  it('pays an order by card and marks it paid', async () => {
    const c = await t.customer();
    const a = await t.product('A', 15000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 2 }]);

    const pay = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    expect(pay.body).toMatchObject({ orderId: order.id, amountKopecks: 30000, status: 'succeeded', cardLast4: '4242' });
    expect(pay.body.transactionId).toEqual(expect.any(String));

    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.status).toBe('paid');
    expect(await t.stockOf(a.id)).toBe(3);
  });

  it('cannot pay twice', async () => {
    const c = await t.customer();
    const a = await t.product('A', 15000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 1 }]);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(409);
  });

  it('declined card leaves the order unpaid', async () => {
    const c = await t.customer();
    const a = await t.product('A', 15000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 1 }]);
    const pay = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(DECLINED_CARD).expect(402);
    expect(pay.body.status).toBe('declined');
    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.status).toBe('pending_payment');
    // can retry with another card
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
  });

  it('validates card details', async () => {
    const c = await t.customer();
    const a = await t.product('A', 15000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 1 }]);
    const url = `/orders/${order.id}/pay`;
    await t.http().post(url).set(bearer(c.token)).send({ ...VALID_CARD, cardNumber: '4242424242424241' }).expect(400);
    await t.http().post(url).set(bearer(c.token)).send({ ...VALID_CARD, expYear: 2020 }).expect(400);
    await t.http().post(url).set(bearer(c.token)).send({ ...VALID_CARD, cvc: '1' }).expect(400);
  });

  it("cannot pay someone else's or a cancelled order", async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const a = await t.product('A', 15000, 5);
    const order = await orderFor(c1.token, [{ productId: a.id, quantity: 1 }]);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c2.token)).send(VALID_CARD).expect(404);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c1.token)).send({ reason: 'changed my mind' }).expect(200);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c1.token)).send(VALID_CARD).expect(409);
  });
});

describe('cancellation', () => {
  it('cancels an unpaid order and returns stock', async () => {
    const c = await t.customer();
    const a = await t.product('A', 1000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 4 }]);
    expect(await t.stockOf(a.id)).toBe(1);

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.status).toBe('cancelled');
    expect(await t.stockOf(a.id)).toBe(5);

    // second cancel must not return stock twice
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(409);
    expect(await t.stockOf(a.id)).toBe(5);
  });

  it('cancelling a paid order refunds it (covered in detail by refunds.test.ts)', async () => {
    const c = await t.customer();
    const a = await t.product('A', 10000, 5);
    const order = await orderFor(c.token, [{ productId: a.id, quantity: 1 }]);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.refund).toMatchObject({ method: 'card', amountKopecks: 10000 });
    expect(await t.stockOf(a.id)).toBe(5);
  });

  it("customer cannot cancel someone else's order; admin can", async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const a = await t.product('A', 1000, 5);
    const order = await orderFor(c1.token, [{ productId: a.id, quantity: 1 }]);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c2.token)).send({ reason: 'changed my mind' }).expect(404);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(await t.adminToken())).send({ reason: 'changed my mind' }).expect(200);
    expect(await t.stockOf(a.id)).toBe(5);
  });
});

describe('order visibility', () => {
  it('customer sees only own orders, admin sees all', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const a = await t.product('A', 1000, 10);
    const o1 = await orderFor(c1.token, [{ productId: a.id, quantity: 1 }]);
    const o2 = await orderFor(c2.token, [{ productId: a.id, quantity: 2 }]);

    const list1 = await t.http().get('/orders').set(bearer(c1.token)).expect(200);
    expect(list1.body.map((o: any) => o.id)).toEqual([o1.id]);
    const list2 = await t.http().get('/orders').set(bearer(c2.token)).expect(200);
    expect(list2.body.map((o: any) => o.id)).toEqual([o2.id]);

    const all = await t.http().get('/orders').set(bearer(await t.adminToken())).expect(200);
    expect(all.body.map((o: any) => o.id).sort()).toEqual([o1.id, o2.id].sort());

    await t.http().get(`/orders/${o2.id}`).set(bearer(c1.token)).expect(404);
    await t.http().get(`/orders/${o2.id}`).set(bearer(await t.adminToken())).expect(200);
  });
});
