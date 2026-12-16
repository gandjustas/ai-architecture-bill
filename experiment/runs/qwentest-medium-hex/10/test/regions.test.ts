import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addToCart,
  checkout,
  createProduct,
  getStock,
  registerUser,
  setupTestApp,
  TestContext,
  truncateAll,
} from './helpers';

const GOOD_CARD = '4111111111111111';
const MOW = 'RU-MOW';
const SPE = 'RU-SPE';

let ctx: TestContext;
let adminMow: { token: string; userId: string };
let adminSpb: { token: string; userId: string };
let managerMow: { token: string; userId: string };
let managerSpb: { token: string; userId: string };
let supportMow: { token: string; userId: string };
let supportSpb: { token: string; userId: string };
let buyer: { token: string; userId: string };
let productId: string;

beforeAll(async () => {
  ctx = await setupTestApp();
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  adminMow = await registerUser(ctx.app, 'admin-mow@example.com', 'admin', MOW);
  adminSpb = await registerUser(ctx.app, 'admin-spb@example.com', 'admin', SPE);
  managerMow = await registerUser(ctx.app, 'manager-mow@example.com', 'manager', MOW);
  managerSpb = await registerUser(ctx.app, 'manager-spb@example.com', 'manager', SPE);
  supportMow = await registerUser(ctx.app, 'support-mow@example.com', 'support', MOW);
  supportSpb = await registerUser(ctx.app, 'support-spb@example.com', 'support', SPE);
  buyer = await registerUser(ctx.app, 'buyer@example.com', 'customer', MOW);
  const product = await createProduct(ctx.app, adminMow.token, { name: 'Item', priceKopecks: 10000, stock: 100 });
  productId = product.id;
});

async function makeOrder(region: string, user = buyer) {
  await addToCart(ctx.app, user.token, productId, 1);
  return checkout(ctx.app, user.token, undefined, region);
}

async function payOrder(user: { token: string }, orderId: string) {
  await request(ctx.app)
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${user.token}`)
    .send({ method: 'card', cardNumber: GOOD_CARD })
    .expect(200);
}

describe('region at registration and checkout', () => {
  it('staff must register with a region, customer may omit it', async () => {
    for (const role of ['manager', 'support', 'admin']) {
      await request(ctx.app)
        .post('/api/auth/register')
        .send({ email: `no-region-${role}@example.com`, password: 'password123', role })
        .expect(400);
    }
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'plain@example.com', password: 'password123' })
      .expect(201);
    expect(res.body.user.region).toBeNull();
  });

  it('checkout requires a delivery address with a region', async () => {
    await addToCart(ctx.app, buyer.token, productId, 1);
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(400);
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: {} })
      .expect(400);
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: '  ' } })
      .expect(400);
  });

  it('order stores the delivery region from the address', async () => {
    const order = await makeOrder('  RU-SPE  ');
    expect(order.deliveryRegion).toBe('RU-SPE');
    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.deliveryRegion).toBe('RU-SPE');
  });
});

describe('manager and admin see only their region', () => {
  it('order lists are region-scoped for manager and admin', async () => {
    const mowOrder = await makeOrder(MOW);
    const speOrder = await makeOrder(SPE);

    for (const staff of [managerMow, adminMow]) {
      const list = await request(ctx.app)
        .get('/api/orders')
        .set('Authorization', `Bearer ${staff.token}`)
        .expect(200);
      expect(list.body.orders.map((o: { id: string }) => o.id)).toEqual([mowOrder.id]);
    }
    for (const staff of [managerSpb, adminSpb]) {
      const list = await request(ctx.app)
        .get('/api/orders')
        .set('Authorization', `Bearer ${staff.token}`)
        .expect(200);
      expect(list.body.orders.map((o: { id: string }) => o.id)).toEqual([speOrder.id]);
    }
  });

  it('single order read is region-scoped', async () => {
    const speOrder = await makeOrder(SPE);
    await request(ctx.app)
      .get(`/api/orders/${speOrder.id}`)
      .set('Authorization', `Bearer ${managerMow.token}`)
      .expect(403);
    await request(ctx.app)
      .get(`/api/orders/${speOrder.id}`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .expect(403);
    await request(ctx.app)
      .get(`/api/orders/${speOrder.id}`)
      .set('Authorization', `Bearer ${adminSpb.token}`)
      .expect(200);
  });

  it('admin cancels only orders of their own region', async () => {
    const mowOrder = await makeOrder(MOW);
    const speOrder = await makeOrder(SPE);
    await payOrder(buyer, speOrder.id);

    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/cancel`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .send({ reason: 'cross-region attempt' })
      .expect(403);
    expect(await getStock(ctx.db, productId)).toBe(98);

    await request(ctx.app)
      .post(`/api/orders/${mowOrder.id}/cancel`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .send({ reason: 'own region' })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/cancel`)
      .set('Authorization', `Bearer ${adminSpb.token}`)
      .send({ reason: 'own region' })
      .expect(200);
    expect(await getStock(ctx.db, productId)).toBe(100);
  });

  it('admin delivery and assembly are region-scoped too', async () => {
    const speOrder = await makeOrder(SPE);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/start-assembly`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .expect(403);
    await payOrder(buyer, speOrder.id);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/deliver`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .expect(403);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/deliver`)
      .set('Authorization', `Bearer ${adminSpb.token}`)
      .expect(200);
  });

  it('admin cannot pay an order of another region', async () => {
    const speOrder = await makeOrder(SPE);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/pay`)
      .set('Authorization', `Bearer ${adminMow.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(403);
  });
});

