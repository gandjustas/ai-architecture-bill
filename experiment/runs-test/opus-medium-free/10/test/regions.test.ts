import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { addressIn, ADDRESS, bearer, createProduct, loginAdmin, loginAs, registerCustomer, setupTestApp, stockOf, VALID_CARD } from './helpers';

const ctx = setupTestApp({ paymentGateway: new StubPaymentGateway() });

const get = (path: string, token: string) => request(ctx.app).get(path).set(bearer(token));
const post = (path: string, token: string, body: object = {}) => request(ctx.app).post(path).set(bearer(token)).send(body);

/** Orders shipped to two regions (MOW, SPB), one paid and one pending in each, plus staff from both regions. */
async function world() {
  const admin = await loginAdmin(ctx, 'MOW');
  const product = await createProduct(ctx, admin.token, { priceKopecks: 20000, stock: 50 });
  const alice = await registerCustomer(ctx);
  const bob = await registerCustomer(ctx);
  const order = async (token: string, region: string) => {
    await post('/cart/items', token, { productId: product.id, quantity: 1 });
    const res = await post('/orders', token, { shippingAddress: addressIn(region) });
    expect(res.status).toBe(201);
    return res.body.order as { id: number; shippingRegion: string };
  };
  const mowPaid = await order(alice.token, 'MOW');
  expect((await post(`/orders/${mowPaid.id}/pay`, alice.token, VALID_CARD)).status).toBe(200);
  const mowPending = await order(bob.token, 'MOW');
  const spbPaid = await order(alice.token, 'SPB');
  expect((await post(`/orders/${spbPaid.id}/pay`, alice.token, VALID_CARD)).status).toBe(200);
  const spbPending = await order(bob.token, 'SPB');
  return { admin, product, alice, bob, mowPaid, mowPending, spbPaid, spbPending };
}

const ids = (list: { id: number }[]) => list.map((o) => o.id).sort((a, b) => a - b);

