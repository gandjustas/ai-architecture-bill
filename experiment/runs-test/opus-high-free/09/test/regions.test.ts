import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PASSWORD,
  TestContext,
  addToCart,
  address,
  bearer,
  card,
  createAdmin,
  createProduct,
  createStaff,
  pendingOrder,
  postOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
  uniqueEmail,
} from './helpers';

const REASON = 'Out of stock in the regional warehouse';
const MOW = 'RU-MOW';
const SPE = 'RU-SPE';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestContext();
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  ctx.notifier.clear();
});

/** A paid order delivered to `region`. */
async function paidOrder(region: string) {
  const o = await pendingOrder(ctx, 15000, 2, undefined, region);
  const pay = await request(ctx.app)
    .post(`/orders/${o.order.id}/pay`)
    .set(bearer(o.customer.token))
    .send({ method: 'card', card: card() })
    .expect(200);
  return { ...o, payment: pay.body.payment as { id: number; transactionId: string } };
}

const ids = (res: request.Response) => res.body.orders.map((o: { id: number }) => o.id).sort((a: number, b: number) => a - b);
const cancel = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: REASON });

describe('regions and delivery address', () => {
  it('lists the regions', async () => {
    const res = await request(ctx.app).get('/regions').expect(200);
    expect(res.body.regions).toEqual(expect.arrayContaining([{ code: MOW, name: 'Москва' }, { code: SPE, name: 'Санкт-Петербург' }]));
  });

  it('the delivery region of an order comes from the address entered at checkout', async () => {
    const admin = await createAdmin(ctx);
    const product = await createProduct(ctx.app, admin.token, { priceMinor: 15000, stock: 5 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, product.id, 1);
    const res = await postOrder(ctx.app, c.token, { deliveryAddress: { ...address(SPE), region: ' ru-spe ' } }).expect(201);
    expect(res.body.order.deliveryRegion).toBe(SPE);
    expect(res.body.order.deliveryAddress).toEqual(address(SPE));
    const stored = await ctx.pool.query('SELECT delivery_region, delivery_address FROM orders WHERE id = $1', [res.body.order.id]);
    expect(stored.rows[0]).toEqual({ delivery_region: SPE, delivery_address: address(SPE) });
  });

  it('checkout requires a valid address in a known region and changes nothing otherwise', async () => {
    const admin = await createAdmin(ctx);
    const product = await createProduct(ctx.app, admin.token, { priceMinor: 15000, stock: 5 });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, product.id, 2);

    const noAddress = await request(ctx.app).post('/orders').set(bearer(c.token)).send({}).expect(400);
    expect(noAddress.body.error.code).toBe('validation_error');
    const { city: _city, ...noCity } = address();
    await postOrder(ctx.app, c.token, { deliveryAddress: noCity }).expect(400);
    await postOrder(ctx.app, c.token, { deliveryAddress: { ...address(), region: 'Moscow' } }).expect(400);
    const unknown = await postOrder(ctx.app, c.token, { deliveryAddress: address('RU-XXX') }).expect(422);
    expect(unknown.body.error).toMatchObject({ code: 'unknown_region', details: { region: 'RU-XXX' } });

    expect(await stockOf(ctx.app, product.id)).toBe(5);
    const cart = await request(ctx.app).get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.cart.items).toHaveLength(1);
  });

  it('the database refuses a new order without a delivery region', async () => {
    const c = await registerCustomer(ctx.app);
    await expect(
      ctx.pool.query(
        `INSERT INTO orders (user_id, status, currency, subtotal_minor, discount_minor, total_minor)
         VALUES ($1, 'pending', 'RUB', 100, 0, 100)`,
        [c.user.id],
      ),
    ).rejects.toThrow(/orders_delivery_address_check/);
  });
});

describe('user region', () => {
  it('a customer may give a region at registration; it must be known', async () => {
    const res = await request(ctx.app)
      .post('/auth/register')
      .send({ email: uniqueEmail(), password: PASSWORD, region: 'ru-spe' })
      .expect(201);
    expect(res.body.user).toMatchObject({ role: 'customer', region: SPE });
    const me = await request(ctx.app).get('/auth/me').set(bearer(res.body.token)).expect(200);
    expect(me.body.user.region).toBe(SPE);

    const none = await registerCustomer(ctx.app);
    expect(none.user).toMatchObject({ region: null });

    const bad = await request(ctx.app).post('/auth/register').send({ email: uniqueEmail(), password: PASSWORD, region: 'RU-XXX' }).expect(422);
    expect(bad.body.error.code).toBe('unknown_region');
  });

  it('an admin sets and clears users’ regions; nobody else can', async () => {
    const admin = await createAdmin(ctx);
    const manager = await createStaff(ctx, 'manager', undefined, null);
    const set = await request(ctx.app).patch(`/users/${manager.user.id}/region`).set(bearer(admin.token)).send({ region: SPE }).expect(200);
    expect(set.body.user).toMatchObject({ id: manager.user.id, region: SPE });
    await request(ctx.app).patch(`/users/${manager.user.id}/region`).set(bearer(admin.token)).send({ region: 'RU-XXX' }).expect(422);
    await request(ctx.app).patch(`/users/${manager.user.id}/region`).set(bearer(manager.token)).send({ region: MOW }).expect(403);
    await request(ctx.app).patch('/users/9999/region').set(bearer(admin.token)).send({ region: MOW }).expect(404);
    const cleared = await request(ctx.app).patch(`/users/${manager.user.id}/region`).set(bearer(admin.token)).send({ region: null }).expect(200);
    expect(cleared.body.user.region).toBeNull();
    const users = await request(ctx.app).get('/users').set(bearer(admin.token)).expect(200);
    expect(users.body.users.find((u: { id: number }) => u.id === admin.user.id).region).toBe(MOW);
  });
});

