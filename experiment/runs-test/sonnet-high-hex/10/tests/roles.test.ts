import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender } from './helpers/recorders';

describe('roles: customer, manager, support, administrator', () => {
  const card = new RecordingCardProcessor();
  const mailer = new RecordingNotificationSender();
  let env: TestEnv;

  beforeAll(async () => {
    env = await TestEnv.start({ cardProcessor: card, notificationSender: mailer });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    card.refunds.length = 0;
    mailer.sent.length = 0;
  });

  const rows = async (sql: string, params: unknown[] = []) =>
    (await env.application.pool.query(sql, params)).rows;
  const ids = (list: { id: string }[]) => list.map((o) => o.id).sort();

  /** Two customers with one order each, the second one paid; plus all four kinds of staff. */
  async function world() {
    const admin = await env.admin();
    const manager = await env.staff('manager');
    const support = await env.staff('support');
    const alice = await env.registerCustomer();
    const bob = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 20, priceKopecks: 5000 });
    const alicesOrder = await env.placeOrder(alice, product.id, 2);
    const bobsOrder = await env.placeOrder(bob, product.id, 3);
    const bobsPayment = await env.pay(bob, bobsOrder.id);
    return { admin, manager, support, alice, bob, product, alicesOrder, bobsOrder, bobsPayment };
  }

  describe('creating staff accounts', () => {
    it('lets an administrator create managers, support staff and other administrators who can log in', async () => {
      const admin = await env.admin();
      for (const role of ['manager', 'support', 'admin']) {
        const created = await env.call('POST', '/users', {
          token: admin.token,
          body: { email: `new-${role}@shop.test`, password: 'staff-password-1', role, region: ' Kazan ' },
        });
        expect(created.status).toBe(201);
        expect(created.body).toEqual({ id: expect.any(String), email: `new-${role}@shop.test`, role, region: 'kazan' });
        const login = await env.call('POST', '/auth/login', {
          body: { email: `new-${role}@shop.test`, password: 'staff-password-1' },
        });
        expect(login.status).toBe(200);
        expect(login.body.user.role).toBe(role);
      }
    });

    it('is forbidden for everyone else', async () => {
      const manager = await env.staff('manager');
      const support = await env.staff('support');
      const customer = await env.registerCustomer();
      const body = { email: 'x@shop.test', password: 'staff-password-1', role: 'admin' };
      for (const who of [manager, support, customer]) {
        expect((await env.call('POST', '/users', { token: who.token, body })).status).toBe(403);
      }
      expect((await env.call('POST', '/users', { body })).status).toBe(401);
      expect(await rows("SELECT 1 FROM users WHERE email = 'x@shop.test'")).toEqual([]);
    });

    it('validates the role and the account data', async () => {
      const admin = await env.admin();
      for (const role of ['superuser', '', null, undefined, 7]) {
        const reply = await env.call('POST', '/users', {
          token: admin.token,
          body: { email: 'y@shop.test', password: 'staff-password-1', role },
        });
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe('invalid_role');
      }
      const taken = await env.call('POST', '/users', {
        token: admin.token,
        body: { email: admin.email, password: 'staff-password-1', role: 'support', region: 'moscow' },
      });
      expect(taken.status).toBe(409);
    });

    it('does not let public registration grant a staff role', async () => {
      const reply = await env.call('POST', '/auth/register', {
        body: { email: 'sneaky@shop.test', password: 'secret-pass-1', role: 'manager' },
      });
      expect(reply.body.role).toBe('customer');
    });
  });

  describe('orders: who sees what', () => {
    it('shows a customer only their own orders, and hides the others', async () => {
      const { alice, alicesOrder, bobsOrder } = await world();
      const list = await env.call('GET', '/orders', { token: alice.token });
      expect(ids(list.body)).toEqual([alicesOrder.id]);
      expect((await env.call('GET', `/orders/${alicesOrder.id}`, { token: alice.token })).status).toBe(200);
      expect((await env.call('GET', `/orders/${bobsOrder.id}`, { token: alice.token })).status).toBe(404);
    });

    it('shows a manager all orders', async () => {
      const { manager, alice, bob, alicesOrder, bobsOrder } = await world();
      const list = await env.call('GET', '/orders', { token: manager.token });
      expect(list.status).toBe(200);
      expect(ids(list.body)).toEqual(ids([alicesOrder, bobsOrder]));
      expect(list.body.map((o: { userId: string }) => o.userId).sort()).toEqual([alice.id, bob.id].sort());
      for (const order of [alicesOrder, bobsOrder]) {
        const one = await env.call('GET', `/orders/${order.id}`, { token: manager.token });
        expect(one.status).toBe(200);
        expect(one.body.id).toBe(order.id);
      }
    });

    it('shows an administrator all orders', async () => {
      const { admin, alicesOrder, bobsOrder } = await world();
      const list = await env.call('GET', '/orders', { token: admin.token });
      expect(ids(list.body)).toEqual(ids([alicesOrder, bobsOrder]));
    });

    it('does not show orders to support (they work with payments)', async () => {
      const { support, alicesOrder } = await world();
      expect((await env.call('GET', '/orders', { token: support.token })).status).toBe(403);
      expect((await env.call('GET', `/orders/${alicesOrder.id}`, { token: support.token })).status).toBe(403);
    });

    it('gives managers no shopping, catalog or delivery powers', async () => {
      const { manager, product, bobsOrder } = await world();
      expect((await env.call('GET', '/cart', { token: manager.token })).status).toBe(403);
      expect((await env.call('POST', '/orders', { token: manager.token })).status).toBe(403);
      expect(
        (await env.call('POST', '/products', { token: manager.token, body: { name: 'X', priceKopecks: 1, stock: 1 } }))
          .status,
      ).toBe(403);
      expect(
        (await env.call('PATCH', `/products/${product.id}`, { token: manager.token, body: { stock: 999 } })).status,
      ).toBe(403);
      expect((await env.deliver(manager, bobsOrder.id)).status).toBe(403);
      expect((await env.pay(manager, bobsOrder.id)).status).toBe(403);
    });
  });

  describe('order cancellation', () => {
    it('lets an administrator cancel any order, refunding a paid one', async () => {
      const { admin, alicesOrder, bobsOrder, product } = await world();
      const unpaid = await env.cancel(admin, alicesOrder.id);
      expect(unpaid.status).toBe(200);
      expect(unpaid.body.status).toBe('cancelled');

      const paid = await env.cancel(admin, bobsOrder.id);
      expect(paid.status).toBe(200);
      expect(paid.body).toMatchObject({ status: 'cancelled', refundIds: [expect.any(String)] });
      expect(card.refunds).toHaveLength(1);
      expect(await env.stockOf(product.id)).toBe(20);
    });

    it('lets a customer cancel only their own order', async () => {
      const { alice, bob, alicesOrder } = await world();
      expect((await env.cancel(bob, alicesOrder.id)).status).toBe(404);
      expect((await env.cancel(alice, alicesOrder.id)).status).toBe(200);
    });

    it('does not let a manager cancel orders, and changes nothing', async () => {
      const { manager, alicesOrder, bobsOrder, product } = await world();
      for (const order of [alicesOrder, bobsOrder]) {
        const reply = await env.cancel(manager, order.id);
        expect(reply.status).toBe(403);
        expect(reply.body.error.code).toBe('forbidden');
      }
      expect(card.refunds).toEqual([]);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(await rows("SELECT id FROM orders WHERE status = 'cancelled'")).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(15);
      expect(mailer.sent).toEqual([]);
    });

    it('does not let support cancel orders (so cannot cause a refund)', async () => {
      const { support, bobsOrder, product } = await world();
      const reply = await env.cancel(support, bobsOrder.id);
      expect(reply.status).toBe(403);
      expect(card.refunds).toEqual([]);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(await rows('SELECT status FROM orders WHERE id = $1', [bobsOrder.id])).toEqual([{ status: 'paid' }]);
      expect(await env.stockOf(product.id)).toBe(15);
    });

    it('requires authentication', async () => {
      const { alicesOrder } = await world();
      expect((await env.call('POST', `/orders/${alicesOrder.id}/cancel`)).status).toBe(401);
    });
  });

  describe('payments: who sees what', () => {
    it('shows support the payments, with refund status, but never the card number', async () => {
      const { support, admin, bobsOrder, bobsPayment } = await world();
      await env.cancel(admin, bobsOrder.id);

      const list = await env.call('GET', '/payments', { token: support.token });
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).toMatchObject({
        id: bobsPayment.body.paymentId,
        orderId: bobsOrder.id,
        method: 'card',
        status: 'approved',
        amountKopecks: 15000,
        currency: 'RUB',
        cardLast4: '4242',
      });
      expect(list.body[0].refunds).toEqual([
        expect.objectContaining({ status: 'succeeded', amountKopecks: 15000, currency: 'RUB' }),
      ]);
      expect(JSON.stringify(list.body)).not.toContain('4242424242424242');

      const one = await env.call('GET', `/payments/${bobsPayment.body.paymentId}`, { token: support.token });
      expect(one.status).toBe(200);
      expect(one.body.refunds).toHaveLength(1);
    });

    it('shows declined attempts too, and can filter by order', async () => {
      const { support, alicesOrder, bobsOrder, alice } = await world();
      await env.pay(alice, alicesOrder.id, { number: '4000000000000002', expMonth: 12, expYear: 2099, cvc: '123' });
      const all = await env.call('GET', '/payments', { token: support.token });
      expect(all.body.map((p: { status: string }) => p.status).sort()).toEqual(['approved', 'declined']);

      const filtered = await env.call('GET', `/payments?orderId=${alicesOrder.id}`, { token: support.token });
      expect(filtered.body).toHaveLength(1);
      expect(filtered.body[0]).toMatchObject({ orderId: alicesOrder.id, status: 'declined', declineReason: 'card_declined' });
      expect((await env.call('GET', `/payments?orderId=${bobsOrder.id}`, { token: support.token })).body).toHaveLength(1);
      expect((await env.call('GET', '/payments?orderId=nope', { token: support.token })).body).toEqual([]);
    });

    it('shows an administrator the payments too', async () => {
      const { admin } = await world();
      const list = await env.call('GET', '/payments', { token: admin.token });
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(1);
    });

    it('does not show payments to managers, customers or anonymous users', async () => {
      const { manager, bob, bobsPayment } = await world();
      for (const who of [manager, bob]) {
        expect((await env.call('GET', '/payments', { token: who.token })).status).toBe(403);
        expect(
          (await env.call('GET', `/payments/${bobsPayment.body.paymentId}`, { token: who.token })).status,
        ).toBe(403);
      }
      expect((await env.call('GET', '/payments')).status).toBe(401);
    });

    it('returns 404 for an unknown payment', async () => {
      const { support } = await world();
      expect((await env.call('GET', '/payments/00000000-0000-4000-8000-000000000000', { token: support.token })).status).toBe(404);
      expect((await env.call('GET', '/payments/not-a-uuid', { token: support.token })).status).toBe(404);
    });
  });

  describe('support cannot refund', () => {
    it('has no way to refund: no refund endpoint, no write access to payments or orders', async () => {
      const { support, admin, bobsOrder, bobsPayment } = await world();
      const paymentId = bobsPayment.body.paymentId;
      for (const who of [support, admin]) {
        for (const [method, path] of [
          ['POST', `/payments/${paymentId}/refund`],
          ['POST', `/payments/${paymentId}`],
          ['DELETE', `/payments/${paymentId}`],
          ['PATCH', `/payments/${paymentId}`],
          ['POST', '/payments'],
        ]) {
          expect((await env.call(method, path, { token: who.token, body: {} })).status).toBe(404);
        }
      }
      // refunding items of an order is for managers and administrators, not for support
      expect((await env.call('POST', `/orders/${bobsOrder.id}/refund`, { token: support.token, body: {} })).status).toBe(403);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(card.refunds).toEqual([]);
      expect((await env.deliver(support, bobsOrder.id)).status).toBe(403);
    });
  });
});
