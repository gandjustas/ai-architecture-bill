import { describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  addToCart,
  app,
  cancel,
  checkout,
  createAdmin,
  createProduct,
  deliver,
  getNotifications,
  getOrder,
  getProduct,
  goodCard,
  pay,
  registerUser,
} from './helpers';

async function setupTwoCustomerOrders() {
  const admin = await createAdmin();
  const manager = await registerUser({ role: 'manager' });
  const support = await registerUser({ role: 'support' });
  const alice = await registerUser();
  const bob = await registerUser();
  const product = await createProduct(admin.token, { name: 'Headset', price: 400000, stock: 10 });

  // Alice: a PAID order.
  await addToCart(alice.token, product.id, 1);
  const aliceOrder = await checkout(alice.token);
  await pay(alice.token, aliceOrder.id, goodCard);

  // Bob: an UNPAID order.
  await addToCart(bob.token, product.id, 2);
  const bobOrder = await checkout(bob.token);

  return { admin, manager, support, alice, bob, product, aliceOrder, bobOrder };
}

describe('registration with staff roles', () => {
  it('registers manager and support users', async () => {
    const manager = await registerUser({ role: 'manager' });
    const support = await registerUser({ role: 'support' });
    expect(manager.user.role).toBe('manager');
    expect(support.user.role).toBe('support');
  });

  it('rejects unknown roles', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'evil@example.com', password: 'password123', role: 'superuser' });
    expect(res.status).toBe(400);
  });
});

describe('order visibility per role', () => {
  it('manager sees all orders and their details', async () => {
    const { manager, alice, bob, aliceOrder, bobOrder } = await setupTwoCustomerOrders();

    const list = await request(app).get('/api/orders').set('Authorization', `Bearer ${manager.token}`);
    expect(list.status).toBe(200);
    const ids = list.body.map((o: { id: number }) => o.id).sort((a: number, b: number) => a - b);
    expect(ids).toEqual([aliceOrder.id, bobOrder.id].sort((a, b) => a - b));

    const detail = await getOrder(manager.token, aliceOrder.id);
    expect(detail.status).toBe(200);
    expect(detail.body.userId).toBe(alice.user.id);
    expect(detail.body.items[0].name).toBe('Headset');
    expect(bob.user.id).toBeGreaterThan(0);
  });

  it('support does not see other users\u2019 orders', async () => {
    const { support, aliceOrder } = await setupTwoCustomerOrders();

    const list = await request(app).get('/api/orders').set('Authorization', `Bearer ${support.token}`);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);

    const detail = await getOrder(support.token, aliceOrder.id);
    expect(detail.status).toBe(404);
  });

  it('a customer still sees only their own orders', async () => {
    const { alice, aliceOrder, bobOrder } = await setupTwoCustomerOrders();
    const list = await request(app).get('/api/orders').set('Authorization', `Bearer ${alice.token}`);
    expect(list.body.map((o: { id: number }) => o.id)).toEqual([aliceOrder.id]);
    expect(list.body.map((o: { id: number }) => o.id)).not.toContain(bobOrder.id);
  });
});

