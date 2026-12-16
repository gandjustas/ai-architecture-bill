import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import {
  ADMIN,
  type Client,
  DEFAULT_ADDRESS,
  HOME_REGION,
  login,
  registerCustomer,
  registerWithRole,
  resetData,
  startTestApp,
  VALID_CARD,
} from './helpers';

const MOSCOW = HOME_REGION; // RU-MOW — регион администратора из конфигурации
const SPB = 'RU-SPE';
const SPB_ADDRESS = { region: SPB, city: 'Санкт-Петербург', street: 'Невский проспект, 1' };

let container: Container;
let admin: Client; // администратор Москвы
let alice: Client;
let bob: Client;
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
  productId = (await admin.post('/products', { name: 'Тостер', priceKopecks: 350_000, stock: 20 })).body.id;
});

/** Покупатель оформляет заказ с доставкой по адресу и оплачивает его картой. */
async function paidOrder(buyer: Client, deliveryAddress: object = DEFAULT_ADDRESS) {
  await buyer.post('/cart/items', { productId, quantity: 1 });
  const order = await buyer.post('/orders', { deliveryAddress });
  expect(order.status).toBe(201);
  const payment = await buyer.post(`/orders/${order.body.id}/payment`, { method: 'card', ...VALID_CARD });
  expect(payment.status).toBe(201);
  return { orderId: order.body.id as string, paymentId: payment.body.id as string };
}

const ids = (res: request.Response) => (res.body as { id: string }[]).map((x) => x.id).sort();

