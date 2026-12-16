import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DECLINED_TEST_CARD } from '../src/payment';
import { bearer, createProduct, loginAdmin, registerCustomer, setupTestApp, stockOf, VALID_CARD, ADDRESS } from './helpers';

const ctx = setupTestApp();

async function orderWith(token: string, items: Array<{ productId: number; quantity: number }>) {
  for (const it of items) {
    const r = await request(ctx.app).post('/cart/items').set(bearer(token)).send(it);
    if (r.status !== 200) throw new Error(`add to cart failed: ${JSON.stringify(r.body)}`);
  }
  return request(ctx.app).post('/orders').set(bearer(token)).send({ shippingAddress: ADDRESS });
}

describe('checkout', () => {
  it('creates a pending order from the cart, deducts stock and empties the cart', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { name: 'A', priceKopecks: 1999, stock: 10 });
    const b = await createProduct(ctx, admin.token, { name: 'B', priceKopecks: 500, stock: 3 });
    const c = await registerCustomer(ctx);

    const res = await orderWith(c.token, [
      { productId: a.id, quantity: 2 },
      { productId: b.id, quantity: 3 },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ status: 'pending', userId: c.id, totalKopecks: 2 * 1999 + 3 * 500 });
    expect(res.body.order.items).toEqual([
      { productId: a.id, name: 'A', priceKopecks: 1999, quantity: 2, lineTotalKopecks: 3998, returnedQuantity: 0 },
      { productId: b.id, name: 'B', priceKopecks: 500, quantity: 3, lineTotalKopecks: 1500, returnedQuantity: 0 },
    ]);

    expect(await stockOf(ctx, a.id)).toBe(8);
    expect(await stockOf(ctx, b.id)).toBe(0);
    const cart = await request(ctx.app).get('/cart').set(bearer(c.token));
    expect(cart.body.items).toHaveLength(0);
  });

  it('keeps the purchase price even if the product price changes later', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 1000, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 1 }])).body.order;
    await request(ctx.app).patch(`/products/${a.id}`).set(bearer(admin.token)).send({ priceKopecks: 5000 });
    const res = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(c.token));
    expect(res.body.order.totalKopecks).toBe(1000);
  });

  it('rejects an empty cart', async () => {
    const c = await registerCustomer(ctx);
    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).send({ shippingAddress: ADDRESS });
    expect(res.status).toBe(400);
  });

  it('fails atomically when stock became insufficient after adding to cart', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const b = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const c = await registerCustomer(ctx);
    await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 2 });
    await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: b.id, quantity: 4 });
    await request(ctx.app).patch(`/products/${b.id}`).set(bearer(admin.token)).send({ stock: 3 });

    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).send({ shippingAddress: ADDRESS });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('insufficient_stock');
    // Nothing was deducted, cart preserved, no order created.
    expect(await stockOf(ctx, a.id)).toBe(5);
    expect(await stockOf(ctx, b.id)).toBe(3);
    expect((await request(ctx.app).get('/cart').set(bearer(c.token))).body.items).toHaveLength(2);
    expect((await request(ctx.app).get('/orders').set(bearer(c.token))).body.orders).toHaveLength(0);
  });

  it('does not oversell under concurrent checkouts', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 3 });
    const customers = await Promise.all(Array.from({ length: 6 }, () => registerCustomer(ctx)));
    for (const c of customers) {
      await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 1 });
    }
    const results = await Promise.all(customers.map((c) => request(ctx.app).post('/orders').set(bearer(c.token)).send({ shippingAddress: ADDRESS })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await stockOf(ctx, a.id)).toBe(0);
  });
});

