import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, HOME_REGION, login, registerCustomer, registerWithRole, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let alice: Client;
let bob: Client;
let manager: Client;
let support: Client;
let productId: string;

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
  admin = await login(container, ADMIN.email, ADMIN.password);
  alice = await registerCustomer(container, 'alice@example.com');
  bob = await registerCustomer(container, 'bob@example.com');
  manager = await registerWithRole(container, admin, 'manager@shop.local', 'manager');
  support = await registerWithRole(container, admin, 'support@shop.local', 'support');
  const res = await admin.post('/products', { name: 'Тостер', priceKopecks: 350_000, stock: 10 });
  productId = res.body.id;
});

async function stock(): Promise<number> {
  return (await request(container.app).get(`/products/${productId}`)).body.stock;
}

/** Покупатель оформляет и оплачивает картой заказ на 1 шт. */
async function paidOrder(buyer: Client): Promise<{ orderId: string; paymentId: string }> {
  await buyer.post('/cart/items', { productId, quantity: 1 });
  const order = await buyer.post('/orders');
  expect(order.status).toBe(201);
  const payment = await buyer.post(`/orders/${order.body.id}/payment`, { method: 'card', ...VALID_CARD });
  expect(payment.status).toBe(201);
  return { orderId: order.body.id, paymentId: payment.body.id };
}

describe('role management', () => {
  it('lets only admin list users and assign roles', async () => {
    expect((await manager.get('/auth/me')).body.role).toBe('manager');
    expect((await support.get('/auth/me')).body.role).toBe('support');

    const users = await admin.get('/users');
    expect(users.status).toBe(200);
    expect(users.body.map((u: { email: string; role: string }) => [u.email, u.role])).toEqual(
      expect.arrayContaining([
        ['alice@example.com', 'customer'],
        ['manager@shop.local', 'manager'],
        ['support@shop.local', 'support'],
      ]),
    );

    for (const client of [alice, manager, support]) {
      expect((await client.get('/users')).status).toBe(403);
      expect((await client.put(`/users/${bob.userId}/role`, { role: 'admin' })).status).toBe(403);
    }

    const invalid = await admin.put(`/users/${bob.userId}/role`, { role: 'superuser' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('invalid_role');
    expect((await admin.put(`/users/${admin.userId}/role`, { role: 'customer' })).status).toBe(409);
    expect((await admin.put('/users/00000000-0000-0000-0000-000000000000/role', { role: 'manager' })).status).toBe(404);
  });

  it('applies a new role immediately and can take it away', async () => {
    const { orderId } = await paidOrder(alice);
    expect((await bob.get(`/orders/${orderId}`)).status).toBe(404);

    await admin.put(`/users/${bob.userId}/role`, { role: 'manager' });
    // Менеджер без региона чужих заказов не видит; с регионом заказа — видит.
    expect((await bob.get(`/orders/${orderId}`)).status).toBe(404);
    await admin.put(`/users/${bob.userId}/region`, { region: HOME_REGION });
    expect((await bob.get(`/orders/${orderId}`)).status).toBe(200);

    await admin.put(`/users/${bob.userId}/role`, { role: 'customer' });
    expect((await bob.get(`/orders/${orderId}`)).status).toBe(404);
  });
});

describe('customer', () => {
  it('sees only own orders and payments', async () => {
    const mine = await paidOrder(alice);
    const theirs = await paidOrder(bob);

    const list = (await alice.get('/orders')).body as { id: string }[];
    expect(list.map((o) => o.id)).toEqual([mine.orderId]);
    expect((await alice.get(`/orders/${theirs.orderId}`)).status).toBe(404);
    expect((await alice.post(`/orders/${theirs.orderId}/cancel`, { reason: 'Передумал' })).status).toBe(404);

    const payments = (await alice.get('/payments')).body as { id: string }[];
    expect(payments.map((p) => p.id)).toEqual([mine.paymentId]);
    expect((await alice.get(`/payments/${theirs.paymentId}`)).status).toBe(404);
    expect((await alice.get(`/payments?orderId=${theirs.orderId}`)).body).toEqual([]);
  });
});

describe('manager', () => {
  it('sees and cancels orders of its region, but cannot deliver them', async () => {
    const a = await paidOrder(alice);
    const b = await paidOrder(bob);

    const list = (await manager.get('/orders')).body as { id: string }[];
    expect(list.map((o) => o.id).sort()).toEqual([a.orderId, b.orderId].sort());
    expect((await manager.get(`/orders/${a.orderId}`)).body.customerId).toBe(alice.userId);
    expect((await manager.post(`/orders/${a.orderId}/deliver`)).status).toBe(403);

    const cancel = await manager.post(`/orders/${a.orderId}/cancel`, { reason: 'Нет в наличии' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');
    expect((await alice.get(`/payments/${a.paymentId}`)).body.status).toBe('refunded');
    expect(await container.db.query('SELECT 1 FROM refunds')).toHaveLength(1);
    expect(await stock()).toBe(9);
    expect(container.mailer.sent[0]!.body).toContain('Магазин отменил ваш заказ');
  });

  it('does not see payments of other customers', async () => {
    const a = await paidOrder(alice);
    expect((await manager.get(`/payments/${a.paymentId}`)).status).toBe(404);
    expect((await manager.get('/payments')).body).toEqual([]);
  });
});

describe('admin', () => {
  it('cancels any customer\'s paid order with a refund', async () => {
    const a = await paidOrder(alice);
    const b = await paidOrder(bob);

    for (const { orderId, paymentId } of [a, b]) {
      const res = await admin.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('cancelled');
      expect((await admin.get(`/payments/${paymentId}`)).body.status).toBe('refunded');
    }
    expect(await container.db.query('SELECT 1 FROM refunds')).toHaveLength(2);
    expect(await stock()).toBe(10);
    expect(container.mailer.sent.map((m) => m.to).sort()).toEqual(['alice@example.com', 'bob@example.com']);
    expect(container.mailer.sent[0]!.body).toContain('Магазин отменил ваш заказ');
  });
});

describe('support', () => {
  it('sees all payments', async () => {
    const a = await paidOrder(alice);
    const b = await paidOrder(bob);

    const one = await support.get(`/payments/${a.paymentId}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: a.paymentId, orderId: a.orderId, status: 'succeeded' });

    const all = (await support.get('/payments')).body as { id: string }[];
    expect(all.map((p) => p.id).sort()).toEqual([a.paymentId, b.paymentId].sort());
    const filtered = (await support.get(`/payments?orderId=${b.orderId}&status=succeeded&method=card`)).body as { id: string }[];
    expect(filtered.map((p) => p.id)).toEqual([b.paymentId]);
    expect((await support.get('/payments?status=unknown')).status).toBe(400);
  });

  it('cannot make a refund: customer orders are not reachable for cancellation', async () => {
    const a = await paidOrder(alice);

    expect((await support.post(`/orders/${a.orderId}/cancel`, { reason: 'Передумал' })).status).toBe(404);
    expect((await support.get(`/payments/${a.paymentId}`)).body.status).toBe('succeeded');
    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(await stock()).toBe(9);
    expect(container.mailer.sent).toEqual([]);
  });
});