describe('delivery address and order region', () => {
  it('takes the order region from the delivery address given at checkout', async () => {
    await alice.post('/cart/items', { productId, quantity: 1 });
    const res = await alice.post('/orders', {
      deliveryAddress: { region: ' ru-spe ', city: ' Санкт-Петербург ', street: 'Невский  проспект, 1', postalCode: '191025' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      region: SPB,
      deliveryAddress: { region: SPB, city: 'Санкт-Петербург', street: 'Невский проспект, 1', postalCode: '191025' },
    });
    expect((await alice.get(`/orders/${res.body.id}`)).body.region).toBe(SPB);
  });

  it('requires a valid delivery address and reserves nothing otherwise', async () => {
    await alice.post('/cart/items', { productId, quantity: 1 });
    const cases: [object, string][] = [
      [{}, 'invalid_field'],
      [{ deliveryAddress: 'Москва' }, 'invalid_field'],
      [{ deliveryAddress: { city: 'Москва', street: 'Тверская, 1' } }, 'invalid_field'],
      [{ deliveryAddress: { ...DEFAULT_ADDRESS, region: 'Moscow' } }, 'invalid_region'],
      [{ deliveryAddress: { ...DEFAULT_ADDRESS, street: '   ' } }, 'invalid_delivery_address'],
    ];
    for (const [body, code] of cases) {
      const res = await request(container.app).post('/orders').set('Authorization', `Bearer ${alice.token}`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(code);
    }
    expect((await request(container.app).get(`/products/${productId}`)).body.stock).toBe(20);
    expect((await alice.get('/cart')).body.items).toHaveLength(1);
  });

  it('payments carry the region of their order', async () => {
    const { paymentId } = await paidOrder(alice, SPB_ADDRESS);
    expect((await alice.get(`/payments/${paymentId}`)).body.orderRegion).toBe(SPB);
  });
});

describe('customer', () => {
  it('still sees all own orders and payments regardless of region', async () => {
    const msk = await paidOrder(alice);
    const spb = await paidOrder(alice, SPB_ADDRESS);
    await paidOrder(bob);
    expect(ids(await alice.get('/orders'))).toEqual([msk.orderId, spb.orderId].sort());
    expect(ids(await alice.get('/payments'))).toEqual([msk.paymentId, spb.paymentId].sort());
    expect((await alice.post(`/orders/${spb.orderId}/cancel`, { reason: 'Передумал' })).status).toBe(200);
  });
});

describe('manager', () => {
  it('sees and cancels only orders of its region', async () => {
    const manager = await registerWithRole(container, admin, 'manager@shop.local', 'manager', MOSCOW);
    const msk = await paidOrder(alice);
    const spb = await paidOrder(bob, SPB_ADDRESS);

    expect(ids(await manager.get('/orders'))).toEqual([msk.orderId]);
    expect((await manager.get(`/orders/${spb.orderId}`)).status).toBe(404);

    const foreign = await manager.post(`/orders/${spb.orderId}/cancel`, { reason: 'Нет в наличии' });
    expect(foreign.status).toBe(404);
    expect((await bob.get(`/orders/${spb.orderId}`)).body.status).toBe('paid');
    expect((await manager.post(`/orders/${spb.orderId}/assembly`)).status).toBe(404);
    expect((await bob.get(`/orders/${spb.orderId}`)).body.assemblyStarted).toBe(false);

    const own = await manager.post(`/orders/${msk.orderId}/cancel`, { reason: 'Нет в наличии' });
    expect(own.status).toBe(200);
    expect(own.body.status).toBe('cancelled');
    expect(await container.db.query('SELECT payment_id FROM refunds')).toEqual([{ payment_id: msk.paymentId }]);
  });

  it('gets access to another region as soon as an admin reassigns it', async () => {
    const manager = await registerWithRole(container, admin, 'manager@shop.local', 'manager', MOSCOW);
    const spb = await paidOrder(bob, SPB_ADDRESS);
    expect((await manager.get(`/orders/${spb.orderId}`)).status).toBe(404);
    expect((await admin.put(`/users/${manager.userId}/region`, { region: SPB })).body.region).toBe(SPB);
    expect((await manager.get(`/orders/${spb.orderId}`)).status).toBe(200);
    expect(ids(await manager.get('/orders'))).toEqual([spb.orderId]);
  });

  it('without a region sees only own orders', async () => {
    const manager = await registerCustomer(container, 'nobody@shop.local');
    await admin.put(`/users/${manager.userId}/role`, { role: 'manager' });
    await paidOrder(alice);
    expect((await manager.get('/orders')).body).toEqual([]);
  });
});

describe('admin', () => {
  it('sees and cancels only orders of its region', async () => {
    const msk = await paidOrder(alice);
    const spb = await paidOrder(bob, SPB_ADDRESS);

    expect(ids(await admin.get('/orders'))).toEqual([msk.orderId]);
    expect((await admin.get(`/orders/${spb.orderId}`)).status).toBe(404);
    expect((await admin.post(`/orders/${spb.orderId}/cancel`, { reason: 'Передумал' })).status).toBe(404);
    expect((await admin.post(`/orders/${spb.orderId}/deliver`)).status).toBe(404);
    expect((await admin.get(`/payments/${spb.paymentId}`)).status).toBe(404);
    expect((await bob.get(`/orders/${spb.orderId}`)).body.status).toBe('paid');

    const spbAdmin = await registerWithRole(container, admin, 'admin-spb@shop.local', 'admin', SPB);
    expect(ids(await spbAdmin.get('/orders'))).toEqual([spb.orderId]);
    const cancel = await spbAdmin.post(`/orders/${spb.orderId}/cancel`, { reason: 'Передумал' });
    expect(cancel.status).toBe(200);
    expect((await bob.get(`/payments/${spb.paymentId}`)).body.status).toBe('refunded');
    expect((await admin.post(`/orders/${msk.orderId}/deliver`)).status).toBe(200);
  });
});

describe('support', () => {
  it('sees payments only for orders of its region and cannot refund them', async () => {
    const support = await registerWithRole(container, admin, 'support@shop.local', 'support', SPB);
    const msk = await paidOrder(alice);
    const spb = await paidOrder(bob, SPB_ADDRESS);

    expect(ids(await support.get('/payments'))).toEqual([spb.paymentId]);
    expect((await support.get(`/payments/${spb.paymentId}`)).body).toMatchObject({ id: spb.paymentId, orderRegion: SPB });
    expect((await support.get(`/payments/${msk.paymentId}`)).status).toBe(404);
    expect((await support.get(`/payments?orderId=${msk.orderId}`)).body).toEqual([]);
    // Заказы поддержка не видит и не отменяет — значит, и возвратов не делает.
    expect((await support.get('/orders')).body).toEqual([]);
    expect((await support.post(`/orders/${spb.orderId}/cancel`, { reason: 'Передумал' })).status).toBe(404);
    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
  });
});

describe('user regions', () => {
  it('only an admin assigns regions; values are validated', async () => {
    const manager = await registerWithRole(container, admin, 'manager@shop.local', 'manager', MOSCOW);
    expect((await manager.get('/auth/me')).body.region).toBe(MOSCOW);
    expect((await admin.get('/auth/me')).body.region).toBe(MOSCOW);

    expect((await manager.put(`/users/${alice.userId}/region`, { region: SPB })).status).toBe(403);
    expect((await manager.put(`/users/${manager.userId}/region`, { region: SPB })).status).toBe(403);
    const invalid = await admin.put(`/users/${alice.userId}/region`, { region: 'Питер' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('invalid_region');
    expect((await admin.put(`/users/${admin.userId}/region`, { region: SPB })).status).toBe(409);
    expect((await admin.put('/users/00000000-0000-0000-0000-000000000000/region', { region: SPB })).status).toBe(404);
    expect((await admin.put(`/users/${alice.userId}/region`, { region: 'ru-spe' })).body.region).toBe(SPB);
  });

  it('a customer may give a region at registration', async () => {
    const res = await request(container.app)
      .post('/auth/register')
      .send({ email: 'carol@example.com', password: 'customer-password', region: 'RU-SPE' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ role: 'customer', region: SPB });
    expect((await request(container.app).post('/auth/register').send({ email: 'dan@example.com', password: 'customer-password', region: 'x' })).status).toBe(400);
  });
});