describe('shipping address at checkout', () => {
  it('is required and its region becomes the order region', async () => {
    const admin = await loginAdmin(ctx);
    const product = await createProduct(ctx, admin.token, { priceKopecks: 20000, stock: 5 });
    const buyer = await registerCustomer(ctx);
    await post('/cart/items', buyer.token, { productId: product.id, quantity: 1 });

    const missing = await post('/orders', buyer.token, {});
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toMatch(/shippingAddress/);
    const badRegion = await post('/orders', buyer.token, { shippingAddress: { ...ADDRESS, region: 'Москва!' } });
    expect(badRegion.status).toBe(400);
    const noCity = await post('/orders', buyer.token, { shippingAddress: { region: 'SPB', line1: 'Невский, 1' } });
    expect(noCity.status).toBe(400);
    expect(await stockOf(ctx, product.id)).toBe(5);

    const ok = await post('/orders', buyer.token, {
      shippingAddress: { region: ' spb ', city: 'Санкт-Петербург', line1: 'Невский пр., 1', postalCode: '191186' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.order.shippingRegion).toBe('SPB');
    expect(ok.body.order.shippingAddress).toEqual({
      region: 'SPB', city: 'Санкт-Петербург', line1: 'Невский пр., 1', postalCode: '191186',
    });
    expect((await get(`/orders/${ok.body.order.id}`, buyer.token)).body.order.shippingRegion).toBe('SPB');
  });

  it('a buyer may register with a region; the order region still comes from the address', async () => {
    const reg = await request(ctx.app).post('/auth/register').send({ email: 'r@example.com', password: 'password123', region: 'ekb' });
    expect(reg.status).toBe(201);
    expect(reg.body.user.region).toBe('EKB');
    expect((await get('/auth/me', reg.body.token)).body.user.region).toBe('EKB');
    const bad = await request(ctx.app).post('/auth/register').send({ email: 'r2@example.com', password: 'password123', region: '!' });
    expect(bad.status).toBe(400);
  });
});

describe('managers and admins are limited to their region', () => {
  it('manager lists and reads only orders shipped to their region', async () => {
    const w = await world();
    const mow = await loginAs(ctx, 'manager', 'MOW');
    const spb = await loginAs(ctx, 'manager', 'SPB');

    expect(ids((await get('/orders', mow.token)).body.orders)).toEqual(ids([w.mowPaid, w.mowPending]));
    expect(ids((await get('/orders', spb.token)).body.orders)).toEqual(ids([w.spbPaid, w.spbPending]));
    expect((await get(`/orders/${w.mowPaid.id}`, mow.token)).status).toBe(200);
    expect((await get(`/orders/${w.spbPaid.id}`, mow.token)).status).toBe(404);
    // In-region order: visible, but a manager still cannot cancel it.
    expect((await post(`/orders/${w.mowPending.id}/cancel`, mow.token, { reason: 'проверка' })).status).toBe(403);
    expect((await post(`/orders/${w.spbPending.id}/cancel`, mow.token, { reason: 'проверка' })).status).toBe(404);
  });

  it('admin sees and cancels only orders of their region', async () => {
    const w = await world(); // w.admin is in MOW
    expect(ids((await get('/orders', w.admin.token)).body.orders)).toEqual(ids([w.mowPaid, w.mowPending]));
    expect((await get(`/orders/${w.spbPending.id}`, w.admin.token)).status).toBe(404);

    const foreign = await post(`/orders/${w.spbPaid.id}/cancel`, w.admin.token, { reason: 'чужой регион' });
    expect(foreign.status).toBe(404);
    expect((await get(`/orders/${w.spbPaid.id}`, w.alice.token)).body.order.status).toBe('paid');

    const own = await post(`/orders/${w.mowPaid.id}/cancel`, w.admin.token, { reason: 'нет в наличии' });
    expect(own.status).toBe(200);
    expect(own.body.order.status).toBe('cancelled');
    expect(own.body.refunds).toHaveLength(1);
    expect((await post(`/orders/${w.mowPending.id}/cancel`, w.admin.token, { reason: 'дубль' })).status).toBe(200);

    const spbAdmin = await loginAdmin(ctx, 'SPB');
    expect((await post(`/orders/${w.spbPending.id}/cancel`, spbAdmin.token, { reason: 'дубль' })).status).toBe(200);
  });

  it('other staff actions on orders are region-scoped too', async () => {
    const w = await world();
    expect((await post(`/orders/${w.spbPaid.id}/start-assembly`, w.admin.token)).status).toBe(404);
    expect((await post(`/orders/${w.mowPaid.id}/start-assembly`, w.admin.token)).status).toBe(200);
  });

  it('staff without a region see no orders and cannot act on any', async () => {
    const w = await world();
    const manager = await loginAs(ctx, 'manager', null);
    const admin = await loginAdmin(ctx, null);
    expect((await get('/orders', manager.token)).body.orders).toEqual([]);
    expect((await get('/orders', admin.token)).body.orders).toEqual([]);
    expect((await get(`/orders/${w.mowPaid.id}`, admin.token)).status).toBe(404);
    expect((await post(`/orders/${w.mowPending.id}/cancel`, admin.token, { reason: 'проверка' })).status).toBe(404);
  });
});

describe('support sees payments of its region only', () => {
  it('filters /payments and /orders/:id/payments by the order shipping region', async () => {
    const w = await world();
    const mow = await loginAs(ctx, 'support', 'MOW');
    const spb = await loginAs(ctx, 'support', 'SPB');
    const none = await loginAs(ctx, 'support', null);

    const mowPayments = (await get('/payments', mow.token)).body.payments as { orderId: number }[];
    expect(mowPayments.map((p) => p.orderId)).toEqual([w.mowPaid.id]);
    const spbPayments = (await get('/payments', spb.token)).body.payments as { orderId: number }[];
    expect(spbPayments.map((p) => p.orderId)).toEqual([w.spbPaid.id]);
    expect((await get('/payments', none.token)).body.payments).toEqual([]);
    expect((await get(`/payments?orderId=${w.spbPaid.id}`, mow.token)).body.payments).toEqual([]);

    expect((await get(`/orders/${w.mowPaid.id}/payments`, mow.token)).status).toBe(200);
    expect((await get(`/orders/${w.spbPaid.id}/payments`, mow.token)).status).toBe(404);
    expect((await get(`/orders/${w.spbPaid.id}/payments`, none.token)).status).toBe(404);
    // Support still cannot refund (cancel) even in its own region: it does not see orders, so 404.
    expect((await post(`/orders/${w.mowPaid.id}/cancel`, mow.token, { reason: 'проверка' })).status).toBe(404);
  });

  it('a manager in the region sees the order but not its payments (403); out of region 404', async () => {
    const w = await world();
    const mow = await loginAs(ctx, 'manager', 'MOW');
    expect((await get(`/orders/${w.mowPaid.id}/payments`, mow.token)).status).toBe(403);
    expect((await get(`/orders/${w.spbPaid.id}/payments`, mow.token)).status).toBe(404);
  });
});

describe('customers', () => {
  it('still see only their own orders and payments, in any region', async () => {
    const w = await world();
    const aliceOrders = ids((await get('/orders', w.alice.token)).body.orders);
    expect(aliceOrders).toEqual(ids([w.mowPaid, w.spbPaid]));
    expect((await get(`/orders/${w.spbPaid.id}/payments`, w.alice.token)).status).toBe(200);
    expect((await get(`/orders/${w.spbPending.id}`, w.alice.token)).status).toBe(404);
    expect((await get(`/orders/${w.mowPending.id}/payments`, w.alice.token)).status).toBe(404);
  });
});

describe('managing regions', () => {
  it('admin sets a staff member region and it applies immediately', async () => {
    const w = await world();
    const manager = await loginAs(ctx, 'manager', 'MOW');
    const users = (await get('/users', w.admin.token)).body.users as { id: number; region: string | null }[];
    expect(users.find((u) => u.id === manager.id)?.region).toBe('MOW');

    const set = await request(ctx.app).put(`/users/${manager.id}/region`).set(bearer(w.admin.token)).send({ region: 'spb' });
    expect(set.status).toBe(200);
    expect(set.body.user.region).toBe('SPB');
    // Same token, new scope.
    expect(ids((await get('/orders', manager.token)).body.orders)).toEqual(ids([w.spbPaid, w.spbPending]));
    expect((await get('/auth/me', manager.token)).body.user.region).toBe('SPB');

    const cleared = await request(ctx.app).put(`/users/${manager.id}/region`).set(bearer(w.admin.token)).send({ region: null });
    expect(cleared.body.user.region).toBeNull();
    expect((await get('/orders', manager.token)).body.orders).toEqual([]);
  });

  it('validates input, forbids changing own region and non-admins', async () => {
    const w = await world();
    const manager = await loginAs(ctx, 'manager', 'MOW');
    const put = (id: number, token: string, body: object) =>
      request(ctx.app).put(`/users/${id}/region`).set(bearer(token)).send(body);
    expect((await put(manager.id, w.admin.token, {})).status).toBe(400);
    expect((await put(manager.id, w.admin.token, { region: 'a b' })).status).toBe(400);
    const self = await put(w.admin.id, w.admin.token, { region: 'SPB' });
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('self_region_change');
    expect((await put(manager.id, manager.token, { region: 'SPB' })).status).toBe(403);
    expect((await put(999999, w.admin.token, { region: 'SPB' })).status).toBe(404);
  });
});