describe('manager', () => {
  it('sees only orders delivered to their region (and their own)', async () => {
    const mow1 = await pendingOrder(ctx, 15000, 2, undefined, MOW);
    const mow2 = await paidOrder(MOW);
    const spe = await pendingOrder(ctx, 15000, 2, undefined, SPE);
    const manager = await createStaff(ctx, 'manager', undefined, MOW);

    const list = await request(ctx.app).get('/orders').set(bearer(manager.token)).expect(200);
    expect(ids(list)).toEqual([mow1.order.id, mow2.order.id]);
    await request(ctx.app).get(`/orders/${mow1.order.id}`).set(bearer(manager.token)).expect(200);
    await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(manager.token)).expect(404);

    const speManager = await createStaff(ctx, 'manager', undefined, SPE);
    const speList = await request(ctx.app).get('/orders').set(bearer(speManager.token)).expect(200);
    expect(ids(speList)).toEqual([spe.order.id]);

    // A manager shopping for themselves sees their own order wherever it goes.
    await addToCart(ctx.app, manager.token, spe.product.id, 1);
    const own = (await postOrder(ctx.app, manager.token, { deliveryAddress: address(SPE) }).expect(201)).body.order;
    const after = await request(ctx.app).get('/orders').set(bearer(manager.token)).expect(200);
    expect(ids(after)).toEqual([mow1.order.id, mow2.order.id, own.id]);
    await request(ctx.app).get(`/orders/${own.id}`).set(bearer(manager.token)).expect(200);
  });

  it('cancels orders of their region only; other regions’ orders look non-existent', async () => {
    const spe = await paidOrder(SPE);
    const manager = await createStaff(ctx, 'manager', undefined, MOW);

    const res = await cancel(spe.order.id, manager.token).expect(404);
    expect(res.body.error.code).toBe('not_found');
    const after = await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(spe.customer.token)).expect(200);
    expect(after.body.order.status).toBe('paid');
    expect(ctx.cardGateway.isRefunded(spe.payment.transactionId)).toBe(false);
    expect(await stockOf(ctx.app, spe.product.id)).toBe(8);

    const speManager = await createStaff(ctx, 'manager', undefined, SPE);
    const ok = await cancel(spe.order.id, speManager.token).expect(200);
    expect(ok.body.refunds).toEqual([expect.objectContaining({ status: 'succeeded' })]);
    expect(await stockOf(ctx.app, spe.product.id)).toBe(10);
  });

  it('a manager without a region sees and cancels only their own orders', async () => {
    const mow = await pendingOrder(ctx, 15000, 2, undefined, MOW);
    const manager = await createStaff(ctx, 'manager', undefined, null);
    const list = await request(ctx.app).get('/orders').set(bearer(manager.token)).expect(200);
    expect(list.body.orders).toEqual([]);
    await request(ctx.app).get(`/orders/${mow.order.id}`).set(bearer(manager.token)).expect(404);
    await cancel(mow.order.id, manager.token).expect(404);
  });

  it('a region change takes effect immediately', async () => {
    const spe = await pendingOrder(ctx, 15000, 2, undefined, SPE);
    const admin = await createAdmin(ctx);
    const manager = await createStaff(ctx, 'manager', undefined, MOW);
    await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(manager.token)).expect(404);
    await request(ctx.app).patch(`/users/${manager.user.id}/region`).set(bearer(admin.token)).send({ region: SPE }).expect(200);
    await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(manager.token)).expect(200);
  });
});

