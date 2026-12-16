import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/auth.js';
import type { PaymentGateway } from '../src/gateway.js';
import { createUser } from '../src/users.js';
import {
  GOOD_CARD,
  addToCart,
  bearer,
  newCustomer,
  newProduct,
  reset,
  setup,
  stockOf,
} from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
let refundCalls: number;

const gateway: PaymentGateway = {
  async charge() {
    return { approved: true, reference: 'ref' };
  },
  async refund() {
    refundCalls++;
    return { approved: true, reference: 'refund' };
  },
};

beforeAll(async () => {
  ctx = await setup(gateway);
});
afterAll(() => ctx.pool.end());

type Person = { id: number; email: string; token: string };
let seq = 0;
async function staff(role: Role, region: string | null): Promise<Person> {
  const email = `${role}${++seq}@regions.example.com`;
  const user = await createUser(ctx.pool, email, 'password123', role, region);
  const login = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
  return { id: user.id, email, token: login.body.token };
}

let adminN: Person, adminS: Person, managerN: Person, managerS: Person, supportN: Person, supportS: Person;
let aliceN: Person, bobS: Person;
let product: { id: number };

beforeEach(async () => {
  await reset(ctx.pool);
  refundCalls = 0;
  adminN = await staff('admin', 'North');
  adminS = await staff('admin', 'south');
  managerN = await staff('manager', ' NORTH ');
  managerS = await staff('manager', 'South');
  supportN = await staff('support', 'north');
  supportS = await staff('support', 'south');
  aliceN = await newCustomer(ctx);
  bobS = await newCustomer(ctx);
  product = await newProduct(ctx, adminN.token, 10000, 100);
});

const address = (region: string) => ({ region, city: 'City', street: 'Main street 1' });

async function place(who: Person, region: string, qty = 2) {
  await addToCart(ctx, who.token, product.id, qty);
  const res = await ctx.api
    .post('/orders')
    .set(bearer(who.token))
    .send({ shippingAddress: address(region) });
  expect(res.status).toBe(201);
  return res.body.order as { id: number; shippingRegion: string };
}
const pay = (who: Person, id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(who.token)).send({ method: 'card', card: GOOD_CARD });
const cancel = (who: Person, id: number) =>
  ctx.api.post(`/orders/${id}/cancel`).set(bearer(who.token)).send({ reason: 'region test' });
const listIds = async (who: Person, path = '/orders') => {
  const res = await ctx.api.get(path).set(bearer(who.token));
  expect(res.status).toBe(200);
  return ((res.body.orders ?? res.body.payments) as { id: number }[]).map((o) => o.id).sort((a, b) => a - b);
};
const status = async (who: Person, path: string) => (await ctx.api.get(path).set(bearer(who.token))).status;

describe('delivery address and region of an order', () => {
  it('the shipping address is required at checkout', async () => {
    await addToCart(ctx, aliceN.token, product.id, 2);
    for (const body of [
      undefined,
      {},
      { shippingAddress: null },
      { shippingAddress: 'Moscow' },
      { shippingAddress: { city: 'C', street: 'S' } },
      { shippingAddress: { region: 'North', street: 'S' } },
      { shippingAddress: { region: 'North', city: 'C' } },
      { shippingAddress: { region: '   ', city: 'C', street: 'S' } },
      { shippingAddress: { region: 5, city: 'C', street: 'S' } },
    ]) {
      const req = ctx.api.post('/orders').set(bearer(aliceN.token));
      const res = body === undefined ? await req : await req.send(body as object);
      expect(res.status).toBe(400);
    }
    expect(await stockOf(ctx, product.id)).toBe(100); // nothing was reserved
    expect((await ctx.api.get('/cart').set(bearer(aliceN.token))).body.items).toHaveLength(1);
  });

  it('stores the address and takes the order region from it (normalized)', async () => {
    await addToCart(ctx, aliceN.token, product.id, 2);
    const res = await ctx.api
      .post('/orders')
      .set(bearer(aliceN.token))
      .send({ shippingAddress: { region: '  NoRTH   ', city: 'Springfield', street: 'Elm 5', postalCode: '12345', extra: 'ignored' } });
    expect(res.status).toBe(201);
    expect(res.body.order.shippingRegion).toBe('north');
    expect(res.body.order.shippingAddress).toEqual({
      region: 'NoRTH',
      city: 'Springfield',
      street: 'Elm 5',
      postalCode: '12345',
    });
    const again = await ctx.api.get(`/orders/${res.body.order.id}`).set(bearer(aliceN.token));
    expect(again.body.order.shippingRegion).toBe('north');
  });

  it('works with non-latin region names too', async () => {
    const msk = await staff('manager', ' Москва ');
    await addToCart(ctx, aliceN.token, product.id, 2);
    const res = await ctx.api
      .post('/orders')
      .set(bearer(aliceN.token))
      .send({ shippingAddress: { region: 'МОСКВА', city: 'Москва', street: 'Тверская 1' } });
    expect(await listIds(msk)).toEqual([res.body.order.id]);
  });
});

