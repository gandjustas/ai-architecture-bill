import { describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  addToCart,
  app,
  cancel,
  checkout,
  createAdmin,
  createProduct,
  getNotifications,
  getOrder,
  goodCard,
  pay,
  registerUser,
} from './helpers';

const SPB_ADDRESS = { region: 'spb', city: 'Saint Petersburg', street: 'Nevsky 1', postalCode: '190000' };

async function setupRegionalOrders() {
  const adminMoscow = await createAdmin(); // region moscow
  const managerMoscow = await registerUser({ role: 'manager', region: 'moscow' });
  const managerSpb = await registerUser({ role: 'manager', region: 'spb' });
  const supportMoscow = await registerUser({ role: 'support', region: 'moscow' });
  const supportSpb = await registerUser({ role: 'support', region: 'spb' });
  const buyerMoscow = await registerUser({ region: 'moscow' });
  const buyerSpb = await registerUser({ region: 'spb' });

  const product = await createProduct(adminMoscow.token, { name: 'Sofa', price: 800000, stock: 10 });

  await addToCart(buyerMoscow.token, product.id, 1);
  const moscowOrder = await checkout(buyerMoscow.token); // default moscow address

  await addToCart(buyerSpb.token, product.id, 1);
  const spbOrder = await checkout(buyerSpb.token, { deliveryAddress: SPB_ADDRESS });
  await pay(buyerSpb.token, spbOrder.id, goodCard); // paid spb order for cancel tests

  return {
    adminMoscow,
    managerMoscow,
    managerSpb,
    supportMoscow,
    supportSpb,
    buyerMoscow,
    buyerSpb,
    product,
    moscowOrder,
    spbOrder,
  };
}

