import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  canCancelOrder,
  canCancelOrders,
  canManageOrder,
  canViewOrder,
} from '../src/orders/domain/access-policy';
import { parseDeliveryAddress } from '../src/orders/domain/delivery-address';
import { Order } from '../src/orders/domain/order';
import { canViewPayment } from '../src/payments/domain/access-policy';
import { DomainError } from '../src/shared/kernel/errors';
import { Principal } from '../src/shared/kernel/principal';
import { normalizeRegion, sameRegion } from '../src/shared/kernel/region';
import { DECLINED_CARD, TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender } from './helpers/recorders';

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'no_error';
}

const KAZAN = { region: 'Kazan', city: 'Kazan', street: 'Baumana 5' };

describe('regions (domain)', () => {
  it('normalizes regions: trimmed, single spaces, lower case', () => {
    expect(normalizeRegion('Moscow')).toBe('moscow');
    expect(normalizeRegion('  Saint   Petersburg ')).toBe('saint petersburg');
    for (const bad of [undefined, null, '', '   ', 5, {}, 'x'.repeat(65)]) {
      expect(codeOf(() => normalizeRegion(bad))).toBe('invalid_region');
    }
    expect(normalizeRegion('x'.repeat(64))).toHaveLength(64);
  });

  it('an unknown region matches nothing, not even another unknown one', () => {
    expect(sameRegion('moscow', 'moscow')).toBe(true);
    expect(sameRegion('moscow', 'kazan')).toBe(false);
    expect(sameRegion(null, null)).toBe(false);
    expect(sameRegion('moscow', null)).toBe(false);
    expect(sameRegion(undefined, 'moscow')).toBe(false);
  });

  it('reads a delivery address and takes its region from it', () => {
    expect(parseDeliveryAddress({ region: ' MOSCOW ', city: ' Moscow ', street: 'Tverskaya 1' })).toEqual({
      region: 'moscow',
      city: 'Moscow',
      street: 'Tverskaya 1',
    });
    for (const bad of [undefined, null, 'Moscow', 7, [], [KAZAN]]) {
      expect(codeOf(() => parseDeliveryAddress(bad))).toBe('invalid_delivery_address');
    }
    expect(codeOf(() => parseDeliveryAddress({ city: 'a', street: 'b' }))).toBe('invalid_region');
    expect(codeOf(() => parseDeliveryAddress({ region: 'r', street: 'b' }))).toBe('invalid_city');
    expect(codeOf(() => parseDeliveryAddress({ region: 'r', city: 'a', street: ' ' }))).toBe('invalid_street');
  });

  it('an order needs a delivery address and carries its region', () => {
    const item = { productId: 'p', productName: 'Pen', unitPriceKopecks: 20000, currency: 'RUB' as const, quantity: 1 };
    const base = { id: 'o', userId: 'u', items: [item], now: new Date() };
    expect(codeOf(() => Order.place({ ...base, deliveryAddress: undefined }))).toBe('invalid_delivery_address');
    const order = Order.place({ ...base, deliveryAddress: KAZAN });
    expect(order.deliveryRegion).toBe('kazan');
    expect(order.deliveryAddress).toEqual({ region: 'kazan', city: 'Kazan', street: 'Baumana 5' });
  });

  describe('access policy', () => {
    const order = (region: string | null) => ({ isOwnedBy: (id: string) => id === 'owner', deliveryRegion: region });
    const who = (role: Principal['role'], region: string | null, userId = 'someone'): Principal => ({
      userId,
      role,
      region,
    });

    it('customers: own orders, any region', () => {
      expect(canViewOrder(who('customer', 'kazan', 'owner'), order('moscow'))).toBe(true);
      expect(canViewOrder(who('customer', 'moscow'), order('moscow'))).toBe(false);
      expect(canCancelOrder(who('customer', null, 'owner'), order(null))).toBe(true);
    });

    it('managers and administrators: their region only', () => {
      for (const role of ['manager', 'admin'] as const) {
        expect(canViewOrder(who(role, 'moscow'), order('moscow'))).toBe(true);
        expect(canViewOrder(who(role, 'kazan'), order('moscow'))).toBe(false);
        expect(canViewOrder(who(role, null), order('moscow'))).toBe(false);
        expect(canViewOrder(who(role, 'moscow'), order(null))).toBe(false);
        expect(canViewOrder(who(role, null), order(null))).toBe(false);
      }
    });

    it('only an administrator of the region cancels or runs somebody else\'s order', () => {
      expect(canCancelOrder(who('admin', 'moscow'), order('moscow'))).toBe(true);
      expect(canCancelOrder(who('admin', 'kazan'), order('moscow'))).toBe(false);
      expect(canCancelOrder(who('manager', 'moscow'), order('moscow'))).toBe(false);
      expect(canCancelOrders('manager')).toBe(false);
      expect(canManageOrder(who('admin', 'moscow'), order('moscow'))).toBe(true);
      expect(canManageOrder(who('admin', 'kazan'), order('moscow'))).toBe(false);
      expect(canManageOrder(who('manager', 'moscow'), order('moscow'))).toBe(false);
    });

    it('support sees no orders; payments only of its region; administrators all payments', () => {
      expect(canViewOrder(who('support', 'moscow'), order('moscow'))).toBe(false);
      expect(canViewPayment(who('support', 'moscow'), { region: 'moscow' })).toBe(true);
      expect(canViewPayment(who('support', 'moscow'), { region: 'kazan' })).toBe(false);
      expect(canViewPayment(who('support', 'moscow'), { region: null })).toBe(false);
      expect(canViewPayment(who('support', null), { region: null })).toBe(false);
      expect(canViewPayment(who('admin', 'kazan'), { region: 'moscow' })).toBe(true);
      expect(canViewPayment(who('manager', 'moscow'), { region: 'moscow' })).toBe(false);
      expect(canViewPayment(who('customer', 'moscow'), { region: 'moscow' })).toBe(false);
    });
  });
});