describe('who sees which orders', () => {
  it('a customer sees only their own orders, whatever the region', async () => {
    const a = await place(aliceN, 'north');
    const b = await place(bobS, 'north'); // bob is a customer who delivers to north
    expect(await listIds(aliceN)).toEqual([a.id]);
    expect(await listIds(bobS)).toEqual([b.id]);
    expect(await status(aliceN, `/orders/${b.id}`)).toBe(404);
  });

  it('manager and admin see only the orders of their own region', async () => {
    const north = await place(aliceN, 'north');
    const south = await place(bobS, 'South');
    for (const who of [managerN, adminN]) {
      expect(await listIds(who)).toEqual([north.id]);
      expect(await status(who, `/orders/${north.id}`)).toBe(200);
      expect(await status(who, `/orders/${south.id}`)).toBe(404);
    }
    for (const who of [managerS, adminS]) {
      expect(await listIds(who)).toEqual([south.id]);
      expect(await status(who, `/orders/${south.id}`)).toBe(200);
      expect(await status(who, `/orders/${north.id}`)).toBe(404);
    }
  });

  it('filters cannot widen the regional scope', async () => {
    const north = await place(aliceN, 'north');
    const south = await place(bobS, 'south');
    expect(await listIds(managerN, `/orders?userId=${bobS.id}`)).toEqual([]);
    expect(await listIds(managerN, `/orders?userId=${aliceN.id}`)).toEqual([north.id]);
    expect(await listIds(adminS, `/orders?userId=${aliceN.id}`)).toEqual([]);
    expect(await listIds(adminS, '/orders?status=pending')).toEqual([south.id]);
  });

  it('support has no order access beyond its own orders', async () => {
    const north = await place(aliceN, 'north');
    expect(await listIds(supportN)).toEqual([]);
    expect(await status(supportN, `/orders/${north.id}`)).toBe(404);
  });

  it('staff always see the orders they placed themselves, in any region', async () => {
    const own = await place(managerN, 'south');
    expect(await listIds(managerN)).toEqual([own.id]);
    expect(await status(managerN, `/orders/${own.id}`)).toBe(200);
    // managerS sees it as an order of their region
    expect(await listIds(managerS)).toEqual([own.id]);
    const ownAdmin = await place(adminN, 'south');
    expect(await listIds(adminN)).toEqual([ownAdmin.id]);
  });

  it('staff without a region see only their own orders', async () => {
    const nobody = await staff('manager', null);
    const noRegionAdmin = await staff('admin', null);
    const north = await place(aliceN, 'north');
    for (const who of [nobody, noRegionAdmin]) {
      expect(await listIds(who)).toEqual([]);
      expect(await status(who, `/orders/${north.id}`)).toBe(404);
    }
    expect((await cancel(noRegionAdmin, north.id)).status).toBe(404);
  });

  it('a manager still does not see payment details of other customers orders', async () => {
    const o = await place(aliceN, 'north');
    await pay(aliceN, o.id);
    const asManager = await ctx.api.get(`/orders/${o.id}`).set(bearer(managerN.token));
    expect(asManager.status).toBe(200);
    expect(asManager.body.order.payments).toBeUndefined();
    const asAdmin = await ctx.api.get(`/orders/${o.id}`).set(bearer(adminN.token));
    expect(asAdmin.body.order.payments).toHaveLength(1);
  });
});

