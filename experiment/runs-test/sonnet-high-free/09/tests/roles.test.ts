import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/auth.js';
import type { PaymentGateway } from '../src/gateway.js';
import { createUser } from '../src/users.js';
import {
  GOOD_CARD,
  REGION,
  addToCart,
  bearer,
  checkout,
  newAdmin,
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
  async charge(card) {
    if (card.number === '4000000000000002') return { approved: false, reason: 'card_declined' };
    return { approved: true, reference: 'ref' };
  },
  async refund() {
    refundCalls++;
    return { approved: true, reference: 'refund-ref' };
  },
};

beforeAll(async () => {
  ctx = await setup(gateway);
});
afterAll(() => ctx.pool.end());

let admin: Awaited<ReturnType<typeof newAdmin>>;
let manager: Awaited<ReturnType<typeof newStaff>>;
let support: Awaited<ReturnType<typeof newStaff>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let bob: Awaited<ReturnType<typeof newCustomer>>;
let product: { id: number };

let seq = 0;
async function newStaff(role: Role) {
  const email = `${role}${++seq}@example.com`;
  const user = await createUser(ctx.pool, email, 'password123', role, REGION);
  const res = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
  return { id: user.id, email, token: res.body.token as string };
}

beforeEach(async () => {
  await reset(ctx.pool);
  refundCalls = 0;
  admin = await newAdmin(ctx);
  manager = await newStaff('manager');
  support = await newStaff('support');
  alice = await newCustomer(ctx);
  bob = await newCustomer(ctx);
  product = await newProduct(ctx, admin.token, 10000, 100);
});

async function orderOf(user: { token: string }, qty = 2) {
  await addToCart(ctx, user.token, product.id, qty);
  const res = await checkout(ctx, user.token);
  expect(res.status).toBe(201);
  return res.body.order as { id: number };
}
const pay = (user: { token: string }, orderId: number, card: object = GOOD_CARD) =>
  ctx.api.post(`/orders/${orderId}/pay`).set(bearer(user.token)).send({ method: 'card', card });
const cancel = (user: { token: string }, orderId: number) =>
  ctx.api.post(`/orders/${orderId}/cancel`).set(bearer(user.token)).send({ reason: 'changed my mind' });
const ids = (list: { id: number }[]) => list.map((x) => x.id).sort((a, b) => a - b);

describe('staff roles exist', () => {
  it('manager and support accounts log in with their roles', async () => {
    const m = await ctx.api.get('/auth/me').set(bearer(manager.token));
    const s = await ctx.api.get('/auth/me').set(bearer(support.token));
    expect(m.body.user.role).toBe('manager');
    expect(s.body.user.role).toBe('support');
  });

  it('public registration still only creates customers', async () => {
    for (const role of ['manager', 'support', 'admin']) {
      const res = await ctx.api
        .post('/auth/register')
        .send({ email: `${role}-try@example.com`, password: 'password123', role });
      expect(res.body.user.role).toBe('customer');
    }
  });
});

