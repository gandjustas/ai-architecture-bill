import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Order } from '../src/orders/domain/order';
import { Role } from '../src/shared/domain/actor';
import { DomainError } from '../src/shared/domain/errors';
import { ADDRESS, bearer, REGION, setupTestApp, VALID_CARD } from './helpers';

const now = new Date();

function paidOrder(lines: { id: string; price: number; qty: number }[], promoCode?: string) {
  const o = Order.place({
    id: 'o',
    customerId: 'c',
    deliveryAddress: ADDRESS,
    promoCode,
    lines: lines.map((l) => ({ productId: l.id, productName: l.id, unitPriceKopecks: l.price, quantity: l.qty, currency: 'RUB' })),
    now,
  });
  o.markPaid(now);
  return o;
}

describe('partial refund of items (domain)', () => {
  it('amount is the returned units price reduced by the order discount', () => {
    // subtotal 7000 RUB > 5000 -> 10% discount, total 6300
    const o = paidOrder([{ id: 'a', price: 3000_00, qty: 2 }, { id: 'b', price: 1000_00, qty: 1 }]);
    expect(o.totalKopecks).toBe(6300_00);
    const r = o.refundItems([{ productId: 'a', quantity: 1 }], 'damaged', now);
    expect(r).toEqual({ amountKopecks: 2700_00, items: [{ productId: 'a', quantity: 1 }], reason: 'damaged' });
    expect(o.status).toBe('paid');
    expect(o.refundedKopecks).toBe(2700_00);
    expect(o.lines.find((l) => l.productId === 'a')!.refundedQuantity).toBe(1);
  });

  it('several refunds never lose or exceed a kopeck: the last one takes the rest', () => {
    // subtotal 999.99, SALE20 -> discount 199.99, total 800.00
    const o = paidOrder([{ id: 'a', price: 333_33, qty: 3 }], 'SALE20');
    expect(o.totalKopecks).toBe(800_00);
    const amounts = [1, 1, 1].map(() => o.refundItems([{ productId: 'a', quantity: 1 }], 'r', now).amountKopecks);
    expect(amounts).toEqual([266_66, 266_66, 266_68]);
    expect(o.refundedKopecks).toBe(o.paidKopecks);
    expect(() => o.refundItems([{ productId: 'a', quantity: 1 }], 'r', now)).toThrow(/only 0 not yet returned/);
  });

  it('validates items, quantities, reason and order status', () => {
    const o = paidOrder([{ id: 'a', price: 500_00, qty: 2 }]);
    expect(() => o.refundItems([], 'r', now)).toThrow(DomainError);
    expect(() => o.refundItems([{ productId: 'x', quantity: 1 }], 'r', now)).toThrow(/not in the order/);
    expect(() => o.refundItems([{ productId: 'a', quantity: 3 }], 'r', now)).toThrow(/only 2 not yet returned/);
    expect(() => o.refundItems([{ productId: 'a', quantity: 1 }, { productId: 'a', quantity: 2 }], 'r', now)).toThrow(/only 2/);
    expect(() => o.refundItems([{ productId: 'a', quantity: 1 }], ' ', now)).toThrow(/reason is required/);
    const unpaid = Order.place({
      id: 'u', customerId: 'c', deliveryAddress: ADDRESS, now,
      lines: [{ productId: 'a', productName: 'a', unitPriceKopecks: 500_00, quantity: 1, currency: 'RUB' }],
    });
    expect(() => unpaid.refundItems([{ productId: 'a', quantity: 1 }], 'r', now)).toThrow(/only a paid order/);
  });

  it('cancellation after a partial refund returns only the rest of the money', () => {
    const o = paidOrder([{ id: 'a', price: 500_00, qty: 2 }]);
    o.refundItems([{ productId: 'a', quantity: 1 }], 'r', now);
    expect(o.unreturnedItems).toEqual([{ productId: 'a', quantity: 1 }]);
    expect(o.cancel('changed my mind', now)).toMatchObject({ refundRequired: true });
    expect(o.refundedKopecks).toBe(1000_00);
  });
});