describe('who may cancel and administer orders', () => {
  it('an admin cancels orders of their region only (with the refund)', async () => {
    const north = await place(aliceN, 'north');
    await pay(aliceN, north.id);
    const wrong = await cancel(adminS, north.id);
    expect(wrong.status).toBe(404);
    expect(refundCalls).toBe(0);
    expect(await stockOf(ctx, product.id)).toBe(98);

    const ok = await cancel(adminN, north.id);
    expect(ok.status).toBe(200);
    expect(ok.body.order.status).toBe('cancelled');
    expect(refundCalls).toBe(1);
    expect(await stockOf(ctx, product.id)).toBe(100);
  });

  it('managers and support cannot cancel other peoples orders, even in their region', async () => {
    const north = await place(aliceN, 'north');
    expect((await cancel(managerN, north.id)).status).toBe(404);
    expect((await cancel(supportN, north.id)).status).toBe(404);
    expect((await ctx.api.get(`/orders/${north.id}`).set(bearer(aliceN.token))).body.order.status).toBe('pending');
  });

  it('the customer can still cancel their own order', async () => {
    const o = await place(aliceN, 'south');
    expect((await cancel(aliceN, o.id)).status).toBe(200);
  });

  it('start-picking and delivery are also limited to the admin of the region', async () => {
    const o = await place(aliceN, 'north');
    await pay(aliceN, o.id);
    const foreignPick = await ctx.api.post(`/orders/${o.id}/start-picking`).set(bearer(adminS.token));
    expect(foreignPick.status).toBe(404);
    const foreignDeliver = await ctx.api.post(`/orders/${o.id}/deliver`).set(bearer(adminS.token));
    expect(foreignDeliver.status).toBe(404);
    expect((await ctx.api.post(`/orders/${o.id}/start-picking`).set(bearer(adminN.token))).status).toBe(200);
    expect((await ctx.api.post(`/orders/${o.id}/deliver`).set(bearer(adminN.token))).status).toBe(200);
    // nothing changed by the foreign admin
    expect((await cancel(adminS, o.id)).status).toBe(404);
  });
});

describe('payments by region', () => {
  it('support sees only payments of orders delivered to their region', async () => {
    const north = await place(aliceN, 'north');
    const south = await place(bobS, 'south');
    await pay(aliceN, north.id);
    await pay(bobS, south.id);

    const n = await ctx.api.get('/payments').set(bearer(supportN.token));
    expect(n.body.payments).toHaveLength(1);
    expect(n.body.payments[0]).toMatchObject({ orderId: north.id, shippingRegion: 'north' });
    const s = await ctx.api.get('/payments').set(bearer(supportS.token));
    expect(s.body.payments.map((p: { orderId: number }) => p.orderId)).toEqual([south.id]);

    const northPaymentId = n.body.payments[0].id;
    expect(await status(supportN, `/payments/${northPaymentId}`)).toBe(200);
    expect(await status(supportS, `/payments/${northPaymentId}`)).toBe(404);
  });

  it('filters cannot widen the scope of support', async () => {
    const north = await place(aliceN, 'north');
    const south = await place(bobS, 'south');
    await pay(aliceN, north.id);
    await pay(bobS, south.id);
    for (const q of [`orderId=${south.id}`, `userId=${bobS.id}`, 'status=succeeded&method=card']) {
      const res = await ctx.api.get(`/payments?${q}`).set(bearer(supportN.token));
      expect(res.status).toBe(200);
      expect(res.body.payments.every((p: { shippingRegion: string }) => p.shippingRegion === 'north')).toBe(true);
    }
    expect((await ctx.api.get(`/payments?orderId=${south.id}`).set(bearer(supportN.token))).body.payments).toEqual([]);
  });

  it('refunds appear on payments within the region', async () => {
    const north = await place(aliceN, 'north');
    await pay(aliceN, north.id);
    await cancel(adminN, north.id);
    const res = await ctx.api.get('/payments').set(bearer(supportN.token));
    expect(res.body.payments[0].refunds).toHaveLength(1);
  });

  it('admin payments are limited to the region as well; managers still have none', async () => {
    const north = await place(aliceN, 'north');
    const south = await place(bobS, 'south');
    await pay(aliceN, north.id);
    await pay(bobS, south.id);
    expect((await ctx.api.get('/payments').set(bearer(adminN.token))).body.payments).toHaveLength(1);
    expect((await ctx.api.get('/payments').set(bearer(adminS.token))).body.payments[0].orderId).toBe(south.id);
    expect((await ctx.api.get('/payments').set(bearer(managerN.token))).status).toBe(403);
  });

  it('own payments are always visible; customers see only theirs', async () => {
    const own = await place(supportN, 'south');
    await pay(supportN, own.id);
    const res = await ctx.api.get('/payments').set(bearer(supportN.token));
    expect(res.body.payments.map((p: { orderId: number }) => p.orderId)).toEqual([own.id]);
    const north = await place(aliceN, 'north');
    await pay(aliceN, north.id);
    expect((await ctx.api.get('/payments').set(bearer(aliceN.token))).body.payments).toHaveLength(1);
  });

  it('support without a region sees no payments of others', async () => {
    const lost = await staff('support', null);
    const north = await place(aliceN, 'north');
    await pay(aliceN, north.id);
    expect((await ctx.api.get('/payments').set(bearer(lost.token))).body.payments).toEqual([]);
  });
});