describe('region on users and orders', () => {
  it('registration stores the region and /me returns it', async () => {
    const user = await registerUser({ region: 'kazan' });
    expect(user.user.region).toBe('kazan');

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`);
    expect(me.body.user.region).toBe('kazan');
  });

  it('normalizes the region (case and whitespace)', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'norm@example.com', password: 'password123', region: '  Moscow ' });
    expect(res.status).toBe(201);
    expect(res.body.user.region).toBe('moscow');
  });

  it('registration requires a region', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'noregion@example.com', password: 'password123' });
    expect(res.status).toBe(400);
  });

  it('the delivery region comes from the delivery address', async () => {
    const admin = await createAdmin();
    const buyer = await registerUser({ region: 'spb' });
    const product = await createProduct(admin.token, { price: 100000, stock: 3 });
    await addToCart(buyer.token, product.id, 1);

    const order = await checkout(buyer.token, {
      deliveryAddress: { region: 'SPB', city: 'Saint Petersburg', street: 'Nevsky 1' },
    });

    expect(order.deliveryRegion).toBe('spb');
    expect(order.deliveryAddress).toEqual({
      region: 'spb',
      city: 'Saint Petersburg',
      street: 'Nevsky 1',
      postalCode: undefined,
    });
  });

  it('checkout requires a delivery address with a region', async () => {
    const admin = await createAdmin();
    const buyer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 3 });
    await addToCart(buyer.token, product.id, 1);

    const missing = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({});
    expect(missing.status).toBe(400);

    const emptyRegion = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: '   ', city: 'Moscow', street: 'Tverskaya 1' } });
    expect(emptyRegion.status).toBe(400);

    const badAddress = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: 'moscow', city: 'Moscow', street: 'Tverskaya 1', extra: 'nope' } });
    expect(badAddress.status).toBe(400);
  });
});

describe('regional visibility of orders', () => {
  it('a manager sees only the orders of their region', async () => {
    const { managerMoscow, managerSpb, moscowOrder, spbOrder, buyerSpb } = await setupRegionalOrders();

    const moscowList = await request(app).get('/api/orders').set('Authorization', `Bearer ${managerMoscow.token}`);
    expect(moscowList.status).toBe(200);
    expect(moscowList.body.map((o: { id: number }) => o.id)).toContain(moscowOrder.id);
    expect(moscowList.body.map((o: { id: number }) => o.id)).not.toContain(spbOrder.id);

    const spbList = await request(app).get('/api/orders').set('Authorization', `Bearer ${managerSpb.token}`);
    expect(spbList.body.map((o: { id: number }) => o.id)).toEqual([spbOrder.id]);

    // A manager cannot even fetch a foreign-region order.
    const foreign = await getOrder(managerMoscow.token, spbOrder.id);
    expect(foreign.status).toBe(404);
    expect(buyerSpb.user.id).toBeGreaterThan(0);
  });

  it('an admin sees and cancels only orders of their region', async () => {
    const { adminMoscow, buyerSpb, spbOrder, moscowOrder } = await setupRegionalOrders();

    // Foreign-region order is invisible and cannot be cancelled.
    expect((await getOrder(adminMoscow.token, spbOrder.id)).status).toBe(404);
    const foreignCancel = await cancel(adminMoscow.token, spbOrder.id, 'Out of my region');
    expect(foreignCancel.status).toBe(404);
    expect((await getOrder(buyerSpb.token, spbOrder.id)).body.status).toBe('paid');

    // Same-region order of another buyer: visible and cancellable.
    const sameRegion = await cancel(adminMoscow.token, moscowOrder.id, 'Regional cleanup');
    expect(sameRegion.status).toBe(200);
    expect(sameRegion.body.status).toBe('cancelled');
  });

  it('a customer still sees only their own orders regardless of regions', async () => {
    const { buyerMoscow, buyerSpb, moscowOrder, spbOrder } = await setupRegionalOrders();

    const spbList = await request(app).get('/api/orders').set('Authorization', `Bearer ${buyerSpb.token}`);
    expect(spbList.body.map((o: { id: number }) => o.id)).toEqual([spbOrder.id]);

    const moscowList = await request(app).get('/api/orders').set('Authorization', `Bearer ${buyerMoscow.token}`);
    expect(moscowList.body.map((o: { id: number }) => o.id)).toEqual([moscowOrder.id]);
  });

  it('an owner can cancel their own order delivered to another region', async () => {
    const { buyerSpb, spbOrder } = await setupRegionalOrders();

    const res = await cancel(buyerSpb.token, spbOrder.id, 'Moving to another city');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });
});

describe('regional visibility of payments', () => {
  it('support sees payments of their region only', async () => {
    const { supportMoscow, supportSpb, moscowOrder, spbOrder } = await setupRegionalOrders();

    const moscowPayments = await request(app)
      .get('/api/payments')
      .set('Authorization', `Bearer ${supportMoscow.token}`);
    expect(moscowPayments.status).toBe(200);
    expect(moscowPayments.body.some((p: { orderId: number }) => p.orderId === moscowOrder.id)).toBe(false); // unpaid
    expect(moscowPayments.body.some((p: { orderId: number }) => p.orderId === spbOrder.id)).toBe(false);

    const spbPayments = await request(app).get('/api/payments').set('Authorization', `Bearer ${supportSpb.token}`);
    expect(spbPayments.status).toBe(200);
    expect(spbPayments.body.some((p: { orderId: number }) => p.orderId === spbOrder.id)).toBe(true);

    // Filtering by a foreign-region order leaks nothing.
    const filtered = await request(app)
      .get(`/api/payments?orderId=${spbOrder.id}`)
      .set('Authorization', `Bearer ${supportMoscow.token}`);
    expect(filtered.body).toEqual([]);
  });

  it('managers and admins also get a regional payments view', async () => {
    const { managerSpb, adminMoscow, spbOrder, moscowOrder } = await setupRegionalOrders();

    const spbPayments = await request(app).get('/api/payments').set('Authorization', `Bearer ${managerSpb.token}`);
    expect(spbPayments.status).toBe(200);
    expect(spbPayments.body.some((p: { orderId: number }) => p.orderId === spbOrder.id)).toBe(true);

    const moscowPayments = await request(app).get('/api/payments').set('Authorization', `Bearer ${adminMoscow.token}`);
    expect(moscowPayments.body.some((p: { orderId: number }) => p.orderId === moscowOrder.id)).toBe(false);
    expect(moscowPayments.body.some((p: { orderId: number }) => p.orderId === spbOrder.id)).toBe(false);
  });

  it('regional admins still get buyer notifications region-wide (unchanged behaviour)', async () => {
    const { buyerSpb, spbOrder } = await setupRegionalOrders();
    await cancel(buyerSpb.token, spbOrder.id, 'Wrong city');
    const notifications = await getNotifications(buyerSpb.token);
    expect(notifications.body.length).toBeGreaterThan(0);
  });
});