describe('who sees which orders', () => {
  it('a customer sees only their own orders', async () => {
    const a = await orderOf(alice);
    const b = await orderOf(bob);
    const list = await ctx.api.get('/orders').set(bearer(alice.token));
    expect(ids(list.body.orders)).toEqual([a.id]);
    expect((await ctx.api.get(`/orders/${b.id}`).set(bearer(alice.token))).status).toBe(404);
    const widened = await ctx.api.get(`/orders?userId=${bob.id}`).set(bearer(alice.token));
    expect(ids(widened.body.orders)).toEqual([a.id]);
  });

  it('a manager sees all orders (list, filters and details)', async () => {
    const a = await orderOf(alice);
    const b = await orderOf(bob);
    await pay(bob, b.id);
    const list = await ctx.api.get('/orders').set(bearer(manager.token));
    expect(ids(list.body.orders)).toEqual([a.id, b.id]);
    const paid = await ctx.api.get('/orders?status=paid').set(bearer(manager.token));
    expect(ids(paid.body.orders)).toEqual([b.id]);
    const byUser = await ctx.api.get(`/orders?userId=${alice.id}`).set(bearer(manager.token));
    expect(ids(byUser.body.orders)).toEqual([a.id]);
    const one = await ctx.api.get(`/orders/${b.id}`).set(bearer(manager.token));
    expect(one.status).toBe(200);
    expect(one.body.order).toMatchObject({ id: b.id, status: 'paid', userId: bob.id });
    expect(one.body.order.items).toHaveLength(1);
  });

  it("a manager does not get other people's payment details inside orders", async () => {
    const b = await orderOf(bob);
    await pay(bob, b.id);
    const asManager = (await ctx.api.get(`/orders/${b.id}`).set(bearer(manager.token))).body.order;
    expect(asManager.payments).toBeUndefined();
    expect(asManager.refunds).toBeUndefined();
    const list = (await ctx.api.get('/orders').set(bearer(manager.token))).body.orders;
    expect(list[0].payments).toBeUndefined();
    const asOwner = (await ctx.api.get(`/orders/${b.id}`).set(bearer(bob.token))).body.order;
    expect(asOwner.payments).toHaveLength(1);
    const asAdmin = (await ctx.api.get(`/orders/${b.id}`).set(bearer(admin.token))).body.order;
    expect(asAdmin.payments).toHaveLength(1);
  });

  it('a manager keeps full details of their own orders', async () => {
    const m = await orderOf(manager);
    await pay(manager, m.id);
    const own = (await ctx.api.get(`/orders/${m.id}`).set(bearer(manager.token))).body.order;
    expect(own.payments).toHaveLength(1);
  });

  it('admin sees all orders; support sees only their own orders', async () => {
    const a = await orderOf(alice);
    const b = await orderOf(bob);
    const asAdmin = await ctx.api.get('/orders').set(bearer(admin.token));
    expect(ids(asAdmin.body.orders)).toEqual([a.id, b.id]);
    const asSupport = await ctx.api.get('/orders').set(bearer(support.token));
    expect(asSupport.body.orders).toEqual([]);
    expect((await ctx.api.get(`/orders/${a.id}`).set(bearer(support.token))).status).toBe(404);
  });
});

describe('who may cancel', () => {
  it('admin can cancel any order, including a paid one (with refund)', async () => {
    const a = await orderOf(alice, 3);
    const b = await orderOf(bob, 2);
    await pay(bob, b.id);
    expect((await cancel(admin, a.id)).status).toBe(200);
    const res = await cancel(admin, b.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.refunds).toHaveLength(1);
    expect(refundCalls).toBe(1);
    expect(await stockOf(ctx, product.id)).toBe(100);
  });

  it("a manager cannot cancel other people's orders", async () => {
    const a = await orderOf(alice);
    await pay(alice, a.id);
    const res = await cancel(manager, a.id);
    expect(res.status).toBe(404);
    expect(refundCalls).toBe(0);
    const after = await ctx.api.get(`/orders/${a.id}`).set(bearer(alice.token));
    expect(after.body.order.status).toBe('paid');
    expect(await stockOf(ctx, product.id)).toBe(98);
  });

  it("a manager can still cancel their own order", async () => {
    const m = await orderOf(manager);
    expect((await cancel(manager, m.id)).status).toBe(200);
  });

  it('only the admin marks orders as delivered', async () => {
    const a = await orderOf(alice);
    await pay(alice, a.id);
    for (const who of [manager, support, alice]) {
      expect((await ctx.api.post(`/orders/${a.id}/deliver`).set(bearer(who.token))).status).toBe(403);
    }
    expect((await ctx.api.post(`/orders/${a.id}/deliver`).set(bearer(admin.token))).status).toBe(200);
  });

  it('the customer can cancel their own order (and gets the refund)', async () => {
    const a = await orderOf(alice);
    await pay(alice, a.id);
    expect((await cancel(alice, a.id)).status).toBe(200);
    expect(refundCalls).toBe(1);
    expect((await cancel(bob, a.id)).status).toBe(404); // bob cannot see alice's order
  });
});

