import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('order visibility', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  it('shows a customer only their own orders, newest first', async () => {
    const admin = await env.admin();
    const alice = await env.registerCustomer();
    const bob = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 20 });
    const first = await env.placeOrder(alice, product.id);
    const second = await env.placeOrder(alice, product.id);
    const bobs = await env.placeOrder(bob, product.id);

    const aliceOrders = await env.call('GET', '/orders', { token: alice.token });
    expect(aliceOrders.status).toBe(200);
    expect(aliceOrders.body.map((o: { id: string }) => o.id)).toEqual([second.id, first.id]);

    const bobOrders = await env.call('GET', '/orders', { token: bob.token });
    expect(bobOrders.body.map((o: { id: string }) => o.id)).toEqual([bobs.id]);
  });

  it('shows an administrator all orders of all customers', async () => {
    const admin = await env.admin();
    const alice = await env.registerCustomer();
    const bob = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 20 });
    const a = await env.placeOrder(alice, product.id);
    const b = await env.placeOrder(bob, product.id);

    const all = await env.call('GET', '/orders', { token: admin.token });
    expect(all.status).toBe(200);
    expect(all.body.map((o: { id: string }) => o.id).sort()).toEqual([a.id, b.id].sort());
    expect(all.body.map((o: { userId: string }) => o.userId).sort()).toEqual([alice.id, bob.id].sort());
  });

  it('returns a single order to its owner and to an administrator, but hides it from others', async () => {
    const admin = await env.admin();
    const alice = await env.registerCustomer();
    const bob = await env.registerCustomer();
    const product = await env.createProduct(admin);
    const order = await env.placeOrder(alice, product.id, 2);

    const own = await env.call('GET', `/orders/${order.id}`, { token: alice.token });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ id: order.id, userId: alice.id, status: 'pending' });
    expect(own.body.items).toHaveLength(1);

    expect((await env.call('GET', `/orders/${order.id}`, { token: admin.token })).status).toBe(200);
    expect((await env.call('GET', `/orders/${order.id}`, { token: bob.token })).status).toBe(404);
    expect((await env.call('GET', `/orders/${order.id}`)).status).toBe(401);
    expect((await env.call('GET', '/orders/not-a-uuid', { token: alice.token })).status).toBe(404);
  });

  it('shows status changes in the list', async () => {
    const admin = await env.admin();
    const alice = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 20 });
    const paid = await env.placeOrder(alice, product.id);
    const cancelled = await env.placeOrder(alice, product.id);
    const pending = await env.placeOrder(alice, product.id);
    await env.pay(alice, paid.id);
    await env.cancel(alice, cancelled.id);

    const list = await env.call('GET', '/orders', { token: alice.token });
    const statusOf = (id: string) => list.body.find((o: { id: string }) => o.id === id).status;
    expect(statusOf(paid.id)).toBe('paid');
    expect(statusOf(cancelled.id)).toBe('cancelled');
    expect(statusOf(pending.id)).toBe('pending');
  });

  it('gives a new customer an empty order list', async () => {
    const alice = await env.registerCustomer();
    expect((await env.call('GET', '/orders', { token: alice.token })).body).toEqual([]);
  });
});
