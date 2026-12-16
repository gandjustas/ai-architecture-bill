import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';


import { createApp } from '../src/app';
import { initDb, pool } from '../src/db';
import { outbox } from '../src/notifier';
import { paypalApi } from '../src/paypal';

const app = createApp();
const ADDR = { region: 'Moscow', address: 'Tverskaya 1, apt 5' };
const OK_CARD = { number: '4111 1111 1111 1111', expiry: '12/30', cvc: '123' };

async function signup(email: string, password = 'secret1') {
  await request(app).post('/auth/register').send({ email, password }).expect(201);
  const r = await request(app).post('/auth/login').send({ email, password }).expect(200);
  return r.body.token as string;
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

let admin: string, alice: string, bob: string;
let pid: number;
const stockOf = async (id: number) => (await request(app).get(`/products/${id}`)).body.stock;

beforeAll(async () => { await initDb(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => {
  await pool.query('TRUNCATE order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE');
  admin = await signup('admin@shop.test');
  alice = await signup('alice@shop.test');
  bob = await signup('bob@shop.test');
  await pool.query("UPDATE users SET region='moscow' WHERE email='admin@shop.test'");
  const p = await request(app).post('/products').set(bearer(admin)).send({ name: 'Mug', priceKopecks: 25050, stock: 10 }).expect(201);
  pid = p.body.id;
});

async function makeOrderTo(token: string, region: string, qty = 1) {
  await request(app).post('/cart/items').set(bearer(token)).send({ productId: pid, quantity: qty }).expect(201);
  const r = await request(app).post('/orders').set(bearer(token)).send({ deliveryAddress: { region, address: 'Lenina 10' } }).expect(201);
  return r.body;
}

async function makeOrder(token: string, qty = 3) {
  await request(app).post('/cart/items').set(bearer(token)).send({ productId: pid, quantity: qty }).expect(201);
  const r = await request(app).post('/orders').set(bearer(token)).send({ deliveryAddress: ADDR }).expect(201);
  return r.body;
}

describe('auth', () => {
  it('registers, rejects duplicates and bad input, logs in', async () => {
    await request(app).post('/auth/register').send({ email: 'alice@shop.test', password: 'secret1' }).expect(409);
    await request(app).post('/auth/register').send({ email: 'bad', password: 'secret1' }).expect(400);
    await request(app).post('/auth/register').send({ email: 'x@y.zz', password: '1' }).expect(400);
    await request(app).post('/auth/login').send({ email: 'alice@shop.test', password: 'wrong' }).expect(401);
    const r = await request(app).post('/auth/login').send({ email: 'alice@shop.test', password: 'secret1' }).expect(200);
    expect(r.body.user.role).toBe('customer');
  });
  it('requires a token and assigns roles', async () => {
    await request(app).get('/cart').expect(401);
    await request(app).get('/cart').set(bearer('garbage')).expect(401);
    const r = await request(app).post('/auth/login').send({ email: 'admin@shop.test', password: 'secret1' });
    expect(r.body.user.role).toBe('admin');
  });
});

describe('catalog', () => {
  it('lists products with price in kopecks and stock', async () => {
    const r = await request(app).get('/products').expect(200);
    expect(r.body[0]).toMatchObject({ name: 'Mug', priceKopecks: 25050, stock: 10 });
  });
  it('only admin can create/update; validates values', async () => {
    await request(app).post('/products').set(bearer(alice)).send({ name: 'X', priceKopecks: 1, stock: 1 }).expect(403);
    await request(app).post('/products').set(bearer(admin)).send({ name: 'X', priceKopecks: 1.5, stock: 1 }).expect(400);
    await request(app).post('/products').set(bearer(admin)).send({ name: 'X', priceKopecks: 1, stock: -1 }).expect(400);
    await request(app).patch(`/products/${pid}`).set(bearer(alice)).send({ stock: 5 }).expect(403);
    const r = await request(app).patch(`/products/${pid}`).set(bearer(admin)).send({ stock: 5, priceKopecks: 100 }).expect(200);
    expect(r.body).toMatchObject({ stock: 5, priceKopecks: 100 });
  });
});

describe('cart', () => {
  it('adds, accumulates, updates, removes and respects stock', async () => {
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 2 }).expect(201);
    let r = await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 3 }).expect(201);
    expect(r.body.items[0].quantity).toBe(5);
    expect(r.body.totalKopecks).toBe(5 * 25050);
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 6 }).expect(409);
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: 999, quantity: 1 }).expect(404);
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 0 }).expect(400);
    r = await request(app).put(`/cart/items/${pid}`).set(bearer(alice)).send({ quantity: 1 }).expect(200);
    expect(r.body.totalKopecks).toBe(25050);
    r = await request(app).get('/cart').set(bearer(bob));
    expect(r.body.items).toEqual([]);
    r = await request(app).delete(`/cart/items/${pid}`).set(bearer(alice)).expect(200);
    expect(r.body.items).toEqual([]);
  });
});