describe('regions (HTTP)', () => {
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

  /** A customer ordering to Moscow and another to Kazan; staff of both regions. */
  async function world() {
    const admin = await env.admin(); // Moscow
    const product = await env.createProduct(admin, { stock: 20, priceKopecks: 20000 });
    const anna = await env.registerCustomer();
    const boris = await env.registerCustomer();
    const moscowOrder = await env.placeOrder(anna, product.id, 1);
    const kazanOrder = await env.placeOrder(boris, product.id, 1, undefined, KAZAN);
    const staff = {
      managerMoscow: await env.staff('manager', undefined, 'Moscow'),
      managerKazan: await env.staff('manager', undefined, 'kazan'),
      adminKazan: await env.staff('admin', undefined, ' KAZAN '),
      supportMoscow: await env.staff('support', undefined, 'moscow'),
      supportKazan: await env.staff('support', undefined, 'Kazan'),
    };
    return { admin, product, anna, boris, moscowOrder, kazanOrder, ...staff };
  }

  describe('users have a region', () => {
    it('keeps the region given at registration, normalized, and shows it at login', async () => {
      const reply = await env.call('POST', '/auth/register', {
        body: { email: 'r@shop.test', password: 'secret-pass-1', region: '  Nizhny  Novgorod ' },
      });
      expect(reply.status).toBe(201);
      expect(reply.body.region).toBe('nizhny novgorod');
      const login = await env.call('POST', '/auth/login', { body: { email: 'r@shop.test', password: 'secret-pass-1' } });
      expect(login.body.user.region).toBe('nizhny novgorod');
      expect(await rows("SELECT region FROM users WHERE email = 'r@shop.test'")).toEqual([{ region: 'nizhny novgorod' }]);
    });

    it('lets a customer register without one, but refuses a bad one', async () => {
      const none = await env.call('POST', '/auth/register', { body: { email: 'n@shop.test', password: 'secret-pass-1' } });
      expect(none.status).toBe(201);
      expect(none.body.region).toBeNull();
      for (const region of ['', '   ', 5, {}, 'x'.repeat(65)]) {
        const bad = await env.call('POST', '/auth/register', {
          body: { email: 'b@shop.test', password: 'secret-pass-1', region },
        });
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe('invalid_region');
      }
      expect(await rows("SELECT 1 FROM users WHERE email = 'b@shop.test'")).toEqual([]);
    });

    it('requires a region for every staff account', async () => {
      const admin = await env.admin();
      for (const role of ['manager', 'support', 'admin']) {
        for (const region of [undefined, null, '', 3]) {
          const reply = await env.call('POST', '/users', {
            token: admin.token,
            body: { email: `s-${role}@shop.test`, password: 'staff-password-1', role, region },
          });
          expect(reply.status).toBe(400);
          expect(reply.body.error.code).toBe('invalid_region');
        }
      }
      expect(await rows("SELECT 1 FROM users WHERE email LIKE 's-%'")).toEqual([]);
      const customer = await env.call('POST', '/users', {
        token: admin.token,
        body: { email: 's-customer@shop.test', password: 'staff-password-1', role: 'customer' },
      });
      expect(customer.status).toBe(201);
    });

    it('gives a provisioned administrator without a region the configured one, and keeps an existing one', async () => {
      await env.admin('moscow');
      await env.application.pool.query("UPDATE users SET region = NULL WHERE email = 'admin@shop.test'");
      const assigned = await env.admin('kazan');
      const login = await env.call('POST', '/auth/login', { body: { email: assigned.email, password: 'admin-password-1' } });
      expect(login.body.user.region).toBe('kazan');
      await env.admin('spb');
      expect(await rows("SELECT region FROM users WHERE email = 'admin@shop.test'")).toEqual([{ region: 'kazan' }]);
    });
  });

  describe('checkout takes a delivery address', () => {
    it('stores it, and the order shows its region', async () => {
      const admin = await env.admin();
      const product = await env.createProduct(admin, { priceKopecks: 20000 });
      const customer = await env.registerCustomer();
      const order = await env.placeOrder(customer, product.id, 1, undefined, {
        region: ' KAZAN ',
        city: ' Kazan ',
        street: ' Baumana 5 ',
      });
      expect(order.deliveryRegion).toBe('kazan');
      const seen = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
      expect(seen.body.deliveryAddress).toEqual({ region: 'kazan', city: 'Kazan', street: 'Baumana 5' });
      expect(
        await rows('SELECT delivery_region, delivery_city, delivery_street FROM orders'),
      ).toEqual([{ delivery_region: 'kazan', delivery_city: 'Kazan', delivery_street: 'Baumana 5' }]);
    });

    it('refuses a missing or incomplete address, changing nothing', async () => {
      const admin = await env.admin();
      const product = await env.createProduct(admin, { stock: 5, priceKopecks: 20000 });
      const customer = await env.registerCustomer();
      await env.addToCart(customer, product.id, 2);

      const cases: [unknown, string][] = [
        [undefined, 'invalid_delivery_address'],
        [null, 'invalid_delivery_address'],
        ['Moscow', 'invalid_delivery_address'],
        [{ city: 'Moscow', street: 'x' }, 'invalid_region'],
        [{ region: '', city: 'Moscow', street: 'x' }, 'invalid_region'],
        [{ region: 'Moscow', street: 'x' }, 'invalid_city'],
        [{ region: 'Moscow', city: 'Moscow' }, 'invalid_street'],
      ];
      for (const [address, code] of cases) {
        const reply = await env.call('POST', '/orders', {
          token: customer.token,
          body: address === undefined ? {} : { deliveryAddress: address },
        });
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe(code);
      }
      expect(await env.stockOf(product.id)).toBe(5);
      expect(await rows('SELECT 1 FROM orders')).toEqual([]);
      expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toHaveLength(1);
      expect((await env.checkout(customer)).status).toBe(201);
    });
  });

  describe('orders: who sees what', () => {
    it('shows a customer their own orders only, whatever the region', async () => {
      const { anna, boris, moscowOrder, kazanOrder } = await world();
      expect(ids((await env.call('GET', '/orders', { token: anna.token })).body)).toEqual([moscowOrder.id]);
      expect(ids((await env.call('GET', '/orders', { token: boris.token })).body)).toEqual([kazanOrder.id]);
      expect((await env.call('GET', `/orders/${kazanOrder.id}`, { token: anna.token })).status).toBe(404);
    });

    it('shows managers and administrators the orders of their own region only', async () => {
      const w = await world();
      const list = async (who: { token: string }) => (await env.call('GET', '/orders', { token: who.token })).body;
      expect(ids(await list(w.managerMoscow))).toEqual([w.moscowOrder.id]);
      expect(ids(await list(w.admin))).toEqual([w.moscowOrder.id]);
      expect(ids(await list(w.managerKazan))).toEqual([w.kazanOrder.id]);
      expect(ids(await list(w.adminKazan))).toEqual([w.kazanOrder.id]);

      const open = (who: { token: string }, id: string) =>
        env.call('GET', `/orders/${id}`, { token: who.token }).then((r) => r.status);
      expect(await open(w.managerMoscow, w.moscowOrder.id)).toBe(200);
      expect(await open(w.managerMoscow, w.kazanOrder.id)).toBe(404);
      expect(await open(w.admin, w.kazanOrder.id)).toBe(404);
      expect(await open(w.adminKazan, w.kazanOrder.id)).toBe(200);
      expect(await open(w.adminKazan, w.moscowOrder.id)).toBe(404);
    });

    it('an order is the region of where it is delivered, not of who ordered it', async () => {
      const admin = await env.admin();
      const product = await env.createProduct(admin, { priceKopecks: 20000 });
      const customer = await env.registerCustomer(undefined, 'kazan'); // lives in Kazan ...
      const order = await env.placeOrder(customer, product.id, 1); // ... delivers to Moscow
      const moscow = await env.staff('manager', undefined, 'moscow');
      const kazan = await env.staff('manager', undefined, 'kazan');
      expect((await env.call('GET', `/orders/${order.id}`, { token: moscow.token })).status).toBe(200);
      expect((await env.call('GET', `/orders/${order.id}`, { token: kazan.token })).status).toBe(404);
      expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).status).toBe(200);
    });

    it('shows staff of a region without orders an empty list, and support no orders at all', async () => {
      const w = await world();
      const empty = await env.staff('manager', undefined, 'Vladivostok');
      expect((await env.call('GET', '/orders', { token: empty.token })).body).toEqual([]);
      expect((await env.call('GET', '/orders', { token: w.supportMoscow.token })).status).toBe(403);
      expect((await env.call('GET', `/orders/${w.moscowOrder.id}`, { token: w.supportMoscow.token })).status).toBe(403);
    });

    it('hides orders without a region (from before addresses) from staff, not from their owner', async () => {
      const w = await world();
      await env.application.pool.query('UPDATE orders SET delivery_region = NULL');
      expect((await env.call('GET', '/orders', { token: w.admin.token })).body).toEqual([]);
      expect((await env.call('GET', '/orders', { token: w.managerMoscow.token })).body).toEqual([]);
      const own = await env.call('GET', `/orders/${w.moscowOrder.id}`, { token: w.anna.token });
      expect(own.status).toBe(200);
      expect(own.body.deliveryAddress).toBeNull();
      expect(own.body.deliveryRegion).toBeNull();
    });
  });

  describe('orders: who acts on what', () => {
    it('lets an administrator cancel orders of their own region only', async () => {
      const w = await world();
      await env.pay(w.anna, w.moscowOrder.id);

      const foreign = await env.cancel(w.adminKazan, w.moscowOrder.id, 'not mine');
      expect(foreign.status).toBe(404);
      expect(card.refunds).toEqual([]);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(await env.stockOf(w.product.id)).toBe(18);
      expect(mailer.sent).toEqual([]);
      expect((await env.call('GET', `/orders/${w.moscowOrder.id}`, { token: w.anna.token })).body.status).toBe('paid');

      const own = await env.cancel(w.admin, w.moscowOrder.id, 'out of stock');
      expect(own.status).toBe(200);
      expect(card.refunds).toHaveLength(1);
      expect(await env.stockOf(w.product.id)).toBe(19);
    });

    it('does not let managers cancel at all, nor support, even in their region', async () => {
      const w = await world();
      expect((await env.cancel(w.managerMoscow, w.moscowOrder.id)).status).toBe(403);
      expect((await env.cancel(w.supportMoscow, w.moscowOrder.id)).status).toBe(403);
    });

    it('lets a customer cancel their own order wherever it goes', async () => {
      const w = await world();
      expect((await env.cancel(w.boris, w.kazanOrder.id)).status).toBe(200);
      expect((await env.cancel(w.anna, w.kazanOrder.id)).status).toBe(404);
    });

    it('lets an administrator start assembly and deliver orders of their own region only', async () => {
      const w = await world();
      await env.pay(w.anna, w.moscowOrder.id);

      expect((await env.startAssembly(w.adminKazan, w.moscowOrder.id)).status).toBe(404);
      expect((await env.deliver(w.adminKazan, w.moscowOrder.id)).status).toBe(404);
      expect((await env.call('GET', `/orders/${w.moscowOrder.id}`, { token: w.anna.token })).body).toMatchObject({
        status: 'paid',
        assemblyStarted: false,
      });

      expect((await env.startAssembly(w.admin, w.moscowOrder.id)).status).toBe(200);
      expect((await env.deliver(w.admin, w.moscowOrder.id)).status).toBe(200);
    });

    it('cannot act on an order that has no region', async () => {
      const w = await world();
      await env.application.pool.query('UPDATE orders SET delivery_region = NULL');
      expect((await env.cancel(w.admin, w.moscowOrder.id)).status).toBe(404);
      expect((await env.startAssembly(w.admin, w.moscowOrder.id)).status).toBe(404);
      expect((await env.cancel(w.anna, w.moscowOrder.id)).status).toBe(200);
    });
  });

  describe('payments: who sees what', () => {
    async function paid() {
      const w = await world();
      const moscow = await env.pay(w.anna, w.moscowOrder.id);
      const kazan = await env.pay(w.boris, w.kazanOrder.id);
      return { ...w, moscowPaymentId: moscow.body.paymentId as string, kazanPaymentId: kazan.body.paymentId as string };
    }
    const orderIdsOf = (list: { orderId: string }[]) => list.map((p) => p.orderId).sort();

    it('records the delivery region of the order with the payment', async () => {
      const w = await paid();
      expect(await rows('SELECT order_id, region FROM payments ORDER BY region')).toEqual(
        [
          { order_id: w.kazanOrder.id, region: 'kazan' },
          { order_id: w.moscowOrder.id, region: 'moscow' },
        ],
      );
    });

    it('shows support the payments of orders of its own region only', async () => {
      const w = await paid();
      const list = async (who: { token: string }, query = '') =>
        (await env.call('GET', `/payments${query}`, { token: who.token })).body;

      expect(orderIdsOf(await list(w.supportMoscow))).toEqual([w.moscowOrder.id]);
      expect(orderIdsOf(await list(w.supportKazan))).toEqual([w.kazanOrder.id]);
      expect((await list(w.supportMoscow))[0].region).toBe('moscow');

      expect(await list(w.supportMoscow, `?orderId=${w.kazanOrder.id}`)).toEqual([]);
      expect(orderIdsOf(await list(w.supportMoscow, `?orderId=${w.moscowOrder.id}`))).toEqual([w.moscowOrder.id]);
    });

    it('hides a payment of another region as if it did not exist', async () => {
      const w = await paid();
      const own = await env.call('GET', `/payments/${w.moscowPaymentId}`, { token: w.supportMoscow.token });
      expect(own.status).toBe(200);
      expect(own.body.region).toBe('moscow');
      const foreign = await env.call('GET', `/payments/${w.kazanPaymentId}`, { token: w.supportMoscow.token });
      expect(foreign.status).toBe(404);
      expect(foreign.body.error.code).toBe('payment_not_found');
    });

    it('includes declined payments and refunds of its region, and nothing of the others', async () => {
      const w = await paid();
      const second = await env.placeOrder(w.anna, w.product.id, 1);
      await env.pay(w.anna, second.id, DECLINED_CARD);
      await env.cancel(w.anna, w.moscowOrder.id, 'changed my mind');

      const moscow = (await env.call('GET', '/payments', { token: w.supportMoscow.token })).body;
      expect(moscow.map((p: { status: string }) => p.status).sort()).toEqual(['approved', 'declined']);
      const refunded = moscow.find((p: { status: string }) => p.status === 'approved');
      expect(refunded.refunds).toEqual([expect.objectContaining({ status: 'succeeded', reason: 'changed my mind' })]);
      const kazan = (await env.call('GET', '/payments', { token: w.supportKazan.token })).body;
      expect(orderIdsOf(kazan)).toEqual([w.kazanOrder.id]);
      expect(kazan[0].refunds).toEqual([]);
    });

    it('shows nothing to support without a region, and keeps administrators seeing all payments', async () => {
      const w = await paid();
      await env.application.pool.query("UPDATE users SET region = NULL WHERE id = $1", [w.supportMoscow.id]);
      expect((await env.call('GET', '/payments', { token: w.supportMoscow.token })).body).toEqual([]);
      expect((await env.call('GET', `/payments/${w.moscowPaymentId}`, { token: w.supportMoscow.token })).status).toBe(404);

      expect((await env.call('GET', '/payments', { token: w.admin.token })).body).toHaveLength(2);
      expect((await env.call('GET', '/payments', { token: w.adminKazan.token })).body).toHaveLength(2);
      expect((await env.call('GET', `/payments/${w.kazanPaymentId}`, { token: w.admin.token })).status).toBe(200);
    });

    it('does not show payments to managers or customers', async () => {
      const w = await paid();
      expect((await env.call('GET', '/payments', { token: w.managerMoscow.token })).status).toBe(403);
      expect((await env.call('GET', '/payments', { token: w.anna.token })).status).toBe(403);
    });

    it('hides payments made before regions existed from support', async () => {
      const w = await paid();
      await env.application.pool.query('UPDATE payments SET region = NULL');
      expect((await env.call('GET', '/payments', { token: w.supportMoscow.token })).body).toEqual([]);
    });
  });
});
