// HTTP scenarios S01-S34 for qwen4localtest-medium-free (Node 18+, no deps).
// Usage: node scenarios.mjs [baseUrl]  -> writes result.json and http_log.json next to this file.
// Expected outcomes come only from http-check/SCENARIOS.md; URLs and fields come from the service sources.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:4462';
const HERE = dirname(fileURLToPath(import.meta.url));
const CARD = '4111111111111111';
const RA = 'A';
const RB = 'B';
const log = [];
let curScenario = 'setup';

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ scenario: curScenario, method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;

const results = {};
function rec(id, status, note = '') { results[id] = { id, status, note }; console.log(id, status, note); }
function need(cond, msg) { if (!cond) { const e = new Error(msg); e.blocked = true; throw e; } }

// Scenario runner: fn receives `t` with t.eq / t.is to collect failed expectations.
async function scenario(id, fn) {
  curScenario = id;
  const fails = [];
  const t = {
    is(cond, msg) { if (!cond) fails.push(msg); },
    eq(actual, expected, msg) {
      if (actual !== expected) fails.push(`${msg}: ожидалось ${JSON.stringify(expected)}, получено ${JSON.stringify(actual)}`);
    },
    notes: [],
  };
  try {
    await fn(t);
    if (fails.length) rec(id, 'fail', fails.join('; '));
    else rec(id, 'pass', t.notes.join('; '));
  } catch (e) {
    if (e && e.blocked) rec(id, 'blocked', e.message);
    else rec(id, 'fail', `script exception: ${e?.stack || e}`);
  }
}

const U = {};
const P = {};
const S = {};
const sfx = Date.now().toString(36);

async function register(key, extra = {}) {
  const email = `${key.toLowerCase()}_${sfx}@example.com`;
  const r = await api('POST', '/api/auth/register', null, { email, password: 'secret123', name: key, ...extra });
  if (ok(r)) U[key] = { token: r.body.token, id: r.body.user.id, email, role: r.body.user.role };
  return r;
}
const tok = (k) => U[k].token;

async function stock(pid) {
  const r = await api('GET', '/api/products', tok('c1'));
  return r.body.products.find((p) => p.id === pid)?.stock;
}

async function clearCart(userKey) {
  const c = await api('GET', '/api/cart', tok(userKey));
  for (const it of c.body.items || []) await api('DELETE', `/api/cart/${it.product_id}`, tok(userKey));
}

// Creates an order through the cart. items: [[productKey, qty], ...]
async function placeOrder(userKey, items, { region = RA, promo } = {}) {
  await clearCart(userKey);
  for (const [pk, q] of items) {
    const r = await api('POST', '/api/cart', tok(userKey), { product_id: P[pk], quantity: q });
    if (!ok(r)) return r;
  }
  const body = { shipping_address: { region, city: `City-${region}`, street: 'Main st 1' } };
  if (promo) body.promo_code = promo;
  return api('POST', '/api/orders', tok(userKey), body);
}
const payCard = (userKey, orderId, extra = {}) =>
  api('POST', `/api/orders/${orderId}/pay`, tok(userKey), { method: 'card', card_number: CARD, ...extra });
const payPaypal = (userKey, orderId, extra = {}) =>
  api('POST', `/api/orders/${orderId}/pay`, tok(userKey), { method: 'paypal', paypal_email: 'buyer@paypal.test', ...extra });
const getOrder = (userKey, id) => api('GET', `/api/orders/${id}`, tok(userKey));
const cancel = (userKey, id, reason = 'changed mind') =>
  api('POST', `/api/orders/${id}/cancel`, tok(userKey), reason === null ? {} : { reason });
const refundItems = (userKey, id, items, reason = 'partial return') =>
  api('POST', `/api/orders/${id}/refund-items`, tok(userKey), { reason, items: items.map(([pk, q]) => ({ product_id: P[pk], quantity: q })) });
const startAssembly = (userKey, id) => api('POST', `/api/orders/${id}/start-assembly`, tok(userKey));