describe('partial refund of items (API)', () => {
  let t: Awaited<ReturnType<typeof setupTestApp>>;

  beforeAll(async () => {
    t = await setupTestApp();
  });
  afterAll(async () => {
    await t.db.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function staff(role: Role, region = REGION) {
    const user = await t.customer(`${role}-${Math.random().toString(36).slice(2)}@shop.test`);
    const admin = bearer(await t.adminToken());
    await t.http().patch(`/users/${user.id}/role`).set(admin).send({ role }).expect(200);
    await t.http().patch(`/users/${user.id}/region`).set(admin).send({ region }).expect(200);
    return user;
  }

  async function placeOrder(token: string, items: { price: number; qty: number }[], promoCode?: string) {
    const products = [];
    for (const [i, it] of items.entries()) {
      const p = await t.product(`Item ${i}`, it.price, 10);
      await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity: it.qty }).expect(201);
      products.push(p);
    }
    const order = (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS, promoCode }).expect(201)).body;
    return { order, products };
  }

  const refund = (token: string, orderId: string, body: object) =>
    t.http().post(`/orders/${orderId}/refunds`).set(bearer(token)).send(body);
  const refundsOf = async (orderId: string) =>
    (await t.db.query('SELECT payment_id, method, amount_kopecks, reason FROM refunds WHERE order_id = $1 ORDER BY created_at', [orderId])).rows;
  const paymentsOf = async (orderId: string) =>
    (
      await t.db.query('SELECT id, method, status, amount_kopecks, refunded_kopecks FROM payments WHERE order_id = $1 ORDER BY created_at', [
        orderId,
      ])
    ).rows;

  it('manager refunds part of the items without cancelling; units go back to stock', async () => {
    const c = await t.customer();
    const { order, products } = await placeOrder(c.token, [{ price: 3000_00, qty: 2 }, { price: 1000_00, qty: 1 }]);
    expect(order.totalKopecks).toBe(6300_00);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    const manager = await staff('manager');

    const res = await refund(manager.token, order.id, { items: [{ productId: products[0].id, quantity: 1 }], reason: 'damaged item' }).expect(201);
    expect(res.body).toMatchObject({
      status: 'paid',
      refundedKopecks: 2700_00,
      refund: { method: 'card', amountKopecks: 2700_00, currency: 'RUB', reason: 'damaged item', items: [{ productId: products[0].id, quantity: 1 }] },
    });
    expect(res.body.items.find((i: any) => i.productId === products[0].id).refundedQuantity).toBe(1);
    expect(await t.stockOf(products[0].id)).toBe(9);
    expect(await t.stockOf(products[1].id)).toBe(9);
    expect(await refundsOf(order.id)).toMatchObject([{ method: 'card', amount_kopecks: '270000', reason: 'damaged item' }]);
    expect(await paymentsOf(order.id)).toMatchObject([{ status: 'succeeded', refunded_kopecks: '270000' }]);

    // a second refund of the same order, then the rest: refunds never exceed what was paid
    await refund(manager.token, order.id, { items: [{ productId: products[1].id, quantity: 1 }], reason: 'second' }).expect(201);
    const last = await refund(await t.adminToken(), order.id, { items: [{ productId: products[0].id, quantity: 1 }], reason: 'last' }).expect(201);
    expect(last.body.refundedKopecks).toBe(6300_00);
    expect((await refundsOf(order.id)).map((r: any) => Number(r.amount_kopecks))).toEqual([2700_00, 900_00, 2700_00]);
    expect(await paymentsOf(order.id)).toMatchObject([{ status: 'refunded', refunded_kopecks: '630000' }]);
    await refund(manager.token, order.id, { items: [{ productId: products[0].id, quantity: 1 }], reason: 'again' }).expect(409);
    expect(await t.stockOf(products[0].id)).toBe(10);
  });

  it('spreads the refund over several payments; cancellation then returns only the rest', async () => {
    const c = await t.customer();
    const { order, products } = await placeOrder(c.token, [{ price: 250_00, qty: 4 }]);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ ...VALID_CARD, amountKopecks: 300_00 }).expect(201);
    const pp = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    await t.http().post(`/payments/${pp.body.id}/capture`).set(bearer(c.token)).expect(201);
    const manager = await staff('manager');

    const res = await refund(manager.token, order.id, { items: [{ productId: products[0].id, quantity: 2 }], reason: 'returned' }).expect(201);
    expect(res.body.refund).toMatchObject({ method: 'mixed', amountKopecks: 500_00 });
    expect(res.body.refund.refunds.map((r: any) => [r.method, r.amountKopecks])).toEqual([
      ['card', 300_00],
      ['paypal', 200_00],
    ]);
    expect(await paymentsOf(order.id)).toMatchObject([
      { method: 'card', status: 'refunded', refunded_kopecks: '30000' },
      { method: 'paypal', status: 'succeeded', refunded_kopecks: '20000' },
    ]);
    expect(await t.stockOf(products[0].id)).toBe(8);

    const cancelled = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(cancelled.body.refund).toMatchObject({ method: 'paypal', amountKopecks: 500_00 });
    expect(await t.stockOf(products[0].id)).toBe(10);
    const total = (await refundsOf(order.id)).reduce((s: number, r: any) => s + Number(r.amount_kopecks), 0);
    expect(total).toBe(1000_00);
    expect(await paymentsOf(order.id)).toMatchObject([{ status: 'refunded' }, { status: 'refunded', refunded_kopecks: '70000' }]);
  });

  it('only managers and admins of the order region may refund items', async () => {
    const c = await t.customer();
    const { order, products } = await placeOrder(c.token, [{ price: 500_00, qty: 2 }]);
    const body = { items: [{ productId: products[0].id, quantity: 1 }], reason: 'r' };
    await refund(c.token, order.id, body).expect(403);
    await refund((await staff('support')).token, order.id, body).expect(404);
    await refund((await staff('manager', 'SPB')).token, order.id, body).expect(404);
    await refund((await staff('admin', 'SPB')).token, order.id, body).expect(404);
    const manager = await staff('manager');
    await refund(manager.token, order.id, body).expect(409); // not paid yet
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    await refund(manager.token, order.id, { items: body.items }).expect(400);
    await refund(manager.token, order.id, { items: [], reason: 'r' }).expect(400);
    await refund(manager.token, order.id, { items: [{ productId: products[0].id, quantity: 3 }], reason: 'r' }).expect(409);
    expect(await refundsOf(order.id)).toEqual([]);
    expect(await t.stockOf(products[0].id)).toBe(8);
  });

  it('a delivered order can be refunded partially, with the discount applied', async () => {
    const c = await t.customer();
    const { order, products } = await placeOrder(c.token, [{ price: 500_00, qty: 2 }], 'SALE20');
    expect(order.totalKopecks).toBe(800_00);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    const admin = bearer(await t.adminToken());
    await t.http().post(`/orders/${order.id}/deliver`).set(admin).expect(200);
    const res = await t.http().post(`/orders/${order.id}/refunds`).set(admin)
      .send({ items: [{ productId: products[0].id, quantity: 1 }], reason: 'returned after delivery' })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'delivered', refundedKopecks: 400_00, refund: { amountKopecks: 400_00 } });
  });
});