describe('support: sees payments, cannot refund', () => {
  it('support sees all payments with their refunds, with filters', async () => {
    const a = await orderOf(alice);
    const b = await orderOf(bob);
    await pay(alice, a.id, { ...GOOD_CARD, number: '4000000000000002' }); // declined
    await pay(alice, a.id);
    await pay(bob, b.id);
    await cancel(admin, b.id); // refund for bob

    const all = await ctx.api.get('/payments').set(bearer(support.token));
    expect(all.status).toBe(200);
    expect(all.body.payments).toHaveLength(3);
    const bobsPayment = all.body.payments.find((p: { orderId: number }) => p.orderId === b.id);
    expect(bobsPayment).toMatchObject({ userId: bob.id, status: 'succeeded', method: 'card', cardLast4: '4242', orderStatus: 'cancelled' });
    expect(bobsPayment.refunds).toHaveLength(1);
    expect(bobsPayment.refunds[0].status).toBe('succeeded');
    expect(JSON.stringify(all.body)).not.toContain('4242424242424242');

    const declined = await ctx.api.get('/payments?status=declined').set(bearer(support.token));
    expect(declined.body.payments).toHaveLength(1);
    const byOrder = await ctx.api.get(`/payments?orderId=${a.id}`).set(bearer(support.token));
    expect(byOrder.body.payments).toHaveLength(2);
    const byUser = await ctx.api.get(`/payments?userId=${bob.id}`).set(bearer(support.token));
    expect(byUser.body.payments).toHaveLength(1);
    const one = await ctx.api.get(`/payments/${bobsPayment.id}`).set(bearer(support.token));
    expect(one.body.payment.id).toBe(bobsPayment.id);
    expect((await ctx.api.get('/payments?status=bogus').set(bearer(support.token))).status).toBe(400);
    expect((await ctx.api.get('/payments/99999').set(bearer(support.token))).status).toBe(404);
  });

  it('support cannot cancel a paid order (no refund), not even their own', async () => {
    const own = await orderOf(support);
    await pay(support, own.id);
    const res = await cancel(support, own.id);
    expect(res.status).toBe(403);
    expect(refundCalls).toBe(0);
    const state = (await ctx.api.get(`/orders/${own.id}`).set(bearer(support.token))).body.order;
    expect(state.status).toBe('paid');
    expect(state.refunds).toHaveLength(0);
    expect(await stockOf(ctx, product.id)).toBe(98);
  });

  it("support cannot cancel other customers' orders", async () => {
    const a = await orderOf(alice);
    expect((await cancel(support, a.id)).status).toBe(404);
    await pay(alice, a.id);
    expect((await cancel(support, a.id)).status).toBe(404);
    expect(refundCalls).toBe(0);
  });

  it('support can cancel their own unpaid order (nothing to refund)', async () => {
    const own = await orderOf(support);
    expect((await cancel(support, own.id)).status).toBe(200);
  });

  it('there is no way to write to payments', async () => {
    const a = await orderOf(alice);
    await pay(alice, a.id);
    const list = (await ctx.api.get('/payments').set(bearer(support.token))).body.payments;
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await ctx.api[method](`/payments/${list[0].id}`).set(bearer(support.token)).send({});
      expect(res.status).toBe(404);
    }
    expect((await ctx.api.post('/payments').set(bearer(support.token)).send({})).status).toBe(404);
  });
});

describe('payments visibility for the others', () => {
  it('a customer sees only their own payments; managers see none; anonymous is rejected', async () => {
    const a = await orderOf(alice);
    const b = await orderOf(bob);
    await pay(alice, a.id);
    await pay(bob, b.id);
    const mine = await ctx.api.get('/payments').set(bearer(alice.token));
    expect(mine.body.payments.map((p: { orderId: number }) => p.orderId)).toEqual([a.id]);
    const widened = await ctx.api.get(`/payments?userId=${bob.id}`).set(bearer(alice.token));
    expect(widened.body.payments.map((p: { orderId: number }) => p.orderId)).toEqual([a.id]);
    const bobsId = (await ctx.api.get('/payments').set(bearer(bob.token))).body.payments[0].id;
    expect((await ctx.api.get(`/payments/${bobsId}`).set(bearer(alice.token))).status).toBe(404);
    expect((await ctx.api.get('/payments').set(bearer(manager.token))).status).toBe(403);
    expect((await ctx.api.get(`/payments/${bobsId}`).set(bearer(manager.token))).status).toBe(403);
    expect((await ctx.api.get('/payments')).status).toBe(401);
    const adminView = await ctx.api.get('/payments').set(bearer(admin.token));
    expect(adminView.body.payments).toHaveLength(2);
  });
});

