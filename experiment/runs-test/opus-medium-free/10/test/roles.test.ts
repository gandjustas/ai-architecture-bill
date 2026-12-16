import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { can, ROLES } from '../src/permissions';
import { bearer, createProduct, loginAdmin, loginAs, registerCustomer, setupTestApp, stockOf, VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const ctx = setupTestApp({ paymentGateway: cardGateway });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Two customers, one paid and one pending order each owned by a different customer, plus all staff. */
async function world() {
  const admin = await loginAdmin(ctx);
  const manager = await loginAs(ctx, 'manager');
  const support = await loginAs(ctx, 'support');
  const product = await createProduct(ctx, admin.token, { priceKopecks: 10000, stock: 20 });
  const alice = await registerCustomer(ctx);
  const bob = await registerCustomer(ctx);

  const order = async (token: string, qty: number) => {
    await request(ctx.app).post('/cart/items').set(bearer(token)).send({ productId: product.id, quantity: qty });
    return (await request(ctx.app).post('/orders').set(bearer(token)).send({ shippingAddress: ADDRESS })).body.order as { id: number };
  };
  const alicePaid = await order(alice.token, 2);
  await request(ctx.app).post(`/orders/${alicePaid.id}/pay`).set(bearer(alice.token)).send(VALID_CARD);
  const bobPending = await order(bob.token, 1);
  return { admin, manager, support, product, alice, bob, alicePaid, bobPending };
}

const get = (path: string, token: string) => request(ctx.app).get(path).set(bearer(token));
const post = (path: string, token: string, body: object = {}) => request(ctx.app).post(path).set(bearer(token)).send(body);

describe('permission matrix', () => {
  it('maps roles to the required capabilities', () => {
    const matrix = Object.fromEntries(
      ROLES.map((role) => [
        role,
        {
          seeAllOrders: can({ role }, 'orders:read:any'),
          cancelAnyOrder: can({ role }, 'orders:cancel:any'),
          seePayments: can({ role }, 'payments:read'),
        },
      ]),
    );
    expect(matrix).toEqual({
      customer: { seeAllOrders: false, cancelAnyOrder: false, seePayments: false },
      manager: { seeAllOrders: true, cancelAnyOrder: false, seePayments: false },
      support: { seeAllOrders: false, cancelAnyOrder: false, seePayments: true },
      admin: { seeAllOrders: true, cancelAnyOrder: true, seePayments: true },
    });
  });

  it('/auth/me reports role and permissions', async () => {
    const support = await loginAs(ctx, 'support');
    const me = await get('/auth/me', support.token);
    expect(me.body.user.role).toBe('support');
    expect(me.body.permissions).toEqual(['payments:read']);
  });
});

describe('customer', () => {
  it('sees only own orders and cannot open others', async () => {
    const { alice, alicePaid, bobPending } = await world();
    const list = await get('/orders', alice.token);
    expect(list.body.orders.map((o: { id: number }) => o.id)).toEqual([alicePaid.id]);
    expect((await get(`/orders/${bobPending.id}`, alice.token)).status).toBe(404);
  });

  it('sees payments of own orders only and cannot list all payments', async () => {
    const { alice, alicePaid, bobPending } = await world();
    const own = await get(`/orders/${alicePaid.id}/payments`, alice.token);
    expect(own.status).toBe(200);
    expect(own.body.payments).toHaveLength(1);
    expect((await get(`/orders/${bobPending.id}/payments`, alice.token)).status).toBe(404);
    expect((await get('/payments', alice.token)).status).toBe(403);
  });

  it('cannot cancel someone else’s order', async () => {
    const { alice, bobPending, product } = await world();
    expect((await post(`/orders/${bobPending.id}/cancel`, alice.token, { reason: 'Changed my mind' })).status).toBe(404);
    expect(await stockOf(ctx, product.id)).toBe(17);
  });
});

describe('manager', () => {
  it('sees all orders', async () => {
    const { manager, alicePaid, bobPending } = await world();
    const list = await get('/orders', manager.token);
    expect(list.status).toBe(200);
    expect(list.body.orders.map((o: { id: number }) => o.id).sort()).toEqual([alicePaid.id, bobPending.id].sort());
    expect((await get(`/orders/${bobPending.id}`, manager.token)).status).toBe(200);
  });

  it('cannot cancel (or refund) other people’s orders', async () => {
    const { manager, alicePaid, bobPending, product } = await world();
    const refundSpy = vi.spyOn(cardGateway, 'refund');
    const r1 = await post(`/orders/${alicePaid.id}/cancel`, manager.token, { reason: 'Changed my mind' });
    const r2 = await post(`/orders/${bobPending.id}/cancel`, manager.token, { reason: 'Changed my mind' });
    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
    expect(refundSpy).not.toHaveBeenCalled();
    expect(await stockOf(ctx, product.id)).toBe(17);
  });

  it('cannot see payments, shop, deliver, manage products or users', async () => {
    const { manager, alicePaid, product } = await world();
    expect((await get('/payments', manager.token)).status).toBe(403);
    expect((await get(`/orders/${alicePaid.id}/payments`, manager.token)).status).toBe(403);
    expect((await get('/cart', manager.token)).status).toBe(403);
    expect((await post(`/orders/${alicePaid.id}/deliver`, manager.token)).status).toBe(403);
    expect((await post(`/orders/${alicePaid.id}/pay`, manager.token, VALID_CARD)).status).toBe(403);
    const patch = await request(ctx.app).patch(`/products/${product.id}`).set(bearer(manager.token)).send({ stock: 1 });
    expect(patch.status).toBe(403);
    expect((await get('/users', manager.token)).status).toBe(403);
  });
});

describe('support', () => {
  it('sees all payments with refunds', async () => {
    const { admin, support, alicePaid, bobPending } = await world();
    // Make a refund visible: admin cancels Alice's paid order.
    expect((await post(`/orders/${alicePaid.id}/cancel`, admin.token, { reason: 'Changed my mind' })).status).toBe(200);

    const res = await get('/payments', support.token);
    expect(res.status).toBe(200);
    expect(res.body.payments).toHaveLength(1);
    const p = res.body.payments[0];
    expect(p).toMatchObject({ orderId: alicePaid.id, method: 'card', status: 'refunded', amountKopecks: 20000, currency: 'RUB', cardLast4: '4242' });
    expect(p.refunds).toEqual([expect.objectContaining({ status: 'succeeded', amountKopecks: 20000, currency: 'RUB' })]);
    expect(p).not.toHaveProperty('idempotencyKey');

    const byOrder = await get(`/orders/${alicePaid.id}/payments`, support.token);
    expect(byOrder.body.payments).toHaveLength(1);
    const filtered = await get(`/payments?orderId=${bobPending.id}`, support.token);
    expect(filtered.body.payments).toHaveLength(0);
    expect((await get('/payments?status=refunded', support.token)).body.payments).toHaveLength(1);
    expect((await get('/payments?status=weird', support.token)).status).toBe(400);
  });

  it('cannot make a refund (cannot cancel a paid order)', async () => {
    const { support, alicePaid, product } = await world();
    const refundSpy = vi.spyOn(cardGateway, 'refund');
    const res = await post(`/orders/${alicePaid.id}/cancel`, support.token, { reason: 'Changed my mind' });
    expect(res.status).toBe(404);
    expect(refundSpy).not.toHaveBeenCalled();
    expect(await stockOf(ctx, product.id)).toBe(17);
    const pay = await get(`/orders/${alicePaid.id}/payments`, support.token);
    expect(pay.body.payments[0].status).toBe('succeeded');
  });

  it('does not see the order list', async () => {
    const { support } = await world();
    expect((await get('/orders', support.token)).status).toBe(403);
    expect((await get('/cart', support.token)).status).toBe(403);
  });
});

describe('admin', () => {
  it('can cancel any order: pending ones and paid ones (with refund)', async () => {
    const { admin, alice, bob, alicePaid, bobPending, product } = await world();
    const pending = await post(`/orders/${bobPending.id}/cancel`, admin.token, { reason: 'Changed my mind' });
    expect(pending.status).toBe(200);
    expect(pending.body.refunds).toEqual([]);

    const paid = await post(`/orders/${alicePaid.id}/cancel`, admin.token, { reason: 'Changed my mind' });
    expect(paid.status).toBe(200);
    expect(paid.body.refunds).toMatchObject([{ method: 'card', amountKopecks: 20000 }]);
    expect(await stockOf(ctx, product.id)).toBe(20);
    expect(ctx.notifier.sent.map((n) => n.userId).sort()).toEqual([alice.id, bob.id].sort());
  });

  it('sees all orders and payments', async () => {
    const { admin } = await world();
    expect((await get('/orders', admin.token)).body.orders).toHaveLength(2);
    expect((await get('/payments', admin.token)).body.payments).toHaveLength(1);
  });
});

describe('role management', () => {
  it('admin lists users and assigns roles; the change applies immediately', async () => {
    const admin = await loginAdmin(ctx);
    const user = await registerCustomer(ctx);
    expect((await get('/orders', user.token)).status).toBe(200);
    expect((await get('/payments', user.token)).status).toBe(403);

    const res = await request(ctx.app).put(`/users/${user.id}/role`).set(bearer(admin.token)).send({ role: 'support' });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('support');

    // Same token, new role.
    expect((await get('/payments', user.token)).status).toBe(200);
    expect((await get('/cart', user.token)).status).toBe(403);

    const users = await get('/users', admin.token);
    expect(users.body.users.find((u: { id: number }) => u.id === user.id).role).toBe('support');
  });

  it('validates roles, blocks self role change and non-admins', async () => {
    const admin = await loginAdmin(ctx);
    const manager = await loginAs(ctx, 'manager');
    const user = await registerCustomer(ctx);
    const put = (token: string, id: number, role: unknown) =>
      request(ctx.app).put(`/users/${id}/role`).set(bearer(token)).send({ role });
    expect((await put(admin.token, user.id, 'superuser')).status).toBe(400);
    expect((await put(admin.token, admin.id, 'customer')).status).toBe(409);
    expect((await put(admin.token, 999999, 'manager')).status).toBe(404);
    expect((await put(manager.token, user.id, 'admin')).status).toBe(403);
    expect((await put(user.token, user.id, 'admin')).status).toBe(403);
  });

  it('a deleted user’s token stops working', async () => {
    const user = await registerCustomer(ctx);
    await ctx.pool.query('DELETE FROM users WHERE id = $1', [user.id]);
    expect((await get('/auth/me', user.token)).status).toBe(401);
  });
});