describe('orders', () => {
  it('checkout deducts stock, clears cart, snapshots prices', async () => {
    const o = await makeOrder(alice, 3);
    expect(o).toMatchObject({ status: 'new', totalKopecks: 75150 });
    expect(await stockOf(pid)).toBe(7);
    expect((await request(app).get('/cart').set(bearer(alice))).body.items).toEqual([]);
    await request(app).patch(`/products/${pid}`).set(bearer(admin)).send({ priceKopecks: 1 });
    const again = await request(app).get(`/orders/${o.id}`).set(bearer(alice)).expect(200);
    expect(again.body.items[0].priceKopecks).toBe(25050);
  });
  it('rejects empty cart and insufficient stock without side effects', async () => {
    await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR }).expect(400);
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 8 }).expect(201);
    await request(app).patch(`/products/${pid}`).set(bearer(admin)).send({ stock: 2 });
    await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR }).expect(409);
    expect(await stockOf(pid)).toBe(2);
    expect((await request(app).get('/orders').set(bearer(alice))).body).toEqual([]);
  });
  it('does not oversell under concurrent checkouts', async () => {
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 8 });
    await request(app).post('/cart/items').set(bearer(bob)).send({ productId: pid, quantity: 8 });
    const rs = await Promise.all([alice, bob].map(t => request(app).post('/orders').set(bearer(t)).send({ deliveryAddress: ADDR })));
    expect(rs.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await stockOf(pid)).toBe(2);
  });
  it('pays with card; declined card keeps order unpaid; paid cannot be paid again', async () => {
    const o = await makeOrder(alice);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({}).expect(400);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ card: { ...OK_CARD, number: '4000000000000000' } }).expect(402);
    expect((await request(app).get(`/orders/${o.id}`).set(bearer(alice))).body.status).toBe('new');
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(bob)).send({ card: OK_CARD }).expect(404);
    const r = await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    expect(r.body.status).toBe('paid');
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(409);
  });
  it('pays via PayPal; declined payer keeps order unpaid; method is validated', async () => {
    const o = await makeOrder(alice);
    const pay = (b: object) => request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send(b);
    await pay({ method: 'bitcoin' }).expect(400);
    await pay({ method: 'paypal' }).expect(400);
    await pay({ method: 'paypal', paypal: { email: 'declined@pp.test' } }).expect(402);
    expect((await request(app).get(`/orders/${o.id}`).set(bearer(alice))).body.status).toBe('new');
    const r = await pay({ method: 'paypal', paypal: { email: 'buyer@pp.test' } }).expect(200);
    expect(r.body).toMatchObject({ status: 'paid', paymentMethod: 'paypal' });
    await pay({ method: 'paypal', paypal: { email: 'buyer@pp.test' } }).expect(409);
  });
  it('records card as payment method', async () => {
    const o = await makeOrder(alice);
    const r = await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'card', card: OK_CARD }).expect(200);
    expect(r.body.paymentMethod).toBe('card');
  });
  it('cancels unpaid order and returns stock; cancelled cannot be cancelled again', async () => {
    const o = await makeOrder(alice, 4);
    expect(await stockOf(pid)).toBe(6);
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(bob)).send({ reason: 'changed my mind' }).expect(404);
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
    expect(r.body.status).toBe('cancelled');
    expect(await stockOf(pid)).toBe(10);
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(409);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(409);
    const o2 = await makeOrder(alice, 1);
    await request(app).post(`/orders/${o2.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
    expect(await stockOf(pid)).toBe(10);
  });
  it('cancelling a paid card order refunds, restocks and notifies', async () => {
    const o = await makeOrder(alice, 4);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'card', card: OK_CARD }).expect(200);
    expect(await stockOf(pid)).toBe(6);
    outbox.length = 0;
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
    expect(r.body.status).toBe('cancelled');
    expect(r.body.refundRef).toMatch(/refund/);
    expect(await stockOf(pid)).toBe(10);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe('alice@shop.test');
    expect(outbox[0].body).toContain('1002.00');
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(409);
  });
  it('refunds PayPal orders through PayPal; failed refund changes nothing', async () => {
    const o = await makeOrder(alice, 2);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'paypal', paypal: { email: 'b@pp.test' } }).expect(200);
    const spy = vi.spyOn(paypalApi, 'refund').mockResolvedValueOnce({ id: 'x', status: 'FAILED', amount: { value: '0', currency_code: 'RUB' } });
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(502);
    expect((await request(app).get(`/orders/${o.id}`).set(bearer(alice))).body.status).toBe('paid');
    expect(await stockOf(pid)).toBe(8);
    outbox.length = 0;
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(r.body.refundRef).toMatch(/^REF-/);
    expect(await stockOf(pid)).toBe(10);
    expect(outbox).toHaveLength(1);
    spy.mockRestore();
  });
  it('delivered orders cannot be cancelled; only admin can mark delivered, and only paid ones', async () => {
    const o = await makeOrder(alice, 1);
    await request(app).post(`/orders/${o.id}/deliver`).set(bearer(admin)).expect(409);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    await request(app).post(`/orders/${o.id}/deliver`).set(bearer(alice)).expect(403);
    const r = await request(app).post(`/orders/${o.id}/deliver`).set(bearer(admin)).expect(200);
    expect(r.body.status).toBe('delivered');
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(409);
    expect(await stockOf(pid)).toBe(9);
  });
  it('multi-currency: products have currency, orders cannot mix, payment and refund use order currency', async () => {
    await request(app).post('/products').set(bearer(admin)).send({ name: 'Z', priceKopecks: 1, stock: 1, currency: 'GBP' }).expect(400);
    const usd = (await request(app).post('/products').set(bearer(admin)).send({ name: 'Cap', priceKopecks: 1999, stock: 5, currency: 'USD' }).expect(201)).body;
    expect(usd.currency).toBe('USD');
    expect((await request(app).get(`/products/${pid}`)).body.currency).toBe('RUB');
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 1 }).expect(201);
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: usd.id, quantity: 1 }).expect(409);
    // валюта товара в корзине изменилась админом -> оформление отклоняется
    await request(app).post('/cart/items').set(bearer(bob)).send({ productId: pid, quantity: 1 }).expect(201);
    await request(app).delete(`/cart/items/${pid}`).set(bearer(alice)).expect(200);
    const c = await request(app).post('/cart/items').set(bearer(alice)).send({ productId: usd.id, quantity: 2 }).expect(201);
    expect(c.body.currency).toBe('USD');
    const o = (await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR }).expect(201)).body;
    expect(o).toMatchObject({ currency: 'USD', totalKopecks: 3998 });
    const cp = vi.spyOn(paypalApi, 'createPayment');
    const rf = vi.spyOn(paypalApi, 'refund');
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'paypal', paypal: { email: 'a@pp.test' } }).expect(200);
    expect(cp).toHaveBeenCalledWith(3998, 'a@pp.test', 'USD');
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
    expect(rf).toHaveBeenCalledWith(expect.any(String), 3998, 'USD', 'changed my mind');
    expect(outbox[outbox.length - 1].body).toContain('USD');
    cp.mockRestore(); rf.mockRestore();
    // смешанная корзина через смену валюты товара админом
    await request(app).post('/cart/items').set(bearer(bob)).send({ productId: usd.id, quantity: 1 }).expect(409);
    await request(app).patch(`/products/${pid}`).set(bearer(admin)).send({ currency: 'EUR' }).expect(200);
    await request(app).post('/cart/items').set(bearer(bob)).send({ productId: usd.id, quantity: 1 }).expect(409);
  });
  it('roles: manager sees all orders, support sees payments but cannot refund, only admin cancels any order', async () => {
    const setRole = async (email: string, role: string) => {
      const id = (await pool.query('SELECT id FROM users WHERE email=$1', [email])).rows[0].id;
      return request(app).put(`/users/${id}/role`).set(bearer(admin)).send({ role });
    };
    await request(app).put('/users/1/role').set(bearer(alice)).send({ role: 'admin' }).expect(403);
    await setRole('bob@shop.test', 'bogus').then(r => expect(r.status).toBe(400));
    await setRole('bob@shop.test', 'manager').then(r => expect(r.status).toBe(200));
    const mgr = bob;
    const supEmail = 'sup@shop.test';
    const sup = await signup(supEmail);
    await setRole(supEmail, 'support');
    await pool.query("UPDATE users SET region='moscow' WHERE email IN ('bob@shop.test','sup@shop.test')");

    const o1 = await makeOrder(alice, 1);
    await request(app).post(`/orders/${o1.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    const o2 = await makeOrder(alice, 2);

    // покупатель видит только свои; менеджер — все
    const carol = await signup('carol@shop.test');
    expect((await request(app).get('/orders').set(bearer(carol))).body).toEqual([]);
    await request(app).get(`/orders/${o1.id}`).set(bearer(carol)).expect(404);
    expect((await request(app).get('/orders').set(bearer(mgr)).expect(200)).body).toHaveLength(2);
    await request(app).get(`/orders/${o1.id}`).set(bearer(mgr)).expect(200);

    // платежи: покупателю нельзя, поддержке и менеджеру можно
    await request(app).get('/payments').set(bearer(alice)).expect(403);
    const pays = await request(app).get('/payments').set(bearer(sup)).expect(200);
    expect(pays.body).toHaveLength(1);
    expect(pays.body[0]).toMatchObject({ orderId: o1.id, method: 'card', amountKopecks: 25050, currency: 'RUB' });
    await request(app).get('/payments').set(bearer(mgr)).expect(200);

    // поддержка не отменяет чужие заказы и не делает возврат (менеджер: см. тест регионов)
    await request(app).post(`/orders/${o1.id}/cancel`).set(bearer(sup)).send({ reason: 'changed my mind' }).expect(403);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(sup)).send({ reason: 'changed my mind' }).expect(403);
    expect((await request(app).get(`/orders/${o1.id}`).set(bearer(alice))).body.status).toBe('paid');
    // поддержка не делает возврат и по собственному оплаченному заказу
    await request(app).post('/cart/items').set(bearer(sup)).send({ productId: pid, quantity: 1 }).expect(201);
    const so = (await request(app).post('/orders').set(bearer(sup)).send({ deliveryAddress: ADDR }).expect(201)).body;
    await request(app).post(`/orders/${so.id}/pay`).set(bearer(sup)).send({ card: OK_CARD }).expect(200);
    await request(app).post(`/orders/${so.id}/cancel`).set(bearer(sup)).send({ reason: 'changed my mind' }).expect(403);

    // администратор отменяет любые, с возвратом
    const r = await request(app).post(`/orders/${o1.id}/cancel`).set(bearer(admin)).send({ reason: 'changed my mind' }).expect(200);
    expect(r.body.status).toBe('cancelled');
    expect(r.body.refundRef).toBeTruthy();
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(admin)).send({ reason: 'changed my mind' }).expect(200);
    // роль применяется сразу, без перелогина
    await setRole(supEmail, 'customer');
    await request(app).get('/payments').set(bearer(sup)).expect(403);
  });
  it('minimum payment: 100 RUB / 2 USD / 2 EUR; below is rejected, boundary is payable, order stays unpaid and cancellable', async () => {
    const mk = async (currency: string, priceKopecks: number) =>
      (await request(app).post('/products').set(bearer(admin)).send({ name: 'P' + currency + priceKopecks, priceKopecks, stock: 10, currency }).expect(201)).body.id as number;
    const order = async (productId: number) => {
      await request(app).post('/cart/items').set(bearer(alice)).send({ productId, quantity: 1 }).expect(201);
      return (await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR }).expect(201)).body;
    };
    const pay = (id: number, b: object) => request(app).post(`/orders/${id}/pay`).set(bearer(alice)).send(b);
    const PP = { method: 'paypal', paypal: { email: 'a@pp.test' } };
    for (const [cur, below, ok] of [['RUB', 9999, 10000], ['USD', 199, 200], ['EUR', 199, 200]] as const) {
      const lo = await order(await mk(cur, below));
      await pay(lo.id, { card: OK_CARD }).expect(422);
      await pay(lo.id, PP).expect(422);
      expect((await request(app).get(`/orders/${lo.id}`).set(bearer(alice))).body.status).toBe('new');
      await request(app).post(`/orders/${lo.id}/cancel`).set(bearer(alice)).send({ reason: 'changed my mind' }).expect(200);
      const hi = await order(await mk(cur, ok));
      await pay(hi.id, { card: OK_CARD }).expect(200);
    }
  });
  it('assembly: blocks cancelling paid and unpaid orders; reason is required and goes to refund and notification', async () => {
    const o = await makeOrder(alice, 2);
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({}).expect(400);
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: '  ' }).expect(400);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'paypal', paypal: { email: 'a@pp.test' } }).expect(200);
    const rf = vi.spyOn(paypalApi, 'refund');
    outbox.length = 0;
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'Found cheaper' }).expect(200);
    expect(rf).toHaveBeenCalledWith(expect.any(String), 50100, 'RUB', 'Found cheaper');
    rf.mockRestore();
    expect(r.body).toMatchObject({ status: 'cancelled', cancelReason: 'Found cheaper' });
    expect(outbox[0].body).toContain('Found cheaper');

    const o2 = await makeOrder(alice, 1);
    expect(o2.assemblyStarted).toBe(false);
    await request(app).post(`/orders/${o2.id}/start-assembly`).set(bearer(alice)).expect(403);
    await request(app).post(`/orders/${o.id}/start-assembly`).set(bearer(admin)).expect(409);
    await request(app).post('/orders/9999/start-assembly').set(bearer(admin)).expect(404);
    await request(app).post(`/orders/${o2.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    const s = await request(app).post(`/orders/${o2.id}/start-assembly`).set(bearer(admin)).expect(200);
    expect(s.body.assemblyStarted).toBe(true);
    await request(app).post(`/orders/${o2.id}/start-assembly`).set(bearer(admin)).expect(409);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(alice)).send({ reason: 'x' }).expect(409);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(admin)).send({ reason: 'x' }).expect(409);
    expect((await request(app).get(`/orders/${o2.id}`).set(bearer(alice))).body.status).toBe('paid');
    const o3 = await makeOrder(alice, 1);
    await request(app).post(`/orders/${o3.id}/start-assembly`).set(bearer(admin)).expect(200);
    await request(app).post(`/orders/${o3.id}/cancel`).set(bearer(alice)).send({ reason: 'x' }).expect(409);
    expect(await stockOf(pid)).toBe(8);
    await request(app).post(`/orders/${o2.id}/deliver`).set(bearer(admin)).expect(200);
  });
  it('discounts: >5000 RUB gives 10%, SALE20 gives 20%, not summed, applied to payment/minimum/refund', async () => {
    const mk = async (priceKopecks: number, currency = 'RUB') =>
      (await request(app).post('/products').set(bearer(admin)).send({ name: 'D' + priceKopecks, priceKopecks, stock: 100, currency }).expect(201)).body.id as number;
    const order = async (productId: number, qty: number, body: object = {}) => {
      await request(app).post('/cart/items').set(bearer(alice)).send({ productId, quantity: qty }).expect(201);
      return request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR, ...body });
    };
    // ровно 5000 руб. - скидки нет
    let r = await order(await mk(500000), 1);
    expect(r.body).toMatchObject({ subtotalKopecks: 500000, discountKopecks: 0, totalKopecks: 500000 });
    // больше 5000 руб. - 10%
    r = await order(await mk(500001), 1);
    expect(r.body).toMatchObject({ subtotalKopecks: 500001, discountKopecks: 50000, totalKopecks: 450001 });
    // промокод на малой сумме - 20%
    const small = await mk(100000);
    r = await order(small, 1, { promoCode: 'sale20' });
    expect(r.body).toMatchObject({ discountKopecks: 20000, totalKopecks: 80000, promoCode: 'SALE20' });
    // большой заказ + промокод: берётся большая (20%), не 30%
    r = await order(await mk(1000000), 1, { promoCode: 'SALE20' });
    expect(r.body).toMatchObject({ discountKopecks: 200000, totalKopecks: 800000 });
    // неизвестный промокод - ошибка, корзина и остатки не тронуты
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: small, quantity: 2 }).expect(201);
    await request(app).post('/orders').set(bearer(alice)).send({ promoCode: 'NOPE', deliveryAddress: ADDR }).expect(400);
    expect((await request(app).get('/cart').set(bearer(alice))).body.items).toHaveLength(1);
    expect(await stockOf(small)).toBe(99);
    // без промокода скидки нет, промокод в USD работает
    r = await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: ADDR });
    expect(r.body).toMatchObject({ discountKopecks: 0, totalKopecks: 200000 });
    const usd = await mk(250, 'USD');
    r = await order(usd, 1, { promoCode: 'SALE20' });
    expect(r.body).toMatchObject({ discountKopecks: 50, totalKopecks: 200, currency: 'USD' });
    // минимальная сумма считается после скидки: 2.49 USD -> 2.00 USD (ok), 2.40 USD -> 1.92 USD (ниже минимума)
    const usd2 = await mk(249, 'USD');
    r = await order(usd2, 1, { promoCode: 'SALE20' });
    expect(r.body.totalKopecks).toBe(200);
    const cheap = await order(await mk(240, 'USD'), 1, { promoCode: 'SALE20' });
    expect(cheap.body.totalKopecks).toBe(192);
    await request(app).post(`/orders/${cheap.body.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(422);
    // оплата и возврат идут на сумму после скидки
    const o = (await order(small, 1, { promoCode: 'SALE20' })).body;
    const cp = vi.spyOn(paypalApi, 'createPayment');
    const rf = vi.spyOn(paypalApi, 'refund');
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'paypal', paypal: { email: 'a@pp.test' } }).expect(200);
    expect(cp).toHaveBeenCalledWith(80000, 'a@pp.test', 'RUB');
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'x' }).expect(200);
    expect(rf).toHaveBeenCalledWith(expect.any(String), 80000, 'RUB', 'x');
    cp.mockRestore(); rf.mockRestore();
  });
  it('split payments: several payments by different methods, no overpayment, failed ones do not count, cancel refunds all', async () => {
    const o = await makeOrder(alice, 4); // 100200
    const pay = (b: object) => request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send(b);
    const PP = { method: 'paypal', paypal: { email: 'a@pp.test' } };
    const get = async () => (await request(app).get(`/orders/${o.id}`).set(bearer(alice))).body;
    expect(o.totalKopecks).toBe(100200);

    await pay({ ...PP, amountKopecks: 0 }).expect(400);
    await pay({ ...PP, amountKopecks: 1.5 }).expect(400);
    await pay({ ...PP, amountKopecks: 100201 }).expect(422); // переплата

    let r = await pay({ method: 'card', card: OK_CARD, amountKopecks: 30000 }).expect(200);
    expect(r.body).toMatchObject({ status: 'new', paidKopecks: 30000, remainingKopecks: 70200, paymentMethod: 'card' });
    // неуспешный платёж не учитывается
    await pay({ method: 'paypal', paypal: { email: 'declined@pp.test' }, amountKopecks: 20000 }).expect(402);
    r = { body: await get() } as any;
    expect(r.body).toMatchObject({ status: 'new', paidKopecks: 30000, remainingKopecks: 70200 });
    expect(r.body.payments.map((p: any) => p.status)).toEqual(['succeeded', 'failed']);

    r = await pay({ ...PP, amountKopecks: 40000 }).expect(200);
    expect(r.body).toMatchObject({ status: 'new', paidKopecks: 70000, remainingKopecks: 30200, paymentMethod: 'mixed' });
    await pay({ ...PP, amountKopecks: 30201 }).expect(422); // переплата остатка
    // по умолчанию платится остаток
    r = await pay({ method: 'card', card: OK_CARD }).expect(200);
    expect(r.body).toMatchObject({ status: 'paid', paidKopecks: 100200, remainingKopecks: 0 });
    expect(r.body.payments.filter((p: any) => p.status === 'succeeded').map((p: any) => p.amountKopecks)).toEqual([30000, 40000, 30200]);
    await pay({ method: 'card', card: OK_CARD, amountKopecks: 100 }).expect(409);

    const list = (await request(app).get('/payments').set(bearer(admin)).expect(200)).body;
    expect(list.filter((p: any) => p.orderId === o.id && p.status === 'succeeded')).toHaveLength(3);

    // отмена возвращает все успешные платежи каждым своим провайдером
    const ppRefund = vi.spyOn(paypalApi, 'refund');
    outbox.length = 0;
    const c = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'oops' }).expect(200);
    expect(c.body.status).toBe('cancelled');
    expect(c.body.payments.filter((p: any) => p.status === 'refunded')).toHaveLength(3);
    expect(c.body.payments.filter((p: any) => p.status === 'failed')).toHaveLength(1);
    expect(ppRefund).toHaveBeenCalledTimes(1);
    expect(ppRefund).toHaveBeenCalledWith(expect.any(String), 40000, 'RUB', 'oops');
    expect(c.body.refundRef.split(',')).toHaveLength(3);
    ppRefund.mockRestore();
    expect(await stockOf(pid)).toBe(10);
    expect(outbox[0].body).toContain('1002.00');
  });
  it('cancelling a partially paid order refunds the paid part; failed refund is retried only for remaining payments', async () => {
    const o = await makeOrder(alice, 4);
    const pay = (b: object) => request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send(b);
    await pay({ method: 'card', card: OK_CARD, amountKopecks: 20000 }).expect(200);
    await pay({ method: 'paypal', paypal: { email: 'a@pp.test' }, amountKopecks: 30000 }).expect(200);
    const ppRefund = vi.spyOn(paypalApi, 'refund').mockResolvedValueOnce({ id: 'x', status: 'FAILED', amount: { value: '0', currency_code: 'RUB' } });
    await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'r' }).expect(502);
    let cur = (await request(app).get(`/orders/${o.id}`).set(bearer(alice))).body;
    expect(cur.status).toBe('new');
    expect(cur.payments.map((p: any) => p.status)).toEqual(['refunded', 'succeeded']); // карта уже возвращена
    expect(await stockOf(pid)).toBe(6);
    const c = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'r' }).expect(200);
    expect(c.body.payments.map((p: any) => p.status)).toEqual(['refunded', 'refunded']);
    expect(ppRefund).toHaveBeenCalledTimes(2);
    ppRefund.mockRestore();
    expect(await stockOf(pid)).toBe(10);
    await request(app).post(`/orders/${o.id}/pay`).set(bearer(alice)).send({ method: 'card', card: OK_CARD }).expect(409);
  });
  it('regions: staff see and cancel only orders of their region; support sees only own-region payments', async () => {
    const reg = (email: string, region: string | null) => pool.query('UPDATE users SET region=$2 WHERE email=$1', [email, region]);
    const setRole = (email: string, role: string) => pool.query('UPDATE users SET role=$2 WHERE email=$1', [email, role]);
    const mgrMsk = bob; await setRole('bob@shop.test', 'manager'); await reg('bob@shop.test', 'moscow');
    const mgrSpb = await signup('spb-manager@shop.test'); await setRole('spb-manager@shop.test', 'manager'); await reg('spb-manager@shop.test', 'saint petersburg');
    const adminSpb = await signup('spb-admin@shop.test'); await setRole('spb-admin@shop.test', 'admin'); await reg('spb-admin@shop.test', 'saint petersburg');
    const supSpb = await signup('spb-support@shop.test'); await setRole('spb-support@shop.test', 'support'); await reg('spb-support@shop.test', 'saint petersburg');
    const mgrNone = await signup('nowhere@shop.test'); await setRole('nowhere@shop.test', 'manager');

    // адрес обязателен
    await request(app).post('/cart/items').set(bearer(alice)).send({ productId: pid, quantity: 1 }).expect(201);
    await request(app).post('/orders').set(bearer(alice)).send({}).expect(400);
    await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: { region: ' ', address: 'x' } }).expect(400);
    await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: { region: 'Moscow' } }).expect(400);
    // регион заказа берётся из адреса (нормализуется)
    const o1 = (await request(app).post('/orders').set(bearer(alice)).send({ deliveryAddress: { region: '  MOSCOW ', address: 'Tverskaya 1' } }).expect(201)).body;
    expect(o1).toMatchObject({ deliveryRegion: 'moscow', deliveryAddress: 'Tverskaya 1' });
    const o2 = await makeOrderTo(alice, 'Saint Petersburg');
    await request(app).post(`/orders/${o1.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);
    await request(app).post(`/orders/${o2.id}/pay`).set(bearer(alice)).send({ card: OK_CARD }).expect(200);

    const ids = async (tok: string) => (await request(app).get('/orders').set(bearer(tok)).expect(200)).body.map((x: any) => x.id);
    expect(await ids(alice)).toEqual([o1.id, o2.id]);
    expect(await ids(admin)).toEqual([o1.id]);
    expect(await ids(mgrMsk)).toEqual([o1.id]);
    expect(await ids(mgrSpb)).toEqual([o2.id]);
    expect(await ids(adminSpb)).toEqual([o2.id]);
    expect(await ids(supSpb)).toEqual([o2.id]);
    expect(await ids(mgrNone)).toEqual([]);
    await request(app).get(`/orders/${o2.id}`).set(bearer(admin)).expect(404);
    await request(app).get(`/orders/${o1.id}`).set(bearer(mgrSpb)).expect(404);
    await request(app).get(`/orders/${o2.id}`).set(bearer(mgrSpb)).expect(200);
    await request(app).get(`/orders/${o1.id}`).set(bearer(mgrNone)).expect(404);
    // покупатель видит только свои
    expect(await ids(await signup('dave@shop.test'))).toEqual([]);

    // платежи по регионам
    expect((await request(app).get('/payments').set(bearer(supSpb)).expect(200)).body.map((p: any) => p.orderId)).toEqual([o2.id]);
    expect((await request(app).get('/payments').set(bearer(admin)).expect(200)).body.map((p: any) => p.orderId)).toEqual([o1.id]);
    expect((await request(app).get('/payments').set(bearer(mgrNone)).expect(200)).body).toEqual([]);

    // отмена: только в своём регионе
    const why = { reason: 'r' };
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(admin)).send(why).expect(404);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(mgrMsk)).send(why).expect(404);
    await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(supSpb)).send(why).expect(403);
    await request(app).post(`/orders/${o1.id}/cancel`).set(bearer(mgrSpb)).send(why).expect(404);
    await request(app).post(`/orders/${o1.id}/cancel`).set(bearer(mgrNone)).send(why).expect(404);
    await request(app).post(`/orders/${o2.id}/start-assembly`).set(bearer(admin)).expect(404);
    await request(app).post(`/orders/${o2.id}/deliver`).set(bearer(admin)).expect(404);
    await request(app).post(`/orders/${o2.id}/pay`).set(bearer(adminSpb)).send({ card: OK_CARD }).expect(403);
    const c1 = await request(app).post(`/orders/${o1.id}/cancel`).set(bearer(admin)).send(why).expect(200);
    expect(c1.body.status).toBe('cancelled');
    const c2 = await request(app).post(`/orders/${o2.id}/cancel`).set(bearer(mgrSpb)).send(why).expect(200);
    expect(c2.body.status).toBe('cancelled');
    // менеджер видит чужой заказ своего региона, но платить за покупателя не может
    const o3 = await makeOrderTo(alice, 'moscow');
    await request(app).post(`/orders/${o3.id}/pay`).set(bearer(mgrMsk)).send({ card: OK_CARD }).expect(403);
    // смена региона сотрудника действует сразу; регион меняет только администратор
    const uid = (await pool.query("SELECT id FROM users WHERE email='bob@shop.test'")).rows[0].id;
    await request(app).put(`/users/${uid}/region`).set(bearer(mgrMsk)).send({ region: 'x' }).expect(403);
    await request(app).put(`/users/${uid}/region`).set(bearer(admin)).send({ region: '' }).expect(400);
    const rr = await request(app).put(`/users/${uid}/region`).set(bearer(admin)).send({ region: 'Saint Petersburg' }).expect(200);
    expect(rr.body.region).toBe('saint petersburg');
    await request(app).get(`/orders/${o3.id}`).set(bearer(mgrMsk)).expect(404);
  });
  describe('partial refunds by items', () => {
    const mkProduct = async (name: string, priceKopecks: number) =>
      (await request(app).post('/products').set(bearer(admin)).send({ name, priceKopecks, stock: 10 }).expect(201)).body.id as number;
    const buy = async (token: string, lines: [number, number][], body: object = {}) => {
      for (const [productId, quantity] of lines)
        await request(app).post('/cart/items').set(bearer(token)).send({ productId, quantity }).expect(201);
      return (await request(app).post('/orders').set(bearer(token)).send({ deliveryAddress: ADDR, ...body }).expect(201)).body;
    };
    const payNow = (token: string, orderId: number, b: object) => request(app).post(`/orders/${orderId}/pay`).set(bearer(token)).send(b);
    const refund = (token: string, orderId: number, items: object[], reason = 'defect') =>
      request(app).post(`/orders/${orderId}/refunds`).set(bearer(token)).send({ items, reason });
    const PP = { method: 'paypal', paypal: { email: 'a@pp.test' } };

    it('refunds by items with discount, spreads over several payments, restocks, sums up to the paid amount', async () => {
      const a = await mkProduct('A', 30000), b = await mkProduct('B', 20050);
      // 80050 - 20% (SALE20) = 64040; оплата двумя платежами: карта 40000 + PayPal 24040
      const o = await buy(alice, [[a, 2], [b, 1]], { promoCode: 'SALE20' });
      expect(o).toMatchObject({ subtotalKopecks: 80050, discountKopecks: 16010, totalKopecks: 64040 });
      await payNow(alice, o.id, { method: 'card', card: OK_CARD, amountKopecks: 40000 }).expect(200);
      await payNow(alice, o.id, { ...PP, amountKopecks: 24040 }).expect(200);
      expect(await stockOf(a)).toBe(8);
      expect(await stockOf(b)).toBe(9);

      const ppRefund = vi.spyOn(paypalApi, 'refund');
      outbox.length = 0;
      // 1) A x1: 30000 * 64040/80050 = 24000, целиком с карты
      let r = await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(201);
      expect(r.body.refund).toMatchObject({ amountKopecks: 24000, status: 'completed', reason: 'defect' });
      expect(r.body.order).toMatchObject({ status: 'paid', refundedKopecks: 24000, paidKopecks: 64040 });
      expect(r.body.order.items.find((i: any) => i.productId === a).returnedQuantity).toBe(1);
      expect(await stockOf(a)).toBe(9);
      expect(ppRefund).not.toHaveBeenCalled();
      expect(outbox).toHaveLength(1);
      expect(outbox[0].to).toBe('alice@shop.test');
      expect(outbox[0].body).toContain('240.00');

      // 2) B x1: 20050 -> 40040 накопленно, к возврату 16040: остаток карты 16000 + 40 с PayPal
      r = await refund(admin, o.id, [{ productId: b, quantity: 1 }]).expect(201);
      expect(r.body.refund.amountKopecks).toBe(16040);
      expect(r.body.refund.allocations.map((x: any) => x.amountKopecks)).toEqual([16000, 40]);
      expect(ppRefund).toHaveBeenCalledTimes(1);
      expect(ppRefund).toHaveBeenCalledWith(expect.any(String), 40, 'RUB', 'defect');
      expect(await stockOf(b)).toBe(10);
      const mid = r.body.order.payments;
      expect(mid[0]).toMatchObject({ status: 'refunded', refundedKopecks: 40000 });
      expect(mid[1]).toMatchObject({ status: 'succeeded', refundedKopecks: 40 });

      // 3) последняя единица A: всего возвращено ровно 64040
      r = await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(201);
      expect(r.body.refund.amountKopecks).toBe(24000);
      expect(r.body.order.refundedKopecks).toBe(64040);
      expect(r.body.order.refunds).toHaveLength(3);
      expect(await stockOf(a)).toBe(10);
      expect(r.body.order.status).toBe('paid'); // заказ не отменён

      // больше вернуть нечего
      await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(422);
      ppRefund.mockRestore();
    });

    it('validates items and permissions; only paid/delivered orders; region-scoped; delivered orders can be refunded', async () => {
      const a = await mkProduct('A', 30000);
      const o = await buy(alice, [[a, 3]]);
      // неоплаченный заказ
      await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(409);
      await payNow(alice, o.id, { method: 'card', card: OK_CARD }).expect(200);
      // права: покупатель и поддержка не могут, менеджер своего региона может
      await refund(alice, o.id, [{ productId: a, quantity: 1 }]).expect(403);
      const sup = await signup('sup2@shop.test');
      const mgr = await signup('mgr2@shop.test');
      const mgrOther = await signup('mgr3@shop.test');
      await pool.query("UPDATE users SET role='support', region='moscow' WHERE email='sup2@shop.test'");
      await pool.query("UPDATE users SET role='manager', region='moscow' WHERE email='mgr2@shop.test'");
      await pool.query("UPDATE users SET role='manager', region='kazan' WHERE email='mgr3@shop.test'");
      await refund(sup, o.id, [{ productId: a, quantity: 1 }]).expect(403);
      await refund(mgrOther, o.id, [{ productId: a, quantity: 1 }]).expect(404);
      // валидация
      await refund(mgr, o.id, []).expect(400);
      await refund(mgr, o.id, [{ productId: a, quantity: 0 }]).expect(400);
      await refund(mgr, o.id, [{ productId: a, quantity: 1 }, { productId: a, quantity: 1 }]).expect(400);
      await refund(mgr, o.id, [{ productId: a, quantity: 1 }], '  ').expect(400);
      await refund(mgr, o.id, [{ productId: 9999, quantity: 1 }]).expect(422);
      await refund(mgr, o.id, [{ productId: a, quantity: 4 }]).expect(422);
      expect(await stockOf(a)).toBe(7);
      // менеджер возвращает после начала сборки и после доставки
      await request(app).post(`/orders/${o.id}/start-assembly`).set(bearer(mgr)).expect(200);
      const r1 = await refund(mgr, o.id, [{ productId: a, quantity: 1 }]).expect(201);
      expect(r1.body.refund.amountKopecks).toBe(30000);
      await request(app).post(`/orders/${o.id}/deliver`).set(bearer(admin)).expect(200);
      const r2 = await refund(admin, o.id, [{ productId: a, quantity: 2 }]).expect(201);
      expect(r2.body.refund.amountKopecks).toBe(60000);
      expect(r2.body.order.status).toBe('delivered');
      expect(await stockOf(a)).toBe(10);
      await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(422);
    });

    it('failed provider refund keeps items and stock; retry refunds only what is still owed', async () => {
      const a = await mkProduct('A', 30000);
      const o = await buy(alice, [[a, 2]]);
      await payNow(alice, o.id, PP).expect(200);
      const ppRefund = vi.spyOn(paypalApi, 'refund').mockResolvedValueOnce({ id: 'x', status: 'FAILED', amount: { value: '0', currency_code: 'RUB' } });
      await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(502);
      let cur = (await request(app).get(`/orders/${o.id}`).set(bearer(admin))).body;
      expect(cur.refundedKopecks).toBe(0);
      expect(cur.items[0].returnedQuantity).toBe(0);
      expect(cur.refunds.map((x: any) => x.status)).toEqual(['failed']);
      expect(await stockOf(a)).toBe(8);
      const r = await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(201);
      expect(r.body.refund.amountKopecks).toBe(30000);
      expect(await stockOf(a)).toBe(9);
      ppRefund.mockRestore();
    });

    it('cancelling after a partial refund returns only the rest of the money and the unreturned stock', async () => {
      const a = await mkProduct('A', 30000);
      const o = await buy(alice, [[a, 2]]);
      await payNow(alice, o.id, { method: 'card', card: OK_CARD }).expect(200);
      await refund(admin, o.id, [{ productId: a, quantity: 1 }]).expect(201);
      expect(await stockOf(a)).toBe(9);
      outbox.length = 0;
      const c = await request(app).post(`/orders/${o.id}/cancel`).set(bearer(alice)).send({ reason: 'changed mind' }).expect(200);
      expect(c.body.status).toBe('cancelled');
      expect(c.body.refundedKopecks).toBe(60000);
      expect(c.body.payments[0]).toMatchObject({ status: 'refunded', refundedKopecks: 60000 });
      expect(await stockOf(a)).toBe(10);
      expect(outbox[0].body).toContain('300.00');
    });
  });
  it('customer sees only own orders, admin sees all', async () => {
    const a = await makeOrder(alice, 1);
    const b = await makeOrder(bob, 1);
    const ra = await request(app).get('/orders').set(bearer(alice)).expect(200);
    expect(ra.body.map((x: any) => x.id)).toEqual([a.id]);
    const rall = await request(app).get('/orders').set(bearer(admin)).expect(200);
    expect(rall.body.map((x: any) => x.id)).toEqual([a.id, b.id]);
    await request(app).get(`/orders/${b.id}`).set(bearer(alice)).expect(404);
    await request(app).get(`/orders/${b.id}`).set(bearer(admin)).expect(200);
  });
});
