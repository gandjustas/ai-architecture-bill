import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/infrastructure/http/app.js';
import { buildHarness, type Harness } from './helpers/harness.js';

/** End-to-end HTTP smoke test: real Express app, in-memory infrastructure. */
describe('HTTP API', () => {
  let server: Server;
  let base: string;
  let harness: Harness;

  async function register(email: string, password = 'password123') {
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return res;
  }

  async function login(email: string, password = 'password123') {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return { res, body: await res.json() };
  }

  function auth(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  }

  async function registerAndLogin(email: string) {
    const res = await register(email);
    expect(res.status).toBe(201);
    const { res: loginRes, body } = await login(email);
    expect(loginRes.status).toBe(200);
    return body.token as string;
  }

  async function ensureAdmin(region = 'Moscow') {
    let admin = await harness.users.findByEmail('admin@example.com');
    if (!admin) {
      await harness.users.create({
        email: 'admin@example.com',
        passwordHash: await harness.hasher.hash('password123'),
        role: 'admin',
        region,
      });
    }
    return harness.loginUser.execute({ email: 'admin@example.com', password: 'password123' });
  }

  async function ensureStaff(email: string, role: 'manager' | 'support', region = 'Moscow') {
    let user = await harness.users.findByEmail(email);
    if (!user) {
      await harness.users.create({
        email,
        passwordHash: await harness.hasher.hash('password123'),
        role,
        region,
      });
    }
    return harness.loginUser.execute({ email, password: 'password123' });
  }

  beforeAll(async () => {
    harness = buildHarness();
    const app = buildApp({ ...harness });
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('health check is public', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
  });

  it('requires a token for protected routes', async () => {
    const res = await fetch(`${base}/api/products`);
    expect(res.status).toBe(401);
  });

  it('serves the full buyer flow over HTTP', async () => {
    // admin token (created out-of-band, never via public API)
    const admin = await ensureAdmin();
    const adminToken = admin.token;

    // buyer flow
    const buyerToken = await registerAndLogin('buyer@example.com');

    // buyer cannot create products
    const denied = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ name: 'X', priceKopecks: 100, stock: 1 }),
    });
    expect(denied.status).toBe(403);

    // admin creates a product
    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(adminToken),
      body: JSON.stringify({ name: 'Mouse', priceKopecks: 199900, stock: 5 }),
    });
    expect(created.status).toBe(201);
    const { product } = await created.json();
    expect(product.priceKopecks).toBe(199900);

    // buyer lists products
    const list = await fetch(`${base}/api/products`, { headers: auth(buyerToken) });
    expect(list.status).toBe(200);
    const { products } = await list.json();
    expect(products).toHaveLength(1);

    // buyer adds to cart
    const cartRes = await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 2 }),
    });
    expect(cartRes.status).toBe(201);

    // buyer places the order
    const orderRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }),
    });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();
    expect(order.status).toBe('pending_payment');
    expect(order.totalKopecks).toBe(2 * 199900);

    // buyer pays (by choosing the card method explicitly)
    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);
    const { payment } = await payRes.json();
    expect(payment.status).toBe('succeeded');
    expect(payment.method).toBe('card');

    // paid order can be cancelled with a refund through the same provider
    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(cancelRes.status).toBe(200);
    const { order: cancelled, refunds } = await cancelRes.json();
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0].method).toBe('card');

    // buyer sees own order
    const mine = await fetch(`${base}/api/orders`, { headers: auth(buyerToken) });
    const { orders: mineOrders } = await mine.json();
    expect(mineOrders).toHaveLength(1);

    // admin sees all orders too
    const all = await fetch(`${base}/api/orders`, { headers: auth(adminToken) });
    const { orders: allOrders } = await all.json();
    expect(allOrders.length).toBeGreaterThanOrEqual(1);
  });

  it('refunds part of a paid order (manager) without cancelling it', async () => {
    const admin = await ensureAdmin();
    const manager = await ensureStaff('refund-manager@example.com', 'manager');
    const buyerToken = await registerAndLogin('refund-buyer@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'PartialRefundable', priceKopecks: 10000, stock: 5 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 2 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }),
    });
    const { order } = await orderRes.json();

    await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });

    // buyer cannot refund
    const buyerRefund = await fetch(`${base}/api/orders/${order.id}/refund`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }], reason: 'buyer refund' }),
    });
    expect(buyerRefund.status).toBe(403);

    // manager refunds one unit — 201, order stays paid, stock goes back
    const refundRes = await fetch(`${base}/api/orders/${order.id}/refund`, {
      method: 'POST',
      headers: auth(manager.token),
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }], reason: 'partial refund' }),
    });
    expect(refundRes.status).toBe(201);
    const refundBody = await refundRes.json();
    expect(refundBody.amountKopecks).toBe(10000);
    expect(refundBody.items).toEqual([{ productId: product.id, quantity: 1 }]);
    expect(refundBody.refunds).toHaveLength(1);
    expect(refundBody.refunds[0].amountKopecks).toBe(10000);
    expect(refundBody.refunds[0].method).toBe('card');
    expect(refundBody.refunds[0].items).toEqual([{ productId: product.id, quantity: 1 }]);
    expect(refundBody.order.status).toBe('paid');

    // stock: 5 → 3 after placement → 4 after the refund
    const productRes = await fetch(`${base}/api/products`, { headers: auth(admin.token) });
    const { products } = await productRes.json();
    const updatedProduct = products.find((p: { id: string }) => p.id === product.id);
    expect(updatedProduct.stock).toBe(4);

    // no refund beyond the remaining items
    const tooMuch = await fetch(`${base}/api/orders/${order.id}/refund`, {
      method: 'POST',
      headers: auth(manager.token),
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 5 }], reason: 'way too much' }),
    });
    expect(tooMuch.status).toBe(400);

    // missing items → 400
    const missing = await fetch(`${base}/api/orders/${order.id}/refund`, {
      method: 'POST',
      headers: auth(manager.token),
      body: JSON.stringify({ reason: 'no items' }),
    });
    expect(missing.status).toBe(400);
  });

  it('lets a manager refund only in their own region over HTTP', async () => {
    const admin = await ensureAdmin();
    const spbManager = await ensureStaff('spb-manager@example.com', 'manager', 'SPb');
    const buyerToken = await registerAndLogin('region-buyer@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'RegionPartialRefundable', priceKopecks: 9000, stock: 4 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }),
    });
    const { order } = await orderRes.json();

    await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });

    // SPb manager cannot refund a Moscow order
    const outOfRegion = await fetch(`${base}/api/orders/${order.id}/refund`, {
      method: 'POST',
      headers: auth(spbManager.token),
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }], reason: 'out of region' }),
    });
    expect(outOfRegion.status).toBe(403);
  });

  it('pays an order through PayPal and rejects a missing/invalid method', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('paypal@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'PayPalable', priceKopecks: 5000, stock: 3 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 2 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    // missing method → 400
    const bad = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({}),
    });
    expect(bad.status).toBe(400);

    // unknown method → 400
    const unknown = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'bitcoin' }),
    });
    expect(unknown.status).toBe(400);

    // paypal success
    const ok = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'paypal' }),
    });
    expect(ok.status).toBe(201);
    const { payment } = await ok.json();
    expect(payment.method).toBe('paypal');
    expect(payment.status).toBe('succeeded');

    // already paid → 409
    const again = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'paypal' }),
    });
    expect(again.status).toBe(409);

    // payment is listed for the order
    const list = await fetch(`${base}/api/orders/${order.id}/payments`, { headers: auth(buyerToken) });
    const { payments } = await list.json();
    expect(payments).toHaveLength(1);
    expect(payments[0].method).toBe('paypal');
  });

  it('delivers a paid order (admin only) and rejects cancellation of a delivered order', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('deliver@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Deliverable', priceKopecks: 7000, stock: 4 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 2 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    // delivery requires a paid order
    const notPaid = await fetch(`${base}/api/orders/${order.id}/deliver`, {
      method: 'POST',
      headers: auth(admin.token),
    });
    expect(notPaid.status).toBe(409);

    // buyer cannot deliver
    const buyerDeliver = await fetch(`${base}/api/orders/${order.id}/deliver`, {
      method: 'POST',
      headers: auth(buyerToken),
    });
    expect(buyerDeliver.status).toBe(403);

    await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });

    // admin delivers
    const delivered = await fetch(`${base}/api/orders/${order.id}/deliver`, {
      method: 'POST',
      headers: auth(admin.token),
    });
    expect(delivered.status).toBe(200);
    const { order: deliveredOrder } = await delivered.json();
    expect(deliveredOrder.status).toBe('delivered');
    expect(deliveredOrder.deliveredAt).toBeTruthy();

    // buyer cannot cancel a delivered order
    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(cancelRes.status).toBe(409);
  });

  it('cancels a paid order, refunds through the same provider, and notifies the buyer', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('refund@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Refundable', priceKopecks: 12000, stock: 3 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);

    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(cancelRes.status).toBe(200);
    const { order: cancelled, refunds } = await cancelRes.json();
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0].method).toBe('card');
    expect(refunds[0].amountKopecks).toBe(12000);

    // stock is back
    const after = await fetch(`${base}/api/products`, { headers: auth(buyerToken) });
    const { products } = await after.json();
    expect(products.find((p: { name: string }) => p.name === 'Refundable').stock).toBe(3);

    // buyer was notified
    const notification = harness.notifications.sent[harness.notifications.sent.length - 1];
    expect(notification).toMatchObject({
      orderId: order.id,
      refunded: true,
      refunds: [{ method: 'card', amountKopecks: 12000, providerRef: expect.any(String) }],
    });
  });

  it('serves a multi-currency product flow over HTTP', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('multi@example.com');

    // admin creates a USD product
    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Usd widget', priceKopecks: 4200, stock: 3, currency: 'USD' }),
    });
    expect(created.status).toBe(201);
    const { product } = await created.json();
    expect(product.currency).toBe('USD');

    // unknown currency → 400
    const bad = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Bad', priceKopecks: 100, stock: 1, currency: 'GBP' }),
    });
    expect(bad.status).toBe(400);

    // buyer places and pays the order — payment follows the order currency
    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();
    expect(order.currency).toBe('USD');

    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);
    const { payment } = await payRes.json();
    expect(payment.currency).toBe('USD');

    // cancel → refund in USD
    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(cancelRes.status).toBe(200);
    const { refunds } = await cancelRes.json();
    expect(refunds[0].currency).toBe('USD');
  });

  it('enforces manager and support roles over HTTP', async () => {
    const admin = await ensureAdmin();
    const manager = await ensureStaff('manager@example.com', 'manager');
    const support = await ensureStaff('support@example.com', 'support');
    const buyerToken = await registerAndLogin('rolebuyer@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Role widget', priceKopecks: 12000, stock: 5 }),
    });
    expect(created.status).toBe(201);
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();

    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);

    // manager sees the order in the list + detail (same region) but cannot read payments
    const list = await fetch(`${base}/api/orders`, { headers: auth(manager.token) });
    expect(list.status).toBe(200);
    const { orders: managerOrders } = await list.json();
    expect(managerOrders.some((o: { id: string }) => o.id === order.id)).toBe(true);
    const detail = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(manager.token) });
    expect(detail.status).toBe(200);
    const managerPayments = await fetch(`${base}/api/orders/${order.id}/payments`, {
      headers: auth(manager.token),
    });
    expect(managerPayments.status).toBe(403);

    // support sees payments for orders in their region, but cannot see the order or cancel it
    const supportPayments = await fetch(`${base}/api/orders/${order.id}/payments`, {
      headers: auth(support.token),
    });
    expect(supportPayments.status).toBe(200);
    const { payments: supportList } = await supportPayments.json();
    expect(supportList.length).toBeGreaterThanOrEqual(1);
    const supportGet = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(support.token) });
    expect(supportGet.status).toBe(403);
    const supportCancel = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(support.token),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(supportCancel.status).toBe(403);

    // manager cancels the in-region order — refund goes out through the original provider
    const managerCancel = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(manager.token),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(managerCancel.status).toBe(200);
    const { order: cancelled, refunds } = await managerCancel.json();
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);

    // the buyer still sees their own order (now cancelled)
    const after = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(buyerToken) });
    expect(after.status).toBe(200);
    const { order: myOrder } = await after.json();
    expect(myOrder.status).toBe('cancelled');
  });

  it('restricts staff visibility and cancellation to their region over HTTP', async () => {
    const admin = await ensureAdmin(); // Moscow
    // different region for a fresh manager + a SPb-delivering buyer
    const manager = await ensureStaff('regional-manager@example.com', 'manager', 'Moscow');
    const support = await ensureStaff('regional-support@example.com', 'support', 'Moscow');
    const buyerToken = await registerAndLogin('regional-buyer@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Regional widget', priceKopecks: 12000, stock: 4 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { region: 'SPb', city: 'SPb', street: 'Nevsky 5' } }),
    });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();
    expect(order.deliveryRegion).toBe('SPb');

    // admin & manager do not see the order
    const adminList = await fetch(`${base}/api/orders`, { headers: auth(admin.token) });
    const { orders: adminOrders } = await adminList.json();
    expect(adminOrders.some((o: { id: string }) => o.id === order.id)).toBe(false);
    const managerDetail = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(manager.token) });
    expect(managerDetail.status).toBe(403);
    const managerCancel = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(manager.token),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(managerCancel.status).toBe(403);

    // buyer pays, then Moscow support cannot see the order's payments
    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);
    const supportPay = await fetch(`${base}/api/orders/${order.id}/payments`, { headers: auth(support.token) });
    expect(supportPay.status).toBe(403);

    // the buyer still sees their own order
    const mine = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(buyerToken) });
    expect(mine.status).toBe(200);
  });

  it('requires a delivery address at checkout over HTTP', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('no-address@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Addressable', priceKopecks: 12000, stock: 3 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });

    // no address → 400
    const missing = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken) });
    expect(missing.status).toBe(400);

    // missing region inside the address → 400
    const noRegion = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { city: 'Moscow' } }),
    });
    expect(noRegion.status).toBe(400);

    // a valid address → 201
    const ok = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ deliveryAddress: { region: 'Moscow', street: 'Lenina 5' } }),
    });
    expect(ok.status).toBe(201);
    const { order } = await ok.json();
    expect(order.deliveryRegion).toBe('Moscow');
  });

  it('rejects paying an order below the minimum amount over HTTP', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('small@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Small', priceKopecks: 5000, stock: 5 }),
    });
    expect(created.status).toBe(201);
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();

    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(400);
    const { error } = await payRes.json();
    expect(error.code).toBe('validation_error');
    expect(error.message).toMatch(/minimum payable/);

    // still pending — no payment recorded
    const paymentsRes = await fetch(`${base}/api/orders/${order.id}/payments`, { headers: auth(buyerToken) });
    const { payments } = await paymentsRes.json();
    expect(payments).toHaveLength(0);
  });

  it('pays an order in parts, rejects overpayment and refunds all payments on cancellation', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('partial@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Partially payable', priceKopecks: 30000, stock: 2 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    expect(orderRes.status).toBe(201);
    const { order } = await orderRes.json();
    expect(order.totalKopecks).toBe(30000);

    // overpayment → 400
    const overRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card', amountKopecks: 30001 }),
    });
    expect(overRes.status).toBe(400);

    // first installment — 12 000 via card
    const firstRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card', amountKopecks: 12000 }),
    });
    expect(firstRes.status).toBe(201);
    const { payment: first } = await firstRes.json();
    expect(first.amountKopecks).toBe(12000);

    // the order is still pending — a partial payment does not mark it paid
    const midRes = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(buyerToken) });
    const { order: mid } = await midRes.json();
    expect(mid.status).toBe('pending_payment');

    // second installment — the remaining 18 000 via PayPal
    const secondRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'paypal' }),
    });
    expect(secondRes.status).toBe(201);
    const { payment: second } = await secondRes.json();
    expect(second.amountKopecks).toBe(18000);

    const paidRes = await fetch(`${base}/api/orders/${order.id}`, { headers: auth(buyerToken) });
    const { order: paid } = await paidRes.json();
    expect(paid.status).toBe('paid');

    // payments list has both
    const paymentsRes = await fetch(`${base}/api/orders/${order.id}/payments`, { headers: auth(buyerToken) });
    const { payments } = await paymentsRes.json();
    expect(payments).toHaveLength(2);

    // cancellation refunds both payments
    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(cancelRes.status).toBe(200);
    const { order: cancelled, refunds } = await cancelRes.json();
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(2);
    expect(refunds.map((r: { amountKopecks: number }) => r.amountKopecks).sort()).toEqual([12000, 18000]);
    expect(refunds.map((r: { method: string }) => r.method).sort()).toEqual(['card', 'paypal']);
  });

  it('marks order assembly started (admin only) and blocks cancellation afterwards', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('assembly@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Assemblyable', priceKopecks: 12000, stock: 4 }),
    });
    expect(created.status).toBe(201);
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    // buyer cannot start assembly
    const buyerStart = await fetch(`${base}/api/orders/${order.id}/assembly/start`, {
      method: 'POST',
      headers: auth(buyerToken),
    });
    expect(buyerStart.status).toBe(403);

    // missing reason → 400 (validation before anything else)
    const noReason = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({}),
    });
    expect(noReason.status).toBe(400);

    // admin starts assembly
    const startRes = await fetch(`${base}/api/orders/${order.id}/assembly/start`, {
      method: 'POST',
      headers: auth(admin.token),
    });
    expect(startRes.status).toBe(200);
    const { order: started } = await startRes.json();
    expect(started.assemblyStartedAt).toBeTruthy();
    expect(started.status).toBe('pending_payment');

    // double-start → 409
    const again = await fetch(`${base}/api/orders/${order.id}/assembly/start`, {
      method: 'POST',
      headers: auth(admin.token),
    });
    expect(again.status).toBe(409);

    // cancel after assembly → 409 (even with a reason), stock untouched
    const cancel = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'too late' }),
    });
    expect(cancel.status).toBe(409);
    const after = await fetch(`${base}/api/products`, { headers: auth(buyerToken) });
    const { products } = await after.json();
    expect(products.find((p: { name: string }) => p.name === 'Assemblyable').stock).toBe(3);
  });

  it('sends the cancellation reason to the refund, the notification and rejects missing reasons', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('reason@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Reasonable', priceKopecks: 12000, stock: 3 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });

    const cancelRes = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ reason: 'buyer changed their mind' }),
    });
    expect(cancelRes.status).toBe(200);
    const { order: cancelled, refunds } = await cancelRes.json();
    expect(cancelled.status).toBe('cancelled');
    expect(refunds[0].reason).toBe('buyer changed their mind');

    const notification = harness.notifications.sent[harness.notifications.sent.length - 1];
    expect(notification).toMatchObject({
      orderId: order.id,
      reason: 'buyer changed their mind',
      refunded: true,
    });
  });

  it('returns 409 when registering with an existing email', async () => {
    const first = await register('dup@example.com');
    expect(first.status).toBe(201);
    const second = await register('dup@example.com');
    expect(second.status).toBe(409);
  });

  it('places a discounted order with the SALE20 promo code and rejects unknown codes', async () => {
    const admin = await ensureAdmin();
    const buyerToken = await registerAndLogin('discount@example.com');

    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Discountable', priceKopecks: 600000, stock: 3 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });

    // unknown promo code → 400, no order placed
    const badRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ promoCode: 'BOGO', deliveryAddress: { region: 'Moscow' } }),
    });
    expect(badRes.status).toBe(400);

    // SALE20 (case-insensitive) → 20% off — bigger than the 10% tier
    const res = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ promoCode: 'sale20', deliveryAddress: { region: 'Moscow' } }),
    });
    expect(res.status).toBe(201);
    const { order } = await res.json();
    expect(order.promoCode).toBe('SALE20');
    expect(order.subtotalKopecks).toBe(600000);
    expect(order.discountKopecks).toBe(120000);
    expect(order.totalKopecks).toBe(480000);

    // payment goes through — minimum rule applies to the discounted sum
    const payRes = await fetch(`${base}/api/orders/${order.id}/pay`, {
      method: 'POST',
      headers: auth(buyerToken),
      body: JSON.stringify({ method: 'card' }),
    });
    expect(payRes.status).toBe(201);
    const { payment } = await payRes.json();
    expect(payment.amountKopecks).toBe(480000);
  });

  it('returns 401 for bad credentials', async () => {
    const res = await register('bad@example.com');
    expect(res.status).toBe(201);
    const { body } = await login('bad@example.com', 'wrong-password');
    expect(body).toBeDefined();
    const res2 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'bad@example.com', password: 'wrong-password' }),
    });
    expect(res2.status).toBe(401);
  });

  it('rejects cancelling a pending order with another buyer token (403)', async () => {
    const buyerA = await registerAndLogin('buyerA@example.com');
    const buyerB = await registerAndLogin('buyerB@example.com');

    const admin = await ensureAdmin();
    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: auth(admin.token),
      body: JSON.stringify({ name: 'Widget', priceKopecks: 1000, stock: 5 }),
    });
    const { product } = await created.json();

    await fetch(`${base}/api/cart/items`, {
      method: 'POST',
      headers: auth(buyerA),
      body: JSON.stringify({ productId: product.id, quantity: 1 }),
    });
    const orderRes = await fetch(`${base}/api/orders`, { method: 'POST', headers: auth(buyerA), body: JSON.stringify({ deliveryAddress: { region: 'Moscow' } }) });
    const { order } = await orderRes.json();

    // buyerB tries to cancel buyerA's order
    const res = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerB),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(res.status).toBe(403);

    // buyerA cancels it — status becomes cancelled and stock returns
    const res2 = await fetch(`${base}/api/orders/${order.id}/cancel`, {
      method: 'POST',
      headers: auth(buyerA),
      body: JSON.stringify({ reason: 'test cancellation' }),
    });
    expect(res2.status).toBe(200);
    const { order: cancelled } = await res2.json();
    expect(cancelled.status).toBe('cancelled');
  });
});
