import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STUB_CARDS } from '../src/payment/gateway';
import {
  PASSWORD,
  TestContext,
  addToCart,
  bearer,
  card,
  createAdmin,
  createProduct,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
  uniqueEmail,
} from './helpers';

const REASON = 'Changed my mind';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestContext();
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
});

describe('auth', () => {
  it('registers a customer and returns a token', async () => {
    const res = await request(ctx.app)
      .post('/auth/register')
      .send({ email: 'Alice@Example.com', password: PASSWORD })
      .expect(201);
    expect(res.body.user).toMatchObject({ email: 'alice@example.com', role: 'customer' });
    expect(res.body.user.password_hash).toBeUndefined();
    expect(typeof res.body.token).toBe('string');

    const me = await request(ctx.app).get('/auth/me').set(bearer(res.body.token)).expect(200);
    expect(me.body.user.email).toBe('alice@example.com');
  });

  it('ignores a requested role on registration: everyone signs up as customer', async () => {
    const res = await request(ctx.app)
      .post('/auth/register')
      .send({ email: uniqueEmail(), password: PASSWORD, role: 'admin' })
      .expect(201);
    expect(res.body.user.role).toBe('customer');
  });

  it('rejects duplicate emails (case-insensitive)', async () => {
    await request(ctx.app).post('/auth/register').send({ email: 'bob@example.com', password: PASSWORD }).expect(201);
    const res = await request(ctx.app)
      .post('/auth/register')
      .send({ email: 'BOB@example.com', password: PASSWORD })
      .expect(409);
    expect(res.body.error.code).toBe('email_taken');
  });

  it('validates registration input', async () => {
    await request(ctx.app).post('/auth/register').send({ email: 'not-an-email', password: PASSWORD }).expect(400);
    await request(ctx.app).post('/auth/register').send({ email: uniqueEmail(), password: 'short' }).expect(400);
  });

  it('logs in with correct credentials only', async () => {
    const email = uniqueEmail();
    await registerCustomer(ctx.app, email);
    const ok = await request(ctx.app).post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    expect(ok.body.token).toBeTruthy();
    await request(ctx.app).post('/auth/login').send({ email, password: 'wrong-password' }).expect(401);
    await request(ctx.app).post('/auth/login').send({ email: 'nobody@example.com', password: PASSWORD }).expect(401);
  });

  it('requires a valid token for protected routes', async () => {
    await request(ctx.app).get('/auth/me').expect(401);
    await request(ctx.app).get('/cart').set(bearer('garbage')).expect(401);
    await request(ctx.app).get('/orders').expect(401);
  });
});

describe('products', () => {
  it('lists products publicly with price in minor units and stock', async () => {
    const admin = await createAdmin(ctx);
    await createProduct(ctx.app, admin.token, { name: 'Tea', priceMinor: 19990, stock: 5 });
    const res = await request(ctx.app).get('/products').expect(200);
    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0]).toMatchObject({ name: 'Tea', priceMinor: 19990, stock: 5 });
  });

  it('only admins can create and update products', async () => {
    const customer = await registerCustomer(ctx.app);
    await request(ctx.app)
      .post('/products')
      .set(bearer(customer.token))
      .send({ name: 'X', priceMinor: 100, stock: 1 })
      .expect(403);

    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 1 });
    await request(ctx.app).patch(`/products/${p.id}`).set(bearer(customer.token)).send({ stock: 50 }).expect(403);
    const upd = await request(ctx.app)
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ stock: 50, priceMinor: 250 })
      .expect(200);
    expect(upd.body.product).toMatchObject({ stock: 50, priceMinor: 250 });
  });

  it('rejects non-integer or negative prices and stock', async () => {
    const admin = await createAdmin(ctx);
    for (const body of [
      { name: 'X', priceMinor: 10.5, stock: 1 },
      { name: 'X', priceMinor: -1, stock: 1 },
      { name: 'X', priceMinor: 100, stock: -1 },
      { name: 'X', priceMinor: '100', stock: 1 },
    ]) {
      await request(ctx.app).post('/products').set(bearer(admin.token)).send(body).expect(400);
    }
  });

  it('returns 404 for unknown product', async () => {
    await request(ctx.app).get('/products/999').expect(404);
    await request(ctx.app).get('/products/abc').expect(400);
  });
});