describe('payments visibility', () => {
  it('support sees payments of all orders and can filter by order', async () => {
    const { support, aliceOrder, bobOrder } = await setupTwoCustomerOrders();

    const all = await request(app).get('/api/payments').set('Authorization', `Bearer ${support.token}`);
    expect(all.status).toBe(200);
    const alicePayment = all.body.find((p: { orderId: number }) => p.orderId === aliceOrder.id);
    expect(alicePayment).toMatchObject({ method: 'card', status: 'succeeded', amount: 400000, currency: 'RUB' });
    expect(all.body.some((p: { orderId: number }) => p.orderId === bobOrder.id)).toBe(false);

    const filtered = await request(app)
      .get(`/api/payments?orderId=${aliceOrder.id}`)
      .set('Authorization', `Bearer ${support.token}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0].orderId).toBe(aliceOrder.id);
  });

  it('the payments endpoint is for staff only', async () => {
    const { admin, manager, alice } = await setupTwoCustomerOrders();

    const guest = await request(app).get('/api/payments');
    expect(guest.status).toBe(401);

    const customer = await request(app).get('/api/payments').set('Authorization', `Bearer ${alice.token}`);
    expect(customer.status).toBe(403);

    const managerRes = await request(app).get('/api/payments').set('Authorization', `Bearer ${manager.token}`);
    expect(managerRes.status).toBe(200);

    const adminRes = await request(app).get('/api/payments').set('Authorization', `Bearer ${admin.token}`);
    expect(adminRes.status).toBe(200);
  });
});

describe('who may cancel orders', () => {
  it('admin cancels another user\u2019s unpaid order; the buyer gets notified', async () => {
    const { admin, bob, bobOrder } = await setupTwoCustomerOrders();

    const res = await cancel(admin.token, bobOrder.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');

    const notifications = await getNotifications(bob.token);
    expect(notifications.body.some((n: { payload: { orderId: number } }) => n.payload.orderId === bobOrder.id)).toBe(
      true,
    );
  });

  it('admin cancels another user\u2019s paid order with a refund', async () => {
    const { admin, alice, aliceOrder } = await setupTwoCustomerOrders();

    const res = await cancel(admin.token, aliceOrder.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', status: 'succeeded', amount: 400000 });

    const notifications = await getNotifications(alice.token);
    const cancelled = notifications.body.find(
      (n: { payload: { orderId: number } }) => n.payload.orderId === aliceOrder.id,
    );
    expect(cancelled.type).toBe('order_cancelled');
    expect(cancelled.payload.refunds[0].provider).toBe('card');
  });

  it('support cannot cancel other users\u2019 orders (no refunds)', async () => {
    const { support, alice, aliceOrder, bobOrder } = await setupTwoCustomerOrders();

    const paidAttempt = await cancel(support.token, aliceOrder.id);
    expect(paidAttempt.status).toBe(404);
    // The paid order was not touched: no refund, still paid.
    const stored = await getOrder(alice.token, aliceOrder.id);
    expect(stored.body.status).toBe('paid');
    expect(stored.body.refunds).toHaveLength(0);

    const unpaidAttempt = await cancel(support.token, bobOrder.id);
    expect(unpaidAttempt.status).toBe(404);
  });

  it('manager sees orders but cannot cancel other users\u2019 orders', async () => {
    const { manager, alice, aliceOrder } = await setupTwoCustomerOrders();

    expect((await getOrder(manager.token, aliceOrder.id)).status).toBe(200);

    const res = await cancel(manager.token, aliceOrder.id);
    expect(res.status).toBe(404);
    expect((await getOrder(alice.token, aliceOrder.id)).body.status).toBe('paid');
  });

  it('admin still cannot cancel delivered orders', async () => {
    const { admin, alice, aliceOrder } = await setupTwoCustomerOrders();
    await deliver(admin.token, aliceOrder.id);

    const res = await cancel(admin.token, aliceOrder.id);

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Delivered');
    expect((await getOrder(alice.token, aliceOrder.id)).body.status).toBe('delivered');
  });

  it('returns 404 for an unknown order', async () => {
    const { admin } = await setupTwoCustomerOrders();
    const res = await cancel(admin.token, 999999);
    expect(res.status).toBe(404);
  });
});

describe('staff restrictions on catalog and delivery', () => {
  it('manager and support cannot manage the catalog', async () => {
    const { manager, support } = await setupTwoCustomerOrders();

    for (const token of [manager.token, support.token]) {
      const res = await request(app)
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Nope', price: 100, stock: 1 });
      expect(res.status).toBe(403);
    }
  });

  it('manager and support cannot mark orders as delivered', async () => {
    const { manager, support, alice, aliceOrder } = await setupTwoCustomerOrders();

    expect((await deliver(manager.token, aliceOrder.id)).status).toBe(403);
    expect((await deliver(support.token, aliceOrder.id)).status).toBe(403);
    expect((await getOrder(alice.token, aliceOrder.id)).body.status).toBe('paid');
  });
});

describe('staff members are also buyers', () => {
  it('support can place orders and see their own order', async () => {
    const { admin } = await setupTwoCustomerOrders();
    const support = await registerUser({ role: 'support' });
    const product = await createProduct(admin.token, { name: 'Self purchase', price: 10000, stock: 3 });

    await addToCart(support.token, product.id, 1);
    const order = await checkout(support.token);

    const list = await request(app).get('/api/orders').set('Authorization', `Bearer ${support.token}`);
    expect(list.body.map((o: { id: number }) => o.id)).toEqual([order.id]);

    const detail = await getOrder(support.token, order.id);
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('pending_payment');
  });
});
