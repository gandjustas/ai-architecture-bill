import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Role } from '../src/shared/domain/actor';
import { ADDRESS, bearer, REGION, setupTestApp, VALID_CARD } from './helpers';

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

const SPB_ADDRESS = { region: 'spb', city: 'Saint Petersburg', street: 'Nevsky 1', postalCode: '190000' };

async function staff(role: Role, region: string | null) {
  const user = await t.customer(`${role}-${Math.random().toString(36).slice(2)}@shop.test`);
  const admin = bearer(await t.adminToken());
  await t.http().patch(`/users/${user.id}/role`).set(admin).send({ role }).expect(200);
  if (region) await t.http().patch(`/users/${user.id}/region`).set(admin).send({ region }).expect(200);
  return user;
}

async function placeOrder(token: string, deliveryAddress: object, pay = false) {
  const p = await t.product('Item', 10000, 10);
  await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity: 1 }).expect(201);
  const order = (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress }).expect(201)).body;
  if (pay) await t.http().post(`/orders/${order.id}/pay`).set(bearer(token)).send(VALID_CARD).expect(201);
  return order;
}

const ids = async (token: string, path = '/orders') =>
  (await t.http().get(path).set(bearer(token)).expect(200)).body.map((x: any) => x.id).sort();

describe('delivery address and order region', () => {
  it('checkout requires a delivery address; the order region comes from it', async () => {
    const c = await t.customer();
    const p = await t.product('Item', 10000, 10);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: p.id, quantity: 1 }).expect(201);
    await t.http().post('/orders').set(bearer(c.token)).send({}).expect(400);
    await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: { city: 'X', street: 'Y' } }).expect(400);
    const order = (await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: SPB_ADDRESS }).expect(201)).body;
    expect(order.region).toBe('SPB');
    expect(order.deliveryAddress).toMatchObject({ region: 'SPB', city: 'Saint Petersburg', street: 'Nevsky 1', postalCode: '190000' });
  });

  it('only an admin sets a user region', async () => {
    const c = await t.customer();
    const manager = await staff('manager', REGION);
    await t.http().patch(`/users/${c.id}/region`).set(bearer(c.token)).send({ region: 'SPB' }).expect(403);
    await t.http().patch(`/users/${c.id}/region`).set(bearer(manager.token)).send({ region: 'SPB' }).expect(403);
    const res = await t.http().patch(`/users/${c.id}/region`).set(bearer(await t.adminToken())).send({ region: ' spb ' }).expect(200);
    expect(res.body.region).toBe('SPB');
  });
});

describe('regional access for staff', () => {
  it('manager and admin see only orders of their region; customer sees only own orders', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const moscow = await placeOrder(c1.token, ADDRESS);
    const spb = await placeOrder(c2.token, SPB_ADDRESS);
    const spbManager = await staff('manager', 'SPB');
    const moscowManager = await staff('manager', REGION);
    const noRegionManager = await staff('manager', null);

    expect(await ids(moscowManager.token)).toEqual([moscow.id]);
    expect(await ids(spbManager.token)).toEqual([spb.id]);
    expect(await ids(await t.adminToken())).toEqual([moscow.id]); // admin is in MOSCOW
    expect(await ids(noRegionManager.token)).toEqual([]);
    expect(await ids(c1.token)).toEqual([moscow.id]);
    expect(await ids(c2.token)).toEqual([spb.id]);

    await t.http().get(`/orders/${spb.id}`).set(bearer(moscowManager.token)).expect(404);
    await t.http().get(`/orders/${spb.id}`).set(bearer(await t.adminToken())).expect(404);
    await t.http().get(`/orders/${spb.id}`).set(bearer(spbManager.token)).expect(200);
  });

  it('manager and admin cancel only orders of their region', async () => {
    const c = await t.customer();
    const spb = await placeOrder(c.token, SPB_ADDRESS, true);
    const moscowManager = await staff('manager', REGION);
    await t.http().post(`/orders/${spb.id}/cancel`).set(bearer(moscowManager.token)).send({ reason: 'x' }).expect(404);
    await t.http().post(`/orders/${spb.id}/cancel`).set(bearer(await t.adminToken())).send({ reason: 'x' }).expect(404);

    const spbAdmin = await staff('admin', 'SPB');
    const res = await t.http().post(`/orders/${spb.id}/cancel`).set(bearer(spbAdmin.token)).send({ reason: 'regional admin' }).expect(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refund.amountKopecks).toBe(10000);

    const moscow = await placeOrder(c.token, ADDRESS);
    const cancelled = await t.http().post(`/orders/${moscow.id}/cancel`).set(bearer(moscowManager.token)).send({ reason: 'ok' }).expect(200);
    expect(cancelled.body.status).toBe('cancelled');
  });

  it('moving a manager to another region changes what they see immediately', async () => {
    const c = await t.customer();
    const spb = await placeOrder(c.token, SPB_ADDRESS);
    const manager = await staff('manager', REGION);
    expect(await ids(manager.token)).toEqual([]);
    await t.http().patch(`/users/${manager.id}/region`).set(bearer(await t.adminToken())).send({ region: 'SPB' }).expect(200);
    expect(await ids(manager.token)).toEqual([spb.id]);
  });

  it('support sees payments only for orders of their region', async () => {
    const c = await t.customer();
    const moscow = await placeOrder(c.token, ADDRESS, true);
    const spb = await placeOrder(c.token, SPB_ADDRESS, true);
    const moscowSupport = await staff('support', REGION);
    const spbSupport = await staff('support', 'SPB');
    const noRegionSupport = await staff('support', null);

    const orderIds = async (token: string) =>
      (await t.http().get('/payments').set(bearer(token)).expect(200)).body.map((p: any) => p.orderId).sort();
    expect(await orderIds(moscowSupport.token)).toEqual([moscow.id]);
    expect(await orderIds(spbSupport.token)).toEqual([spb.id]);
    expect(await orderIds(noRegionSupport.token)).toEqual([]);

    await t.http().get(`/orders/${spb.id}/payments`).set(bearer(moscowSupport.token)).expect(404);
    const own = await t.http().get(`/orders/${spb.id}/payments`).set(bearer(spbSupport.token)).expect(200);
    expect(own.body).toHaveLength(1);
    // the owner still sees payments of own orders in any region
    await t.http().get(`/orders/${spb.id}/payments`).set(bearer(c.token)).expect(200);
  });
});