describe('cart', () => {
  it('adds, updates and removes items and computes totals', async () => {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { name: 'A', priceMinor: 1050, stock: 10 });
    const b = await createProduct(ctx.app, admin.token, { name: 'B', priceMinor: 299, stock: 10 });
    const c = await registerCustomer(ctx.app);

    await addToCart(ctx.app, c.token, a.id, 2).then((r) => expect(r.status).toBe(200));
    const res = await addToCart(ctx.app, c.token, b.id, 3);
    expect(res.body.cart.totalMinor).toBe(2 * 1050 + 3 * 299);

    const upd = await addToCart(ctx.app, c.token, a.id, 1);
    expect(upd.body.cart.items.find((i: { productId: number }) => i.productId === a.id).quantity).toBe(1);
    expect(upd.body.cart.totalMinor).toBe(1050 + 3 * 299);

    const del = await request(ctx.app).delete(`/cart/items/${b.id}`).set(bearer(c.token)).expect(200);
    expect(del.body.cart.items).toHaveLength(1);
    expect(del.body.cart.totalMinor).toBe(1050);
  });

  it('carts are per user', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 10 });
    const c1 = await registerCustomer(ctx.app);
    const c2 = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c1.token, p.id, 2);
    const res = await request(ctx.app).get('/cart').set(bearer(c2.token)).expect(200);
    expect(res.body.cart.items).toEqual([]);
  });

  it('rejects unknown products, bad quantities and quantities above stock', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 3 });
    const c = await registerCustomer(ctx.app);
    expect((await addToCart(ctx.app, c.token, 9999, 1)).status).toBe(404);
    expect((await addToCart(ctx.app, c.token, p.id, 0)).status).toBe(400);
    expect((await addToCart(ctx.app, c.token, p.id, 1.5)).status).toBe(400);
    const over = await addToCart(ctx.app, c.token, p.id, 4);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('insufficient_stock');
  });
});

describe('placing orders', () => {
  it('creates an order from the cart, decrements stock and empties the cart', async () => {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { name: 'A', priceMinor: 1000, stock: 5 });
    const b = await createProduct(ctx.app, admin.token, { name: 'B', priceMinor: 250, stock: 2 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, a.id, 3);
    await addToCart(ctx.app, c.token, b.id, 2);

    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).expect(201);
    expect(res.body.order).toMatchObject({ status: 'pending', totalMinor: 3500, userId: c.user.id });
    expect(res.body.order.items).toHaveLength(2);

    expect(await stockOf(ctx.app, a.id)).toBe(2);
    expect(await stockOf(ctx.app, b.id)).toBe(0);
    const cart = await request(ctx.app).get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.cart.items).toEqual([]);
  });

  it('keeps the price at order time even if the product price changes later', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, p.id, 1);
    const order = (await request(ctx.app).post('/orders').set(bearer(c.token)).expect(201)).body.order;
    await request(ctx.app).patch(`/products/${p.id}`).set(bearer(admin.token)).send({ priceMinor: 5000 }).expect(200);
    const again = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(again.body.order.totalMinor).toBe(1000);
    expect(again.body.order.items[0].priceMinor).toBe(1000);
  });

  it('rejects an empty cart', async () => {
    const c = await registerCustomer(ctx.app);
    await request(ctx.app).post('/orders').set(bearer(c.token)).expect(400);
  });

  it('rejects the order when stock ran out after adding to cart, changing nothing', async () => {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 5 });
    const b = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 5 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, a.id, 2);
    await addToCart(ctx.app, c.token, b.id, 4);
    await request(ctx.app).patch(`/products/${b.id}`).set(bearer(admin.token)).send({ stock: 3 }).expect(200);

    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).expect(409);
    expect(res.body.error.code).toBe('insufficient_stock');
    expect(res.body.error.details).toEqual([expect.objectContaining({ productId: b.id, requested: 4, available: 3 })]);
    expect(await stockOf(ctx.app, a.id)).toBe(5);
    expect(await stockOf(ctx.app, b.id)).toBe(3);
    const cart = await request(ctx.app).get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.cart.items).toHaveLength(2);
  });

  it('never oversells under concurrent checkouts', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 3 });
    const customers = await Promise.all(Array.from({ length: 6 }, () => registerCustomer(ctx.app)));
    for (const c of customers) await addToCart(ctx.app, c.token, p.id, 1);

    const results = await Promise.all(customers.map((c) => request(ctx.app).post('/orders').set(bearer(c.token))));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201, 201, 409, 409, 409]);
    expect(await stockOf(ctx.app, p.id)).toBe(0);
  });

  it('does not create two orders from the same cart on concurrent checkout', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 10 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, p.id, 2);
    const results = await Promise.all([1, 2, 3].map(() => request(ctx.app).post('/orders').set(bearer(c.token))));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await stockOf(ctx.app, p.id)).toBe(8);
  });
});