describe('admin', () => {
  it('sees, cancels, assembles and delivers only orders of their region', async () => {
    const mow = await paidOrder(MOW);
    const spe = await paidOrder(SPE);
    const pendingSpe = await pendingOrder(ctx, 15000, 2, undefined, SPE);
    const admin = await createAdmin(ctx, undefined, MOW);

    const list = await request(ctx.app).get('/orders').set(bearer(admin.token)).expect(200);
    expect(ids(list)).toEqual([mow.order.id]);
    const detail = await request(ctx.app).get(`/orders/${mow.order.id}`).set(bearer(admin.token)).expect(200);
    expect(detail.body.order.payments).toHaveLength(1);

    await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(admin.token)).expect(404);
    await request(ctx.app).get(`/orders/${spe.order.id}/payments`).set(bearer(admin.token)).expect(404);
    await cancel(spe.order.id, admin.token).expect(404);
    await cancel(pendingSpe.order.id, admin.token).expect(404);
    await request(ctx.app).post(`/orders/${spe.order.id}/assembly/start`).set(bearer(admin.token)).expect(404);
    await request(ctx.app).post(`/orders/${spe.order.id}/deliver`).set(bearer(admin.token)).expect(404);
    const speOrder = await request(ctx.app).get(`/orders/${spe.order.id}`).set(bearer(spe.customer.token)).expect(200);
    expect(speOrder.body.order).toMatchObject({ status: 'paid', assemblyStartedAt: null });

    await request(ctx.app).post(`/orders/${mow.order.id}/assembly/start`).set(bearer(admin.token)).expect(200);
    await request(ctx.app).post(`/orders/${mow.order.id}/deliver`).set(bearer(admin.token)).expect(200);
    const pendingMow = await pendingOrder(ctx, 15000, 2, undefined, MOW);
    await cancel(pendingMow.order.id, admin.token).expect(200);
  });

  it('an admin without a region still manages users and products but handles no orders', async () => {
    const mow = await pendingOrder(ctx, 15000, 2, undefined, MOW);
    const admin = await createAdmin(ctx, undefined, null);
    await request(ctx.app).get('/users').set(bearer(admin.token)).expect(200);
    await createProduct(ctx.app, admin.token, { priceMinor: 100, stock: 1 });
    expect((await request(ctx.app).get('/orders').set(bearer(admin.token)).expect(200)).body.orders).toEqual([]);
    expect((await request(ctx.app).get('/payments').set(bearer(admin.token)).expect(200)).body.payments).toEqual([]);
    await cancel(mow.order.id, admin.token).expect(404);
  });
});

describe('support', () => {
  it('sees payments of orders of their region only', async () => {
    const mow = await paidOrder(MOW);
    const spe = await paidOrder(SPE);
    const support = await createStaff(ctx, 'support', undefined, MOW);

    const all = await request(ctx.app).get('/payments').set(bearer(support.token)).expect(200);
    expect(all.body.payments).toEqual([expect.objectContaining({ id: mow.payment.id, deliveryRegion: MOW })]);
    const filtered = await request(ctx.app).get(`/payments?orderId=${spe.order.id}`).set(bearer(support.token)).expect(200);
    expect(filtered.body.payments).toEqual([]);

    await request(ctx.app).get(`/orders/${mow.order.id}/payments`).set(bearer(support.token)).expect(200);
    await request(ctx.app).get(`/orders/${spe.order.id}/payments`).set(bearer(support.token)).expect(404);

    const speSupport = await createStaff(ctx, 'support', undefined, SPE);
    const speAll = await request(ctx.app).get('/payments').set(bearer(speSupport.token)).expect(200);
    expect(speAll.body.payments.map((p: { id: number }) => p.id)).toEqual([spe.payment.id]);
  });

  it('cannot cancel orders of their region either', async () => {
    const mow = await paidOrder(MOW);
    const support = await createStaff(ctx, 'support', undefined, MOW);
    expect((await cancel(mow.order.id, support.token).expect(403)).body.error.code).toBe('forbidden');
  });

  it('support without a region sees no payments', async () => {
    await paidOrder(MOW);
    const support = await createStaff(ctx, 'support', undefined, null);
    expect((await request(ctx.app).get('/payments').set(bearer(support.token)).expect(200)).body.payments).toEqual([]);
  });
});

describe('customer', () => {
  it('still sees only their own orders, whatever their region', async () => {
    const mine = await pendingOrder(ctx, 15000, 2, undefined, SPE);
    const otherMow = await pendingOrder(ctx, 15000, 2, undefined, MOW);
    await request(ctx.app).patch(`/users/${mine.customer.user.id}/region`).set(bearer(mine.admin.token)).send({ region: MOW }).expect(200);

    const list = await request(ctx.app).get('/orders').set(bearer(mine.customer.token)).expect(200);
    expect(ids(list)).toEqual([mine.order.id]);
    await request(ctx.app).get(`/orders/${otherMow.order.id}`).set(bearer(mine.customer.token)).expect(404);
    await cancel(otherMow.order.id, mine.customer.token).expect(404);
    await request(ctx.app).get('/payments').set(bearer(mine.customer.token)).expect(403);
  });
});