describe('payment', () => {
  it('pays a pending order by card', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 12345, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 2 }])).body.order;

    const res = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.order.paidAt).not.toBeNull();

    const { rows } = await ctx.pool.query('SELECT * FROM payments WHERE order_id = $1', [order.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'succeeded', amount_kopecks: 24690, card_last4: '4242' });
    expect(rows[0].transaction_id).toMatch(/^stub_/);
    expect(await stockOf(ctx, a.id)).toBe(3);
  });

  it('cannot pay twice', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 10000, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 1 }])).body.order;
    const pay = () => request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD);
    const results = await Promise.all([pay(), pay(), pay()]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM payments WHERE status = 'succeeded'");
    expect(rows[0].n).toBe(1);
  });

  it('a declined card leaves the order pending and payable later', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 10000, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 1 }])).body.order;

    const declined = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(c.token))
      .send({ ...VALID_CARD, cardNumber: DECLINED_TEST_CARD });
    expect(declined.status).toBe(402);
    expect(declined.body.error.code).toBe('payment_declined');
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(c.token));
    expect(after.body.order.status).toBe('pending');

    const ok = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD);
    expect(ok.status).toBe(200);
    expect(ok.body.order.status).toBe('paid');
  });

  it('validates card details', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 1 }])).body.order;
    const pay = (card: object) => request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(card);
    expect((await pay({ ...VALID_CARD, cardNumber: '4242424242424241' })).status).toBe(400); // Luhn
    expect((await pay({ ...VALID_CARD, expYear: 2020 })).status).toBe(400); // expired
    expect((await pay({ ...VALID_CARD, expMonth: 13 })).status).toBe(400);
    expect((await pay({ ...VALID_CARD, cvc: '12' })).status).toBe(400);
    expect((await pay({})).status).toBe(400);
  });

  it('only the owner can pay; others get 404', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const owner = await registerCustomer(ctx);
    const other = await registerCustomer(ctx);
    const order = (await orderWith(owner.token, [{ productId: a.id, quantity: 1 }])).body.order;
    expect((await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(other.token)).send(VALID_CARD)).status).toBe(404);
    expect((await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(admin.token)).send(VALID_CARD)).status).toBe(403);
  });

  it('cannot pay a cancelled order', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 1 }])).body.order;
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'Changed my mind' });
    const res = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD);
    expect(res.status).toBe(409);
  });
});

describe('cancellation', () => {
  it('cancels an unpaid order and returns stock', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const b = await createProduct(ctx, admin.token, { priceKopecks: 200, stock: 2 });
    const c = await registerCustomer(ctx);
    const order = (
      await orderWith(c.token, [
        { productId: a.id, quantity: 3 },
        { productId: b.id, quantity: 2 },
      ])
    ).body.order;
    expect(await stockOf(ctx, a.id)).toBe(2);
    expect(await stockOf(ctx, b.id)).toBe(0);

    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.cancelledAt).not.toBeNull();
    expect(await stockOf(ctx, a.id)).toBe(5);
    expect(await stockOf(ctx, b.id)).toBe(2);
  });

  it('cannot cancel twice (stock is returned only once)', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 2 }])).body.order;
    const cancel = () => request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'Changed my mind' });
    const results = await Promise.all([cancel(), cancel(), cancel()]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await stockOf(ctx, a.id)).toBe(5);
  });

  // Requirement changed: paid orders can now be cancelled with a refund (see refunds.test.ts);
  // only delivered orders cannot be cancelled.
  it('cancelling an unpaid order creates no refund', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const c = await registerCustomer(ctx);
    const order = (await orderWith(c.token, [{ productId: a.id, quantity: 2 }])).body.order;
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
    expect(res.body.order.refundedAt).toBeNull();
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM refunds');
    expect(rows[0].n).toBe(0);
  });

  it('another customer cannot cancel; admin can', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5 });
    const owner = await registerCustomer(ctx);
    const other = await registerCustomer(ctx);
    const order = (await orderWith(owner.token, [{ productId: a.id, quantity: 1 }])).body.order;
    expect((await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(other.token)).send({ reason: 'Changed my mind' })).status).toBe(404);
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(admin.token)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(await stockOf(ctx, a.id)).toBe(5);
  });
});

describe('order visibility', () => {
  it('customer sees only own orders, admin sees all', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 10 });
    const c1 = await registerCustomer(ctx);
    const c2 = await registerCustomer(ctx);
    const o1 = (await orderWith(c1.token, [{ productId: a.id, quantity: 1 }])).body.order;
    const o2 = (await orderWith(c2.token, [{ productId: a.id, quantity: 2 }])).body.order;
    const o3 = (await orderWith(c1.token, [{ productId: a.id, quantity: 3 }])).body.order;

    const mine1 = await request(ctx.app).get('/orders').set(bearer(c1.token));
    expect(mine1.body.orders.map((o: { id: number }) => o.id).sort()).toEqual([o1.id, o3.id].sort());
    const mine2 = await request(ctx.app).get('/orders').set(bearer(c2.token));
    expect(mine2.body.orders.map((o: { id: number }) => o.id)).toEqual([o2.id]);

    const all = await request(ctx.app).get('/orders').set(bearer(admin.token));
    expect(all.body.orders).toHaveLength(3);
    expect(all.body.orders[0].items.length).toBeGreaterThan(0);

    expect((await request(ctx.app).get(`/orders/${o2.id}`).set(bearer(c1.token))).status).toBe(404);
    expect((await request(ctx.app).get(`/orders/${o2.id}`).set(bearer(c2.token))).status).toBe(200);
    expect((await request(ctx.app).get(`/orders/${o2.id}`).set(bearer(admin.token))).status).toBe(200);
  });
});