describe('assigning regions', () => {
  it('registration may state a region; it is normalized and shown', async () => {
    const res = await ctx.api
      .post('/auth/register')
      .send({ email: 'reg@example.com', password: 'password123', region: '  West  Coast ' });
    expect(res.status).toBe(201);
    expect(res.body.user.region).toBe('west coast');
    const none = await ctx.api.post('/auth/register').send({ email: 'noreg@example.com', password: 'password123' });
    expect(none.body.user.region).toBeNull();
    const bad = await ctx.api
      .post('/auth/register')
      .send({ email: 'bad@example.com', password: 'password123', region: 5 });
    expect(bad.status).toBe(400);
  });

  it('an admin assigns regions; the change applies immediately', async () => {
    const o = await place(bobS, 'south');
    expect(await listIds(managerN)).toEqual([]);
    const res = await ctx.api.put(`/users/${managerN.id}/region`).set(bearer(adminN.token)).send({ region: 'SOUTH' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: managerN.id, region: 'south' });
    expect(await listIds(managerN)).toEqual([o.id]); // with the token issued earlier
    const me = await ctx.api.get('/auth/me').set(bearer(managerN.token));
    expect(me.body.user.region).toBe('south');
    // a null region removes the access
    await ctx.api.put(`/users/${managerN.id}/region`).set(bearer(adminN.token)).send({ region: null });
    expect(await listIds(managerN)).toEqual([]);
  });

  it('existing orders keep the region they were placed with', async () => {
    const o = await place(aliceN, 'north');
    await ctx.api.put(`/users/${aliceN.id}/region`).set(bearer(adminN.token)).send({ region: 'south' });
    expect(await listIds(managerN)).toEqual([o.id]);
    expect(await listIds(managerS)).toEqual([]);
  });

  it('only admins assign regions, never to themselves; input is validated', async () => {
    for (const who of [managerN, supportN, aliceN]) {
      const res = await ctx.api.put(`/users/${who.id}/region`).set(bearer(who.token)).send({ region: 'south' });
      expect(res.status).toBe(403);
    }
    const self = await ctx.api.put(`/users/${adminN.id}/region`).set(bearer(adminN.token)).send({ region: 'south' });
    expect(self.status).toBe(409);
    expect(await listIds(adminN)).toEqual([]);
    for (const body of [{}, { region: 5 }, { region: '  ' }, { region: 'x'.repeat(101) }]) {
      expect((await ctx.api.put(`/users/${aliceN.id}/region`).set(bearer(adminN.token)).send(body)).status).toBe(400);
    }
    expect((await ctx.api.put('/users/99999/region').set(bearer(adminN.token)).send({ region: 'x' })).status).toBe(404);
  });

  it('the users list shows regions', async () => {
    const res = await ctx.api.get('/users?role=manager').set(bearer(adminN.token));
    expect(res.body.users.map((u: { region: string }) => u.region).sort()).toEqual(['north', 'south']);
  });
});