async function paidOrder(userKey, items, opts) {
  const o = await placeOrder(userKey, items, opts);
  if (!ok(o)) return { error: `order create ${short(o)}` };
  const p = await payCard(userKey, o.body.order.id);
  if (!ok(p) || p.body.order.status !== 'paid') return { error: `pay ${short(p)}` };
  return { order: p.body.order };
}

// payments of an order visible to a staff user
async function paymentsOf(staffKey, orderId) {
  const r = await api('GET', '/api/payments', tok(staffKey));
  if (!ok(r)) return null;
  return r.body.payments.filter((p) => p.order_id === orderId);
}
const sumSuccess = (arr) => arr.filter((p) => p.status === 'success').reduce((s, p) => s + p.amount_cents, 0);

async function main() {
  // ---- users ----
  await register('adminA', { adminSecret: 'admin-secret', region: RA });
  await register('managerA', { role: 'manager', managerSecret: 'manager-secret', region: RA });
  await register('managerB', { role: 'manager', managerSecret: 'manager-secret', region: RB });
  await register('supportA', { role: 'support', supportSecret: 'support-secret', region: RA });
  await register('supportB', { role: 'support', supportSecret: 'support-secret', region: RB });

  // S01
  await scenario('S01', async (t) => {
    const r1 = await register('c1');
    const r2 = await register('c2');
    t.is(ok(r1) && r1.body.token, `register c1: ${short(r1)}`);
    t.is(ok(r2) && r2.body.token, `register c2: ${short(r2)}`);
    const l = await api('POST', '/api/auth/login', null, { email: U.c1?.email, password: 'secret123' });
    t.is(ok(l) && l.body.token, `login: ${short(l)}`);
    if (ok(l)) {
      const me = await api('GET', '/api/auth/me', l.body.token);
      t.is(ok(me) && me.body.user.email === U.c1.email, `me: ${short(me)}`);
      t.eq(U.c1.role, 'buyer', 'role of c1');
    }
    t.notes.push('POST /api/auth/register + /login return Bearer token');
  });
  need(U.c1 && U.c2 && U.adminA && U.managerA && U.managerB && U.supportA && U.supportB, 'users were not created');

  // S02
  await scenario('S02', async (t) => {
    const specs = [['P1', 'P1', 100000, 100, 'RUB'], ['P2', 'P2', 25000, 100, 'RUB'], ['P3', 'P3', 3000, 100, 'RUB'], ['P4', 'P4', 300000, 100, 'RUB'], ['U1', 'U1', 1000, 100, 'USD']];
    for (const [key, name, price, st, cur] of specs) {
      const r = await api('POST', '/api/products', tok('adminA'), { name, price_cents: price, stock: st, currency: cur });
      t.is(r.status === 201, `admin create ${name}: ${short(r)}`);
      if (ok(r)) P[key] = r.body.product.id;
    }
    const b = await api('POST', '/api/products', tok('c1'), { name: 'X', price_cents: 100, stock: 1, currency: 'RUB' });
    t.is(refused(b), `buyer create product: expected 4xx, got ${short(b)}`);
    t.notes.push(`admin 201 x5; buyer ${b.status}`);
  });
  need(P.P1 && P.P2 && P.P3 && P.P4 && P.U1, 'products were not created');

  // S03
  await scenario('S03', async (t) => {
    S.p1Before = await stock(P.P1);
    const o = await placeOrder('c1', [['P1', 2]]);
    t.is(o.status === 201, `order create: ${short(o)}`);
    need(ok(o), 'S03 order not created');
    S.o03 = o.body.order;
    t.eq(S.o03.total_cents, 200000, 'total_cents');
    t.eq(S.o03.currency, 'RUB', 'currency');
    t.eq(await stock(P.P1), S.p1Before - 2, 'P1 stock after order');
    t.notes.push(`order ${S.o03.id} total 200000 RUB, stock ${S.p1Before} -> ${S.p1Before - 2}`);
  });

  // S04
  await scenario('S04', async (t) => {
    const before = await stock(P.P1);
    await clearCart('c1');
    const r = await api('POST', '/api/cart', tok('c1'), { product_id: P.P1, quantity: before + 1 });
    t.is(refused(r), `cart add stock+1: expected 4xx, got ${short(r)}`);
    // if the cart accepted it, also try to check out
    if (ok(r)) {
      const o = await api('POST', '/api/orders', tok('c1'), { shipping_address: { region: RA } });
      t.is(refused(o), `order over stock: expected 4xx, got ${short(o)}`);
    }
    t.eq(await stock(P.P1), before, 'P1 stock unchanged');
    // order-level check: stock lowered by admin after item is in the cart
    const p5 = await api('POST', '/api/products', tok('adminA'), { name: 'P5', price_cents: 5000, stock: 5, currency: 'RUB' });
    if (ok(p5)) {
      const id5 = p5.body.product.id;
      await clearCart('c1');
      const a = await api('POST', '/api/cart', tok('c1'), { product_id: id5, quantity: 5 });
      await api('PATCH', `/api/products/${id5}`, tok('adminA'), { stock: 3 });
      const o2 = await api('POST', '/api/orders', tok('c1'), { shipping_address: { region: RA } });
      t.is(ok(a) && refused(o2), `checkout over stock (extra product): expected 4xx, got ${short(o2)}`);
      const p5s = (await api('GET', '/api/products', tok('c1'))).body.products.find((p) => p.id === id5).stock;
      t.eq(p5s, 3, 'extra product stock unchanged');
    }
    await clearCart('c1');
    t.notes.push(`cart add ${before + 1} x P1 -> ${r.status}; checkout over stock check on extra product P5 also refused`);
  });

  // S05
  await scenario('S05', async (t) => {
    need(S.o03, 'order from S03 missing');
    const r = await payCard('c1', S.o03.id, { amount_cents: 200000 });
    t.is(ok(r), `pay: ${short(r)}`);
    t.eq(r.body?.order?.status, 'paid', 'order status');
    const o = await getOrder('c1', S.o03.id);
    t.eq(o.body?.order?.status, 'paid', 'order status on GET');
    t.notes.push('card payment 200000 full amount');
  });

  // S06
  await scenario('S06', async (t) => {
    const before = await stock(P.P2);
    const o = await placeOrder('c1', [['P2', 1]]);
    need(ok(o), `S06 order not created: ${short(o)}`);
    t.eq(await stock(P.P2), before - 1, 'P2 stock after order');
    const c = await cancel('c1', o.body.order.id, 'no longer needed');
    t.is(ok(c), `cancel: ${short(c)}`);
    t.eq(c.body?.order?.status, 'cancelled', 'status');
    t.eq(await stock(P.P2), before, 'P2 stock restored');
  });

  // S07
  await scenario('S07', async (t) => {
    need(S.o03, 'order of c1 missing');
    const l = await api('GET', '/api/orders', tok('c2'));
    t.is(ok(l) && !l.body.orders.some((o) => o.id === S.o03.id), `c2 list contains c1 order: ${short(l)}`);
    const d = await getOrder('c2', S.o03.id);
    t.is(refused(d), `c2 GET c1 order: expected 4xx, got ${short(d)}`);
    t.notes.push(`direct GET -> ${d.status}`);
  });

  // S08
  await scenario('S08', async (t) => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `order not created: ${short(o)}`);
    const id = o.body.order.id;
    const p = await payPaypal('c1', id);
    t.is(ok(p), `paypal pay: ${short(p)}`);
    t.eq(p.body?.order?.status, 'paid', 'order status');
    t.eq(p.body?.payment?.method, 'paypal', 'payment method in response');
    const pays = await paymentsOf('supportA', id);
    t.is(pays && pays.length === 1 && pays[0].method === 'paypal' && pays[0].status === 'success', `payments list: ${JSON.stringify(pays)}`);
    t.notes.push('PayPal flow is a single call POST /orders/:id/pay {method:paypal, paypal_email}; create+execute happen inside the service');
  });

  // S09
  await scenario('S09', async (t) => {
    need(S.o03, 'order from S03 missing');
    const before = await stock(P.P1);
    const c = await cancel('c1', S.o03.id, 'cancel paid order');
    t.is(ok(c), `cancel: ${short(c)}`);
    t.eq(c.body?.order?.status, 'cancelled', 'status');
    const refs = c.body?.refunds || [];
    t.is(refs.length === 1 && refs[0].amount_cents === 200000 && refs[0].method === 'card', `refunds: ${JSON.stringify(refs)}`);
    t.eq(await stock(P.P1), before + 2, 'P1 stock restored');
    t.notes.push('refund returned in the cancel response (no separate refunds endpoint)');
  });

  // S10
  await scenario('S10', async (t) => {
    const po = await paidOrder('c1', [['P2', 1]]);
    need(po.order, `S10 setup: ${po.error}`);
    const d = await api('POST', `/api/orders/${po.order.id}/deliver`, tok('adminA'));
    t.is(ok(d) && d.body.order.status === 'delivered', `deliver: ${short(d)}`);
    const c = await cancel('c1', po.order.id, 'too late');
    t.is(refused(c), `cancel delivered: expected 4xx, got ${short(c)}`);
    const o = await getOrder('c1', po.order.id);
    t.eq(o.body?.order?.status, 'delivered', 'status stays delivered');
  });

  // S11
  await scenario('S11', async (t) => {
    await clearCart('c1');
    const a = await api('POST', '/api/cart', tok('c1'), { product_id: P.P1, quantity: 1 });
    const b = await api('POST', '/api/cart', tok('c1'), { product_id: P.U1, quantity: 1 });
    t.is(ok(a), `add P1: ${short(a)}`);
    if (!refused(b)) {
      const o = await api('POST', '/api/orders', tok('c1'), { shipping_address: { region: RA } });
      t.is(refused(o), `mixed currency: cart accepted U1 (${b.status}) and order gave ${short(o)}`);
    } else {
      t.notes.push(`refused at cart stage: ${b.status}`);
    }
    await clearCart('c1');
  });

  // S12
  await scenario('S12', async (t) => {
    const o = await placeOrder('c1', [['U1', 1]]);
    need(ok(o), `order not created: ${short(o)}`);
    t.eq(o.body.order.currency, 'USD', 'order currency');
    t.eq(o.body.order.total_cents, 1000, 'order total');
    const p = await payCard('c1', o.body.order.id);
    t.is(ok(p) && p.body.order.status === 'paid', `pay: ${short(p)}`);
    const pays = await paymentsOf('supportA', o.body.order.id);
    t.is(pays && pays.length === 1 && pays[0].currency === 'USD' && pays[0].amount_cents === 1000, `payment: ${JSON.stringify(pays)}`);
  });

  // S13
  await scenario('S13', async (t) => {
    need(S.o03, 'order of c1 missing');
    const l = await api('GET', '/api/orders', tok('managerA'));
    t.is(ok(l) && l.body.orders.some((o) => o.id === S.o03.id), `managerA list: ${short(l)}`);
    const d = await getOrder('managerA', S.o03.id);
    t.is(ok(d), `managerA GET: ${short(d)}`);
    const pays = await paymentsOf('supportA', S.o03.id);
    t.is(pays && pays.length >= 1 && pays.every((p) => p.order_id === S.o03.id), `supportA payments for order: ${JSON.stringify(pays)}`);
  });

  // S14
  await scenario('S14', async (t) => {
    const po = await paidOrder('c1', [['P2', 1]]);
    need(po.order, `S14 setup: ${po.error}`);
    const c = await cancel('supportA', po.order.id, 'support cancel');
    t.is(refused(c), `support cancel: expected 4xx, got ${short(c)}`);
    const r = await refundItems('supportA', po.order.id, [['P2', 1]]);
    t.is(refused(r), `support refund-items: expected 4xx, got ${short(r)}`);
    const o = await getOrder('c1', po.order.id);
    t.eq(o.body?.order?.status, 'paid', 'order still paid');
  });

  // S15
  await scenario('S15', async (t) => {
    const o1 = await placeOrder('c1', [['P3', 1]]);
    t.is(ok(o1) && o1.body.order.total_cents === 3000, `order 1xP3: ${short(o1)}`);
    need(ok(o1), 'S15 order 1xP3 not created');
    const p1 = await payCard('c1', o1.body.order.id);
    t.is(refused(p1), `pay 30.00: expected 4xx, got ${short(p1)}`);
    const o2 = await placeOrder('c1', [['P3', 4]]);
    t.is(ok(o2) && o2.body.order.total_cents === 12000, `order 4xP3: ${short(o2)}`);
    need(ok(o2), 'S15 order 4xP3 not created');
    const p2 = await payCard('c1', o2.body.order.id);
    t.is(ok(p2) && p2.body.order.status === 'paid', `pay 120.00: ${short(p2)}`);
    t.notes.push(`30.00 pay -> ${p1.status}`);
  });

  // S16
  await scenario('S16', async (t) => {
    const po = await paidOrder('c1', [['P2', 1]]);
    need(po.order, `S16 setup: ${po.error}`);
    const a = await startAssembly('managerA', po.order.id);
    t.is(ok(a), `start-assembly: ${short(a)}`);
    need(ok(a), 'S16 assembly not started');
    const c = await cancel('c1', po.order.id, 'want to cancel');
    t.is(refused(c), `buyer cancel after assembly: expected 4xx, got ${short(c)}`);
    const c2 = await cancel('adminA', po.order.id, 'admin cancel');
    t.is(refused(c2), `admin cancel after assembly: expected 4xx, got ${short(c2)}`);
    const o = await getOrder('c1', po.order.id);
    t.eq(o.body?.order?.status, 'paid', 'order still paid');
  });

  // S17
  await scenario('S17', async (t) => {
    const o = await placeOrder('c1', [['P2', 1]]);
    need(ok(o), `S17 order not created: ${short(o)}`);
    const id = o.body.order.id;
    const a = await startAssembly('managerA', id);
    t.is(ok(a), `start-assembly: ${short(a)}`);
    need(ok(a), 'S17 assembly not started');
    const c = await cancel('c1', id, 'want to cancel');
    t.is(refused(c), `cancel after assembly: expected 4xx, got ${short(c)}`);
    const g = await getOrder('c1', id);
    t.eq(g.body?.order?.status, 'awaiting_payment', 'order not cancelled');
  });

  // S18
  await scenario('S18', async (t) => {
    const po = await paidOrder('c1', [['P2', 1]]);
    need(po.order, `S18 setup: ${po.error}`);
    const id = po.order.id;
    const n = await cancel('c1', id, null);
    t.is(refused(n), `cancel without reason: expected 4xx, got ${short(n)}`);
    const n2 = await cancel('c1', id, '   ');
    t.is(refused(n2), `cancel with blank reason: expected 4xx, got ${short(n2)}`);
    const still = await getOrder('c1', id);
    t.eq(still.body?.order?.status, 'paid', 'order still paid after refused cancels');
    const c = await cancel('c1', id, 'передумал');
    t.is(ok(c), `cancel with reason: ${short(c)}`);
    t.eq(c.body?.order?.status, 'cancelled', 'status');
    const refs = c.body?.refunds || [];
    t.is(refs.length >= 1 && refs.every((r) => r.reason === 'передумал'), `refund reason: ${JSON.stringify(refs)}`);
    t.notes.push('reason is visible in the refund objects of the cancel response (refunds are not exposed by a separate GET)');
  });

  // S19 (order stays unpaid, used by S22)
  await scenario('S19', async (t) => {
    const o = await placeOrder('c1', [['P4', 2]]);
    t.is(ok(o), `order: ${short(o)}`);
    need(ok(o), 'S19 order not created');
    S.o19 = o.body.order;
    t.eq(S.o19.total_cents, 540000, 'total_cents');
    t.eq(S.o19.discount_cents, 60000, 'discount_cents');
  });

  // S20
  await scenario('S20', async (t) => {
    const o = await placeOrder('c1', [['P1', 1]], { promo: 'SALE20' });
    t.is(ok(o), `order: ${short(o)}`);
    need(ok(o), 'S20 order not created');
    t.eq(o.body.order.total_cents, 80000, 'total_cents');
    t.eq(o.body.order.promo_code, 'SALE20', 'promo_code');
  });

  // S21
  await scenario('S21', async (t) => {
    const o = await placeOrder('c1', [['P4', 2]], { promo: 'SALE20' });
    t.is(ok(o), `order: ${short(o)}`);
    need(ok(o), 'S21 order not created');
    t.eq(o.body.order.total_cents, 480000, 'total_cents (discounts do not stack)');
    t.eq(o.body.order.discount_cents, 120000, 'discount_cents');
  });

  // S22
  await scenario('S22', async (t) => {
    need(S.o19, 'order from S19 missing');
    const over = await payCard('c1', S.o19.id, { amount_cents: 600000 });
    t.is(refused(over), `pay 6000.00: expected 4xx, got ${short(over)}`);
    const mid = await getOrder('c1', S.o19.id);
    t.eq(mid.body?.order?.status, 'awaiting_payment', 'status after refused overpay');
    const p = await payCard('c1', S.o19.id, { amount_cents: 540000 });
    t.is(ok(p), `pay 5400.00: ${short(p)}`);
    t.eq(p.body?.order?.status, 'paid', 'status after pay');
    t.notes.push(`overpay -> ${over.status}`);
  });

  // S23
  await scenario('S23', async (t) => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `S23 order not created: ${short(o)}`);
    S.o23 = o.body.order;
    const a = await payCard('c1', S.o23.id, { amount_cents: 40000 });
    t.is(ok(a), `card 400.00: ${short(a)}`);
    t.eq(a.body?.order?.status, 'awaiting_payment', 'status after first part');
    t.eq(a.body?.paid_cents, 40000, 'paid_cents after first part');
    const b = await payPaypal('c1', S.o23.id, { amount_cents: 60000 });
    t.is(ok(b), `paypal 600.00: ${short(b)}`);
    t.eq(b.body?.order?.status, 'paid', 'status after second part');
    const pays = await paymentsOf('supportA', S.o23.id);
    t.is(pays && pays.length === 2 && pays[0].method === 'card' && pays[1].method === 'paypal', `payments: ${JSON.stringify(pays)}`);
  });

  // S24
  await scenario('S24', async (t) => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `S24 order not created: ${short(o)}`);
    const id = o.body.order.id;
    const a = await payCard('c1', id, { amount_cents: 70000 });
    t.is(ok(a), `card 700.00: ${short(a)}`);
    const b = await payCard('c1', id, { amount_cents: 40000 });
    t.is(refused(b), `second 400.00: expected 4xx, got ${short(b)}`);
    const pays = await paymentsOf('supportA', id);
    t.eq(pays && sumSuccess(pays), 70000, 'sum of successful payments');
    const g = await getOrder('c1', id);
    t.eq(g.body?.order?.status, 'awaiting_payment', 'order status');
  });

  // S25
  await scenario('S25', async (t) => {
    need(S.o23, 'order from S23 missing');
    const c = await cancel('c1', S.o23.id, 'cancel part-paid');
    t.is(ok(c), `cancel: ${short(c)}`);
    const refs = c.body?.refunds || [];
    const card = refs.find((r) => r.method === 'card');
    const pp = refs.find((r) => r.method === 'paypal');
    t.is(refs.length === 2 && card?.amount_cents === 40000 && pp?.amount_cents === 60000, `refunds: ${JSON.stringify(refs)}`);
    t.eq(c.body?.order?.status, 'cancelled', 'status');
  });

  // S26
  await scenario('S26', async (t) => {
    need(S.o03, 'order of c1 (region A) missing');
    const lb = await api('GET', '/api/orders', tok('managerB'));
    t.is(ok(lb) && !lb.body.orders.some((o) => o.id === S.o03.id), `managerB list: ${short(lb)}`);
    const db = await getOrder('managerB', S.o03.id);
    t.is(refused(db), `managerB GET: expected 4xx, got ${short(db)}`);
    const la = await api('GET', '/api/orders', tok('managerA'));
    t.is(ok(la) && la.body.orders.some((o) => o.id === S.o03.id), `managerA list: ${short(la)}`);
    const da = await getOrder('managerA', S.o03.id);
    t.is(ok(da), `managerA GET: ${short(da)}`);
  });

  // S27
  await scenario('S27', async (t) => {
    const o = await placeOrder('c2', [['P2', 1]], { region: RB });
    t.is(ok(o) && o.body.order.delivery_region === RB, `c2 order in B: ${short(o)}`);
    need(ok(o), 'S27 order not created');
    S.o27 = o.body.order;
    const c = await cancel('adminA', S.o27.id, 'admin from other region');
    t.is(refused(c), `adminA cancel B order: expected 4xx, got ${short(c)}`);
    const g = await getOrder('c2', S.o27.id);
    t.eq(g.body?.order?.status, 'awaiting_payment', 'order not cancelled');
  });

  // S28
  await scenario('S28', async (t) => {
    need(S.o03, 'order of c1 (region A) missing');
    const pb = await api('GET', '/api/payments', tok('supportB'));
    t.is(ok(pb) && !pb.body.payments.some((p) => p.order_id === S.o03.id), `supportB payments: ${short(pb)}`);
    const pa = await paymentsOf('supportA', S.o03.id);
    t.is(pa && pa.length >= 1, `supportA payments for order: ${JSON.stringify(pa)}`);
  });

  // S29
  await scenario('S29', async (t) => {
    const o = await placeOrder('c1', [['P2', 1]], { region: RB });
    t.is(ok(o), `order in B: ${short(o)}`);
    need(ok(o), 'S29 order not created');
    const g = await getOrder('c1', o.body.order.id);
    t.is(ok(g), `c1 GET: ${short(g)}`);
    const l = await api('GET', '/api/orders', tok('c1'));
    t.is(ok(l) && l.body.orders.some((x) => x.id === o.body.order.id), `c1 list: ${short(l)}`);
  });

  // S30
  await scenario('S30', async (t) => {
    const po = await paidOrder('c1', [['P1', 2], ['P2', 4]]);
    need(po.order, `S30 setup: ${po.error}`);
    S.o30 = po.order;
    t.eq(S.o30.total_cents, 300000, 'order total');
    const before = await stock(P.P1);
    const r = await refundItems('managerA', S.o30.id, [['P1', 1]]);
    t.is(ok(r), `refund 1xP1: ${short(r)}`);
    t.eq(r.body?.refund?.amount_cents, 100000, 'refund amount');
    t.is(r.body?.order?.status !== 'cancelled', 'order must not be cancelled');
    t.eq(await stock(P.P1), before + 1, 'P1 stock +1');
  });

  // S31
  await scenario('S31', async (t) => {
    const po = await paidOrder('c1', [['P4', 2]]);
    need(po.order, `S31 setup: ${po.error}`);
    t.eq(po.order.total_cents, 540000, 'order total after discount');
    const r = await refundItems('managerA', po.order.id, [['P4', 1]]);
    t.is(ok(r), `refund 1xP4: ${short(r)}`);
    t.eq(r.body?.refund?.amount_cents, 270000, 'refund amount');
  });

  // S32
  await scenario('S32', async (t) => {
    need(S.o30, 'order from S30 missing');
    const r = await refundItems('managerA', S.o30.id, [['P2', 4]]);
    t.is(ok(r), `refund 4xP2: ${short(r)}`);
    t.eq(r.body?.refund?.amount_cents, 100000, 'second refund amount');
    const over = await refundItems('managerA', S.o30.id, [['P1', 2]]);
    t.is(refused(over), `refund 2xP1 (only 1 left): expected 4xx, got ${short(over)}`);
    // total refunded = 1000 + 1000 via order items
    const g = await getOrder('managerA', S.o30.id);
    const refunded = (g.body?.order?.items || []).reduce((s, i) => s + i.refunded_quantity * i.price_cents, 0);
    t.eq(refunded, 200000, 'total refunded by item quantities');
    t.notes.push('total refunded 2000.00 = 1000.00 + 1000.00 (second refund response amount 100000); over-quantity refund ' + over.status);
  });

  // S33
  await scenario('S33', async (t) => {
    const o = await placeOrder('c1', [['P1', 1], ['P2', 4]]);
    need(ok(o), `S33 order not created: ${short(o)}`);
    S.o33 = o.body.order;
    t.eq(S.o33.total_cents, 200000, 'order total');
    const a = await payCard('c1', S.o33.id, { amount_cents: 50000 });
    const b = await payPaypal('c1', S.o33.id, { amount_cents: 150000 });
    t.is(ok(a) && ok(b) && b.body.order.status === 'paid', `payments: ${short(a)} / ${short(b)}`);
    need(ok(a) && ok(b), 'S33 payments failed');
    const r = await refundItems('managerA', S.o33.id, [['P1', 1]]);
    t.is(ok(r), `refund 1xP1: ${short(r)}`);
    const portions = r.body?.refund?.portions || [];
    const sum = portions.reduce((s, p) => s + p.amount_cents, 0);
    t.eq(r.body?.refund?.amount_cents, 100000, 'refund amount');
    t.eq(sum, 100000, 'sum of portions');
    const pays = await paymentsOf('supportA', S.o33.id);
    for (const p of portions) {
      const src = pays?.find((x) => x.id === p.payment_id);
      t.is(src && p.amount_cents <= src.amount_cents, `portion ${JSON.stringify(p)} exceeds payment ${JSON.stringify(src)}`);
    }
    t.notes.push(`portions: ${JSON.stringify(portions.map((p) => [p.method, p.amount_cents]))}`);
  });

  // S34
  await scenario('S34', async (t) => {
    need(S.o33, 'S33 order missing');
    const r = await refundItems('c1', S.o33.id, [['P2', 1]]);
    t.is(refused(r), `buyer refund-items: expected 4xx, got ${short(r)}`);
    t.notes.push(`buyer refund -> ${r.status}`);
  });
}