describe('payment', () => {
  async function pendingOrder(priceMinor = 19999, quantity = 2) {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor, stock: 10 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, p.id, quantity);
    const order = (await request(ctx.app).post('/orders').set(bearer(c.token)).expect(201)).body.order;
    return { admin, product: p, customer: c, order };
  }

  it('pays a pending order by card', async () => {
    const { customer, order } = await pendingOrder();
    const res = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card('4242 4242 4242 4242') })
      .expect(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.order.paidAt).toBeTruthy();
    expect(res.body.payment).toMatchObject({ method: 'card', status: 'succeeded', amountMinor: 39998, cardLast4: '4242' });
    expect(res.body.payment.transactionId).toMatch(/^stub_/);

    const stored = await ctx.pool.query('SELECT * FROM payments WHERE order_id = $1', [order.id]);
    expect(JSON.stringify(stored.rows)).not.toContain('4242424242424242');
  });

  it('a declined payment leaves the order pending and can be retried', async () => {
    const { customer, order } = await pendingOrder();
    const declined = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card(STUB_CARDS.declined) })
      .expect(402);
    expect(declined.body.error.code).toBe('payment_declined');
    expect(declined.body.error.details.reason).toBe('card_declined');

    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
    expect(after.body.order.payments).toHaveLength(1);
    expect(after.body.order.payments[0].status).toBe('declined');

    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }).expect(200);
  });

  it('accepts the original body shape without "method" as a card payment', async () => {
    const { customer, order } = await pendingOrder();
    const res = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ card: card() }).expect(200);
    expect(res.body.payment.method).toBe('card');
  });

  it('validates card data', async () => {
    const { customer, order } = await pendingOrder();
    const pay = (c: unknown) => request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: c });
    expect((await pay({ ...card(), number: '4242424242424241' })).status).toBe(400); // Luhn
    expect((await pay({ ...card(), number: 'abcd' })).status).toBe(400);
    expect((await pay({ ...card(), expYear: 2020 })).status).toBe(400); // expired
    expect((await pay({ ...card(), cvc: '1' })).status).toBe(400);
    expect((await pay(undefined)).status).toBe(400);
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
    expect(after.body.order.payments).toHaveLength(0);
  });

  it('cannot pay twice or pay a cancelled order', async () => {
    const { customer, order } = await pendingOrder();
    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }).expect(200);
    const again = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }).expect(409);
    expect(again.body.error.code).toBe('order_already_paid');

    const second = await pendingOrder();
    await request(ctx.app).post(`/orders/${second.order.id}/cancel`).set(bearer(second.customer.token)).send({ reason: REASON }).expect(200);
    const res = await request(ctx.app)
      .post(`/orders/${second.order.id}/pay`)
      .set(bearer(second.customer.token))
      .send({ method: 'card', card: card() })
      .expect(409);
    expect(res.body.error.code).toBe('order_cancelled');
  });

  it('charges only once under concurrent pay requests', async () => {
    const { customer, order } = await pendingOrder();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM payments WHERE order_id = $1 AND status = 'succeeded'`, [order.id]);
    expect(rows[0].n).toBe(1);
  });

  it("other customers cannot pay someone else's order", async () => {
    const { order } = await pendingOrder();
    const stranger = await registerCustomer(ctx.app);
    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(stranger.token)).send({ method: 'card', card: card() }).expect(404);
    await request(ctx.app).post('/orders/9999/pay').set(bearer(stranger.token)).send({ method: 'card', card: card() }).expect(404);
  });
});

describe('cancellation', () => {
  async function setup() {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { priceMinor: 5000, stock: 5 });
    const b = await createProduct(ctx.app, admin.token, { priceMinor: 7000, stock: 3 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, a.id, 2);
    await addToCart(ctx.app, c.token, b.id, 3);
    const order = (await request(ctx.app).post('/orders').set(bearer(c.token)).expect(201)).body.order;
    return { admin, a, b, customer: c, order };
  }

  it('cancels an unpaid order and returns stock', async () => {
    const { a, b, customer, order } = await setup();
    expect(await stockOf(ctx.app, a.id)).toBe(3);
    expect(await stockOf(ctx.app, b.id)).toBe(0);

    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.cancelledAt).toBeTruthy();
    expect(await stockOf(ctx.app, a.id)).toBe(5);
    expect(await stockOf(ctx.app, b.id)).toBe(3);
  });

  it('cannot cancel twice (stock is returned only once)', async () => {
    const { a, customer, order } = await setup();
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    const again = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(409);
    expect(again.body.error.code).toBe('order_cancelled');
    expect(await stockOf(ctx.app, a.id)).toBe(5);
  });

  it('cancelling a paid order refunds it and returns stock (details in refunds.test.ts)', async () => {
    const { a, customer, order } = await setup();
    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }).expect(200);
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refunds[0]).toMatchObject({ status: 'succeeded', method: 'card', amountMinor: order.totalMinor });
    expect(await stockOf(ctx.app, a.id)).toBe(5);
  });

  it('concurrent cancel and pay: the order ends cancelled, any payment is refunded, stock is back', async () => {
    const { a, customer, order } = await setup();
    const [pay, cancel] = await Promise.all([
      request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }),
      request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }),
    ]);
    expect(cancel.status).toBe(200);
    const final = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(final.body.order.status).toBe('cancelled');
    expect(await stockOf(ctx.app, a.id)).toBe(5);
    if (pay.status === 200) {
      // Paid first, then cancelled: the money went back.
      expect(final.body.order.refunds).toEqual([expect.objectContaining({ status: 'succeeded' })]);
    } else {
      expect(pay.status).toBe(409);
      expect(final.body.order.refunds).toEqual([]);
    }
  });

  it("customers cannot cancel others' orders; admins can cancel any", async () => {
    const { admin, a, order } = await setup();
    const stranger = await registerCustomer(ctx.app);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(stranger.token)).send({ reason: REASON }).expect(404);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(admin.token)).send({ reason: REASON }).expect(200);
    expect(await stockOf(ctx.app, a.id)).toBe(5);
  });
});

describe('order visibility', () => {
  it('customers see only their own orders, admins see all', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 100 });
    const c1 = await registerCustomer(ctx.app);
    const c2 = await registerCustomer(ctx.app);

    const place = async (token: string) => {
      await addToCart(ctx.app, token, p.id, 1);
      return (await request(ctx.app).post('/orders').set(bearer(token)).expect(201)).body.order;
    };
    const o1 = await place(c1.token);
    const o2 = await place(c1.token);
    const o3 = await place(c2.token);

    const mine = await request(ctx.app).get('/orders').set(bearer(c1.token)).expect(200);
    expect(mine.body.orders.map((o: { id: number }) => o.id).sort()).toEqual([o1.id, o2.id].sort());

    const theirs = await request(ctx.app).get('/orders').set(bearer(c2.token)).expect(200);
    expect(theirs.body.orders.map((o: { id: number }) => o.id)).toEqual([o3.id]);

    await request(ctx.app).get(`/orders/${o3.id}`).set(bearer(c1.token)).expect(404);
    await request(ctx.app).get(`/orders/${o1.id}`).set(bearer(c1.token)).expect(200);

    const all = await request(ctx.app).get('/orders').set(bearer(admin.token)).expect(200);
    expect(all.body.orders).toHaveLength(3);
    await request(ctx.app).get(`/orders/${o3.id}`).set(bearer(admin.token)).expect(200);

    await request(ctx.app).post(`/orders/${o2.id}/cancel`).set(bearer(c1.token)).send({ reason: REASON }).expect(200);
    const cancelled = await request(ctx.app).get('/orders?status=cancelled').set(bearer(admin.token)).expect(200);
    expect(cancelled.body.orders.map((o: { id: number }) => o.id)).toEqual([o2.id]);
  });
});

describe('user administration', () => {
  it('admins can promote users; customers cannot', async () => {
    const admin = await createAdmin(ctx);
    const c = await registerCustomer(ctx.app);
    await request(ctx.app).get('/users').set(bearer(c.token)).expect(403);
    await request(ctx.app).patch(`/users/${c.user.id}/role`).set(bearer(c.token)).send({ role: 'admin' }).expect(403);

    await request(ctx.app).patch(`/users/${c.user.id}/role`).set(bearer(admin.token)).send({ role: 'admin' }).expect(200);
    // The role is re-read on every request, so the existing token now has admin rights.
    await request(ctx.app).get('/users').set(bearer(c.token)).expect(200);
  });
});