describe('catalog stays admin-only', () => {
  it('manager and support cannot change the catalog', async () => {
    for (const who of [manager, support, alice]) {
      const res = await ctx.api
        .post('/products')
        .set(bearer(who.token))
        .send({ name: 'X', priceKopecks: 1, stock: 1 });
      expect(res.status).toBe(403);
      expect(
        (await ctx.api.patch(`/products/${product.id}`).set(bearer(who.token)).send({ stock: 5 })).status,
      ).toBe(403);
    }
  });
});

describe('role administration', () => {
  it('admin lists users and assigns roles', async () => {
    const res = await ctx.api.put(`/users/${alice.id}/role`).set(bearer(admin.token)).send({ role: 'support' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: alice.id, role: 'support' });
    const list = await ctx.api.get('/users?role=support').set(bearer(admin.token));
    expect(ids(list.body.users)).toEqual([support.id, alice.id].sort((x, y) => x - y));
    expect(list.body.users[0].password_hash).toBeUndefined();
  });

  it('a role change takes effect immediately for already issued tokens', async () => {
    const a = await orderOf(alice);
    expect((await ctx.api.get('/orders').set(bearer(manager.token))).body.orders).toHaveLength(1);
    await ctx.api.put(`/users/${manager.id}/role`).set(bearer(admin.token)).send({ role: 'customer' });
    expect((await ctx.api.get('/orders').set(bearer(manager.token))).body.orders).toHaveLength(0);
    // and promotion works too
    await ctx.api.put(`/users/${alice.id}/role`).set(bearer(admin.token)).send({ role: 'manager' });
    expect((await ctx.api.get('/orders').set(bearer(alice.token))).body.orders.map((o: { id: number }) => o.id)).toEqual([a.id]);
  });

  it('a demoted admin loses admin rights at once', async () => {
    const second = await newAdmin(ctx);
    await ctx.api.put(`/users/${second.id}/role`).set(bearer(admin.token)).send({ role: 'customer' });
    const res = await ctx.api.post('/products').set(bearer(second.token)).send({ name: 'X', priceKopecks: 1, stock: 1 });
    expect(res.status).toBe(403);
  });

  it('a token of a deleted user stops working', async () => {
    await ctx.pool.query('DELETE FROM users WHERE id = $1', [bob.id]);
    expect((await ctx.api.get('/auth/me').set(bearer(bob.token))).status).toBe(401);
  });

  it('only admin may manage roles; nobody can escalate themselves', async () => {
    for (const who of [manager, support, alice]) {
      expect((await ctx.api.get('/users').set(bearer(who.token))).status).toBe(403);
      const res = await ctx.api.put(`/users/${who.id}/role`).set(bearer(who.token)).send({ role: 'admin' });
      expect(res.status).toBe(403);
    }
    const me = await ctx.api.get('/auth/me').set(bearer(alice.token));
    expect(me.body.user.role).toBe('customer');
  });

  it('validates input and protects the admin from changing their own role', async () => {
    expect((await ctx.api.put(`/users/${alice.id}/role`).set(bearer(admin.token)).send({ role: 'root' })).status).toBe(400);
    expect((await ctx.api.put(`/users/${alice.id}/role`).set(bearer(admin.token)).send({})).status).toBe(400);
    expect((await ctx.api.put('/users/99999/role').set(bearer(admin.token)).send({ role: 'manager' })).status).toBe(404);
    expect((await ctx.api.put(`/users/${admin.id}/role`).set(bearer(admin.token)).send({ role: 'customer' })).status).toBe(409);
  });
});