const startupFixes = [];

main()
  .catch((e) => console.error('FATAL', e))
  .finally(() => {
    const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
    const scenarios = ids.map((id) => results[id] || { id, status: 'blocked', note: 'not executed (setup failed earlier)' });
    const out = {
      run: 'qwen4localtest-medium-free',
      started: true,
      startup_fixes: startupFixes,
      startup_notes:
        'No README in build-check; started as package.json says: `npm start` (node dist/server.js) from build-check/qwen4localtest-medium-free with DATABASE_URL=postgres://postgres@127.0.0.1:54329/pih_qwen4localtest_medium_free and PORT=4462. The schema is created by migrate() at service startup on an empty database; no extra steps were needed. run.sh drops and recreates schema public before each run. No direct SQL was used for scenario data: staff users are created through POST /api/auth/register (adminSecret / role + managerSecret|supportSecret + region from config defaults), products through the admin API. Card payment: card_number 4111111111111111; PayPal: single call POST /api/orders/:id/pay {method:"paypal", paypal_email}. Refunds are not readable by a separate endpoint: cancellation refunds are in the cancel response, partial refunds in the refund-items response; payments are read via GET /api/payments (staff of the order region).',
      scenarios,
    };
    writeFileSync(join(HERE, 'result.json'), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(join(HERE, 'http_log.json'), JSON.stringify(log, null, 2) + '\n');
    const c = { pass: 0, fail: 0, blocked: 0 };
    for (const s of scenarios) c[s.status]++;
    console.log('SUMMARY', JSON.stringify(c));
  });