describe('support sees payments only in their region', () => {
  it('payments access is region-scoped for support and admin', async () => {
    const mowOrder = await makeOrder(MOW);
    const speOrder = await makeOrder(SPE);
    await payOrder(buyer, mowOrder.id);
    await payOrder(buyer, speOrder.id);

    await request(ctx.app)
      .get(`/api/orders/${mowOrder.id}/payments`)
      .set('Authorization', `Bearer ${supportMow.token}`)
      .expect(200);
    await request(ctx.app)
      .get(`/api/orders/${speOrder.id}/payments`)
      .set('Authorization', `Bearer ${supportMow.token}`)
      .expect(403);
    await request(ctx.app)
      .get(`/api/orders/${speOrder.id}/payments`)
      .set('Authorization', `Bearer ${supportSpb.token}`)
      .expect(200);
    await request(ctx.app)
      .get(`/api/orders/${mowOrder.id}/payments`)
      .set('Authorization', `Bearer ${adminSpb.token}`)
      .expect(403);
  });

  it('support order list is region-scoped', async () => {
    const mowOrder = await makeOrder(MOW);
    await makeOrder(SPE);
    const list = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${supportMow.token}`)
      .expect(200);
    expect(list.body.orders.map((o: { id: string }) => o.id)).toEqual([mowOrder.id]);
  });
});

describe('customer access is unchanged', () => {
  it('buyer sees all of their own orders regardless of delivery region', async () => {
    const mowOrder = await makeOrder(MOW);
    const speOrder = await makeOrder(SPE);
    const list = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(list.body.orders.map((o: { id: string }) => o.id).sort()).toEqual(
      [mowOrder.id, speOrder.id].sort(),
    );
  });

  it('foreign customer cannot read or cancel even within the same region', async () => {
    const mowOrder = await makeOrder(MOW);
    const anotherMow = await registerUser(ctx.app, 'another-mow@example.com', 'customer', MOW);
    await request(ctx.app)
      .get(`/api/orders/${mowOrder.id}`)
      .set('Authorization', `Bearer ${anotherMow.token}`)
      .expect(403);
    await request(ctx.app)
      .post(`/api/orders/${mowOrder.id}/cancel`)
      .set('Authorization', `Bearer ${anotherMow.token}`)
      .send({ reason: 'attempt' })
      .expect(403);
  });

  it('owner can cancel their own order in any delivery region', async () => {
    const speOrder = await makeOrder(SPE);
    await request(ctx.app)
      .post(`/api/orders/${speOrder.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'own order' })
      .expect(200);
  });
});
