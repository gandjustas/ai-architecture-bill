// HTTP scenarios S01-S34 for qwentest-medium-free (Node 18+, no deps).
// Usage: node scenarios.mjs [baseUrl]  -> writes result.json next to this file.
// Expected outcomes come only from http-check/SCENARIOS.md.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:4425';
const HERE = dirname(fileURLToPath(import.meta.url));
const CARD = '4111111111111111';
const RA = 'A';
const RB = 'B';
const log = [];

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

const results = {};
function rec(id, status, note = '') { results[id] = { id, status, note }; console.log(id, status, note); }
async function scenario(id, fn) {
  try { await fn(); } catch (e) {
    if (e && e.blocked) rec(id, 'blocked', e.message);
    else rec(id, 'fail', `script exception: ${e?.stack || e}`);
  }
}
function need(cond, msg) { if (!cond) { const e = new Error(msg); e.blocked = true; throw e; } }

const U = {};
const P = {};
const sfx = Date.now().toString(36);

async function register(key, role, region) {
  const email = `${key.toLowerCase()}_${sfx}@example.com`;
  const body = { email, password: 'secret123', region };
  if (role) body.role = role;
  const r = await api('POST', '/api/auth/register', null, body);
  if (ok(r)) U[key] = { token: r.body.token, id: r.body.user.id, email };
  return r;
}

async function stock(pid) {
  const r = await api('GET', '/api/products');
  return r.body.products.find((p) => p.id === pid)?.stock;
}

// Creates an order through the cart. items: [[productKey, qty], ...]
async function placeOrder(userKey, items, { region = RA, promoCode } = {}) {
  const t = U[userKey].token;
  await api('DELETE', '/api/cart', t);
  for (const [pk, q] of items) {
    const r = await api('POST', '/api/cart/items', t, { productId: P[pk], quantity: q });
    if (!ok(r)) return r;
  }
  const body = { deliveryAddress: { region, city: `City-${region}`, street: 'Main st 1' } };
  if (promoCode) body.promoCode = promoCode;
  return api('POST', '/api/orders', t, body);
}
const pay = (userKey, orderId, extra = {}) =>
  api('POST', `/api/orders/${orderId}/pay`, U[userKey].token, { method: 'card', cardNumber: CARD, ...extra });
const payPaypal = (userKey, orderId, extra = {}) =>
  api('POST', `/api/orders/${orderId}/pay`, U[userKey].token, { method: 'paypal', paypalEmail: 'buyer@paypal.test', ...extra });
const getOrder = (userKey, id) => api('GET', `/api/orders/${id}`, U[userKey].token);
const cancel = (userKey, id, reason = 'changed mind') =>
  api('POST', `/api/orders/${id}/cancel`, U[userKey].token, reason === null ? {} : { reason });
const refund = (userKey, id, items, reason = 'partial return') =>
  api('POST', `/api/orders/${id}/refund`, U[userKey].token, { reason, items: items.map(([pk, q]) => ({ productId: P[pk], quantity: q })) });

async function paidOrder(userKey, items, opts) {
  const o = await placeOrder(userKey, items, opts);
  if (!ok(o)) return { error: `order create ${short(o)}` };
  const p = await pay(userKey, o.body.order.id);
  if (!ok(p) || p.body.order.status !== 'paid') return { error: `pay ${short(p)}` };
  return { order: p.body.order };
}

const S = {}; // shared state between scenarios

async function main() {
  // users
  await scenario('S01', async () => {
    const r = await register('c1', undefined, RA);
    if (!ok(r) || !r.body?.token) return rec('S01', 'fail', `register: expected 2xx with token, got ${short(r)}`);
    const l = await api('POST', '/api/auth/login', null, { email: U.c1.email, password: 'secret123' });
    if (!ok(l) || !l.body?.token) return rec('S01', 'fail', `login: expected 2xx with token, got ${short(l)}`);
    U.c1.token = l.body.token;
    const me = await api('GET', '/api/orders', U.c1.token);
    if (!ok(me)) return rec('S01', 'fail', `token not accepted: ${short(me)}`);
    rec('S01', 'pass', 'POST /api/auth/register (role defaults to buyer, region required) and /api/auth/login return bearer token');
  });
  await register('c2', undefined, RB);
  await register('adminA', 'admin', RA);
  await register('managerA', 'manager', RA);
  await register('managerB', 'manager', RB);
  await register('supportA', 'support', RA);
  await register('supportB', 'support', RB);
  for (const k of ['c1', 'c2', 'adminA', 'managerA', 'managerB', 'supportA', 'supportB'])
    if (!U[k]) throw new Error(`cannot register ${k}`);

  await scenario('S02', async () => {
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    for (const [k, [price, cur]] of Object.entries(defs)) {
      const r = await api('POST', '/api/products', U.adminA.token, { name: k, priceKopecks: price, currency: cur, stock: 100 });
      if (!ok(r)) return rec('S02', 'fail', `admin create ${k}: expected 201, got ${short(r)}`);
      P[k] = r.body.product.id;
    }
    const c = await api('POST', '/api/products', U.c1.token, { name: 'X', priceKopecks: 100, currency: 'RUB', stock: 1 });
    if (!refused(c)) return rec('S02', 'fail', `buyer create product: expected 4xx, got ${short(c)}`);
    rec('S02', 'pass', `admin 201; buyer ${c.status}. Note: roles are self-assigned at /api/auth/register (first admin = register with role=admin)`);
  });
  if (!P.P1) throw new Error('products not created');

  await scenario('S03', async () => {
    const r = await placeOrder('c1', [['P1', 2]]);
    if (!ok(r)) return rec('S03', 'fail', `order: expected 201, got ${short(r)}`);
    const o = r.body.order; const st = await stock(P.P1);
    S.o3 = o;
    if (o.totalKopecks !== 200000 || o.currency !== 'RUB' || st !== 98)
      return rec('S03', 'fail', `expected total 200000 RUB, stock 98; got total ${o.totalKopecks} ${o.currency}, stock ${st}`);
    rec('S03', 'pass', 'total 200000 RUB, P1 stock 98');
  });

  await scenario('S04', async () => {
    const before = await stock(P.P1);
    const r = await placeOrder('c1', [['P1', before + 1]]);
    const after = await stock(P.P1);
    await api('DELETE', '/api/cart', U.c1.token);
    if (!refused(r)) return rec('S04', 'fail', `order qty ${before + 1} > stock ${before}: expected 4xx, got ${short(r)}`);
    if (after !== before) return rec('S04', 'fail', `stock changed ${before} -> ${after}`);
    rec('S04', 'pass', `refused ${r.status} at order creation (cart accepts any qty), stock unchanged ${after}`);
  });

  await scenario('S05', async () => {
    need(S.o3, 'S03 order missing');
    const r = await pay('c1', S.o3.id);
    if (!ok(r) || r.body.order.status !== 'paid') return rec('S05', 'fail', `expected paid, got ${short(r)}`);
    S.o5 = r.body.order;
    rec('S05', 'pass', `status paid, paidKopecks ${r.body.order.paidKopecks}`);
  });

  await scenario('S06', async () => {
    const before = await stock(P.P2);
    const r = await placeOrder('c1', [['P2', 1]]);
    if (!ok(r)) return rec('S06', 'fail', `order: ${short(r)}`);
    const mid = await stock(P.P2);
    const c = await cancel('c1', r.body.order.id);
    const after = await stock(P.P2);
    if (!ok(c) || c.body.order.status !== 'cancelled') return rec('S06', 'fail', `cancel: expected cancelled, got ${short(c)}`);
    if (after !== before) return rec('S06', 'fail', `P2 stock before ${before}, after order ${mid}, after cancel ${after}`);
    rec('S06', 'pass', `cancelled; P2 stock ${before} -> ${mid} -> ${after}`);
  });

  await scenario('S07', async () => {
    need(S.o3, 'S03 order missing');
    const l = await api('GET', '/api/orders', U.c2.token);
    const g = await getOrder('c2', S.o3.id);
    const inList = ok(l) && l.body.orders.some((o) => o.id === S.o3.id);
    if (!ok(l) || inList) return rec('S07', 'fail', `c2 list: expected no c1 order, got ${short(l)}`);
    if (!refused(g)) return rec('S07', 'fail', `c2 GET c1 order: expected 4xx, got ${short(g)}`);
    rec('S07', 'pass', `not in list; direct GET ${g.status}`);
  });

  await scenario('S08', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    if (!ok(o)) return rec('S08', 'fail', `order: ${short(o)}`);
    const r = await payPaypal('c1', o.body.order.id);
    if (!ok(r) || r.body.order.status !== 'paid') return rec('S08', 'fail', `paypal pay: expected paid, got ${short(r)}`);
    const pm = r.body.order.payments;
    if (pm.length !== 1 || pm[0].method !== 'paypal' || pm[0].amountKopecks !== 100000)
      return rec('S08', 'fail', `expected one paypal payment of 100000, got ${JSON.stringify(pm)}`);
    S.o8 = r.body.order;
    rec('S08', 'pass', 'PayPal is a single API call (POST /pay method=paypal + paypalEmail; create/execute done server-side); payment.method=paypal');
  });

  await scenario('S09', async () => {
    need(S.o5, 'S05 paid order missing');
    const before = await stock(P.P1);
    const c = await cancel('c1', S.o5.id);
    const after = await stock(P.P1);
    if (!ok(c) || c.body.order.status !== 'cancelled') return rec('S09', 'fail', `cancel paid: expected cancelled, got ${short(c)}`);
    const pm = c.body.order.payments;
    const refunded = pm.reduce((s, p) => s + p.refundedKopecks, 0);
    if (refunded !== 200000 || !pm.every((p) => p.method === 'card' && p.refundTransactionId))
      return rec('S09', 'fail', `expected card refund 200000 with refund txn id, got payments ${JSON.stringify(pm)}`);
    if (after !== before + 2) return rec('S09', 'fail', `P1 stock expected +2: ${before} -> ${after}`);
    rec('S09', 'pass', `card refund 200000 (payments[0].refundTransactionId=${pm[0].refundTransactionId}); P1 stock ${before} -> ${after}. Full-cancel refund is recorded on the payment, not in order.refunds`);
  });

  await scenario('S10', async () => {
    const p = await paidOrder('c1', [['P1', 1]]);
    need(p.order, `setup: ${p.error}`);
    const d = await api('POST', `/api/orders/${p.order.id}/deliver`, U.adminA.token);
    if (!ok(d) || d.body.order.status !== 'delivered') return rec('S10', 'fail', `deliver: expected delivered, got ${short(d)}`);
    const c = await cancel('c1', p.order.id);
    const ca = await cancel('adminA', p.order.id);
    if (!refused(c) || !refused(ca)) return rec('S10', 'fail', `cancel delivered: expected 4xx, got c1 ${short(c)}, adminA ${short(ca)}`);
    rec('S10', 'pass', `cancel delivered refused (c1 ${c.status}, adminA ${ca.status})`);
  });

  await scenario('S11', async () => {
    const r = await placeOrder('c1', [['P1', 1], ['U1', 1]]);
    await api('DELETE', '/api/cart', U.c1.token);
    if (!refused(r)) return rec('S11', 'fail', `mixed RUB+USD: expected 4xx, got ${short(r)}`);
    rec('S11', 'pass', `refused at checkout with ${r.status} (cart accepts both)`);
  });

  await scenario('S12', async () => {
    const o = await placeOrder('c1', [['U1', 1]]);
    if (!ok(o)) return rec('S12', 'fail', `order: ${short(o)}`);
    if (o.body.order.currency !== 'USD' || o.body.order.totalKopecks !== 1000)
      return rec('S12', 'fail', `expected 1000 USD, got ${o.body.order.totalKopecks} ${o.body.order.currency}`);
    const r = await pay('c1', o.body.order.id);
    if (!ok(r) || r.body.order.status !== 'paid' || r.body.order.payments[0]?.currency !== 'USD')
      return rec('S12', 'fail', `pay in USD: got ${short(r)}`);
    rec('S12', 'pass', 'order 1000 USD cents, payment currency USD');
  });

  await scenario('S13', async () => {
    need(S.o8, 'S08 order missing');
    const g = await getOrder('managerA', S.o8.id);
    const l = await api('GET', '/api/orders', U.managerA.token);
    if (!ok(g) || !l.body.orders?.some((o) => o.id === S.o8.id)) return rec('S13', 'fail', `managerA view c1 order: GET ${short(g)}, list ${short(l)}`);
    const sp = await api('GET', '/api/payments', U.supportA.token);
    if (!ok(sp) || !sp.body.payments.some((p) => p.orderId === S.o8.id))
      return rec('S13', 'fail', `supportA payments: expected payment of order ${S.o8.id}, got ${short(sp)}`);
    rec('S13', 'pass', 'managerA GET/list ok; supportA sees region A payments via GET /api/payments');
  });

  await scenario('S14', async () => {
    const p = await paidOrder('c1', [['P1', 1]]);
    need(p.order, `setup: ${p.error}`);
    const rf = await refund('supportA', p.order.id, [['P1', 1]]);
    const c = await cancel('supportA', p.order.id);
    const g = await getOrder('c1', p.order.id);
    if (!refused(rf) || !refused(c)) return rec('S14', 'fail', `supportA refund ${short(rf)}, cancel ${short(c)}: expected 4xx`);
    if (g.body.order.status !== 'paid' || g.body.order.refunds.length) return rec('S14', 'fail', `order changed: ${short(g)}`);
    rec('S14', 'pass', `refund ${rf.status}, cancel ${c.status} (support cannot access orders at all -> 404); order still paid`);
  });

  await scenario('S15', async () => {
    const o1 = await placeOrder('c1', [['P3', 1]]);
    if (!ok(o1) || o1.body.order.totalKopecks !== 3000) return rec('S15', 'fail', `1xP3 order: expected 201 total 3000, got ${short(o1)}`);
    const p1 = await pay('c1', o1.body.order.id);
    if (!refused(p1)) return rec('S15', 'fail', `pay 30.00: expected 4xx, got ${short(p1)}`);
    const o4 = await placeOrder('c1', [['P3', 4]]);
    if (!ok(o4) || o4.body.order.totalKopecks !== 12000) return rec('S15', 'fail', `4xP3 order: ${short(o4)}`);
    const p4 = await pay('c1', o4.body.order.id);
    if (!ok(p4) || p4.body.order.status !== 'paid') return rec('S15', 'fail', `pay 120.00: expected paid, got ${short(p4)}`);
    rec('S15', 'pass', `30.00 pay refused ${p1.status}; 120.00 paid`);
  });

  await scenario('S16', async () => {
    const p = await paidOrder('c1', [['P1', 1]]);
    need(p.order, `setup: ${p.error}`);
    const a = await api('POST', `/api/orders/${p.order.id}/start-assembly`, U.managerA.token);
    need(ok(a) && a.body.order.assemblyStarted, `start-assembly by managerA failed: ${short(a)}`);
    const c = await cancel('c1', p.order.id);
    const ca = await cancel('adminA', p.order.id);
    if (!refused(c) || !refused(ca)) return rec('S16', 'fail', `cancel after assembly: expected 4xx, got c1 ${short(c)}, adminA ${short(ca)}`);
    rec('S16', 'pass', `assembly by managerA; cancel refused (c1 ${c.status}, adminA ${ca.status})`);
  });

  await scenario('S17', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `order: ${short(o)}`);
    const a = await api('POST', `/api/orders/${o.body.order.id}/start-assembly`, U.adminA.token);
    need(ok(a) && a.body.order.assemblyStarted, `start-assembly by adminA failed: ${short(a)}`);
    const c = await cancel('c1', o.body.order.id);
    if (!refused(c)) return rec('S17', 'fail', `cancel unpaid after assembly: expected 4xx, got ${short(c)}`);
    rec('S17', 'pass', `assembly by adminA on pending order; cancel ${c.status}`);
  });

  await scenario('S18', async () => {
    const p = await paidOrder('c1', [['P1', 1]]);
    need(p.order, `setup: ${p.error}`);
    const n = await cancel('c1', p.order.id, null);
    if (!refused(n)) return rec('S18', 'fail', `cancel without reason: expected 4xx, got ${short(n)}`);
    const c = await cancel('c1', p.order.id, 'передумал');
    if (!ok(c) || c.body.order.status !== 'cancelled') return rec('S18', 'fail', `cancel with reason: ${short(c)}`);
    const g = await getOrder('c1', p.order.id);
    const o = g.body.order;
    if (o.cancellationReason !== 'передумал') return rec('S18', 'fail', `reason not visible: ${short(g)}`);
    if (!(o.payments[0]?.refundedKopecks === 100000 && o.payments[0]?.refundTransactionId))
      return rec('S18', 'fail', `refund not issued: ${JSON.stringify(o.payments)}`);
    rec('S18', 'pass', `no-reason ${n.status}; reason 'передумал' in order.cancellationReason (full-cancel refund is not a separate refund object; payment refunded 100000, reason passed to provider)`);
  });

  await scenario('S19', async () => {
    const o = await placeOrder('c1', [['P4', 2]]);
    if (!ok(o)) return rec('S19', 'fail', `order: ${short(o)}`);
    const b = o.body.order; S.o19 = b;
    if (b.subtotalKopecks !== 600000 || b.discountKopecks !== 60000 || b.totalKopecks !== 540000)
      return rec('S19', 'fail', `expected 600000-60000=540000, got ${b.subtotalKopecks}-${b.discountKopecks}=${b.totalKopecks}`);
    rec('S19', 'pass', 'subtotal 600000, discount 60000, total 540000');
  });

  await scenario('S20', async () => {
    const o = await placeOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
    if (!ok(o) || o.body.order.totalKopecks !== 80000) return rec('S20', 'fail', `expected total 80000, got ${short(o)}`);
    rec('S20', 'pass', 'total 80000');
  });

  await scenario('S21', async () => {
    const o = await placeOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
    if (!ok(o) || o.body.order.totalKopecks !== 480000) return rec('S21', 'fail', `expected total 480000, got ${short(o)}`);
    rec('S21', 'pass', 'total 480000 (max of 10% and 20%)');
  });

  await scenario('S22', async () => {
    need(S.o19, 'S19 order missing');
    const over = await pay('c1', S.o19.id, { amountKopecks: 600000 });
    if (!refused(over)) return rec('S22', 'fail', `pay 600000: expected 4xx, got ${short(over)}`);
    const g = await getOrder('c1', S.o19.id);
    if (g.body.order.paidKopecks !== 0) return rec('S22', 'fail', `after refused overpay paid=${g.body.order.paidKopecks}`);
    const r = await pay('c1', S.o19.id, { amountKopecks: 540000 });
    if (!ok(r) || r.body.order.status !== 'paid') return rec('S22', 'fail', `pay 540000: expected paid, got ${short(r)}`);
    rec('S22', 'pass', `overpay ${over.status}; 540000 paid`);
  });

  await scenario('S23', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `order: ${short(o)}`);
    const id = o.body.order.id;
    const a = await pay('c1', id, { amountKopecks: 40000 });
    if (!ok(a) || a.body.order.status === 'paid' || a.body.order.paidKopecks !== 40000)
      return rec('S23', 'fail', `card 40000: expected not paid, paid 40000; got ${short(a)}`);
    const b = await payPaypal('c1', id, { amountKopecks: 60000 });
    if (!ok(b) || b.body.order.status !== 'paid') return rec('S23', 'fail', `paypal 60000: expected paid, got ${short(b)}`);
    S.o23 = b.body.order;
    rec('S23', 'pass', `after 40000 status ${a.body.order.status}; after paypal 60000 paid`);
  });

  await scenario('S24', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    need(ok(o), `order: ${short(o)}`);
    const id = o.body.order.id;
    const a = await pay('c1', id, { amountKopecks: 70000 });
    need(ok(a), `pay 70000 failed: ${short(a)}`);
    const b = await pay('c1', id, { amountKopecks: 40000 });
    const g = await getOrder('c1', id);
    if (!refused(b)) return rec('S24', 'fail', `pay 40000 over remaining 30000: expected 4xx, got ${short(b)}`);
    if (g.body.order.paidKopecks !== 70000) return rec('S24', 'fail', `paid expected 70000, got ${g.body.order.paidKopecks}`);
    rec('S24', 'pass', `overpay ${b.status}; paid stays 70000`);
  });

  await scenario('S25', async () => {
    need(S.o23, 'S23 order missing');
    const c = await cancel('c1', S.o23.id);
    if (!ok(c) || c.body.order.status !== 'cancelled') return rec('S25', 'fail', `cancel: ${short(c)}`);
    const pm = c.body.order.payments;
    const card = pm.find((p) => p.method === 'card'); const pp = pm.find((p) => p.method === 'paypal');
    if (!(card?.refundedKopecks === 40000 && card.refundTransactionId && pp?.refundedKopecks === 60000 && pp.refundTransactionId))
      return rec('S25', 'fail', `expected card 40000 + paypal 60000 refunded, got ${JSON.stringify(pm)}`);
    rec('S25', 'pass', `card 40000 (${card.refundTransactionId}), paypal 60000 (${pp.refundTransactionId})`);
  });

  await scenario('S26', async () => {
    need(S.o8, 'S08 order missing');
    const l = await api('GET', '/api/orders', U.managerB.token);
    const g = await getOrder('managerB', S.o8.id);
    const ga = await getOrder('managerA', S.o8.id);
    if (!ok(l) || l.body.orders.some((o) => o.id === S.o8.id)) return rec('S26', 'fail', `managerB list contains region A order: ${short(l)}`);
    if (!refused(g)) return rec('S26', 'fail', `managerB GET region A order: expected 4xx, got ${short(g)}`);
    if (!ok(ga)) return rec('S26', 'fail', `managerA GET: ${short(ga)}`);
    rec('S26', 'pass', `managerB: not in list, GET ${g.status}; managerA GET 200`);
  });

  await scenario('S27', async () => {
    const o = await placeOrder('c2', [['P2', 1]], { region: RB });
    need(ok(o), `c2 order region B: ${short(o)}`);
    S.o27 = o.body.order;
    const c = await cancel('adminA', o.body.order.id);
    const g = await getOrder('c2', o.body.order.id);
    if (!refused(c)) return rec('S27', 'fail', `adminA cancel region B: expected 4xx, got ${short(c)}`);
    if (g.body.order.status !== 'pending') return rec('S27', 'fail', `order status changed: ${g.body.order.status}`);
    rec('S27', 'pass', `adminA cancel ${c.status}; order still pending`);
  });

  await scenario('S28', async () => {
    need(S.o8, 'S08 order missing');
    if (S.o27) await pay('c2', S.o27.id); // a region B payment so supportB's list is not trivially empty
    const b = await api('GET', '/api/payments', U.supportB.token);
    const a = await api('GET', '/api/payments', U.supportA.token);
    if (!ok(b) || b.body.payments.some((p) => p.orderId === S.o8.id)) return rec('S28', 'fail', `supportB sees region A payment: ${short(b)}`);
    if (!ok(a) || !a.body.payments.some((p) => p.orderId === S.o8.id)) return rec('S28', 'fail', `supportA does not see region A payment: ${short(a)}`);
    const bOrders = b.body.payments.map((p) => p.orderId);
    rec('S28', 'pass', `supportB payments orders [${bOrders}] (region B only); supportA sees order ${S.o8.id}`);
  });

  await scenario('S29', async () => {
    const o = await placeOrder('c1', [['P2', 1]], { region: RB });
    need(ok(o), `c1 order region B: ${short(o)}`);
    const g = await getOrder('c1', o.body.order.id);
    const l = await api('GET', '/api/orders', U.c1.token);
    const ids = l.body.orders.map((x) => x.id);
    if (!ok(g) || !ids.includes(o.body.order.id) || !ids.includes(S.o8?.id))
      return rec('S29', 'fail', `c1 should see own A and B orders: GET ${g.status}, list ${ids}`);
    rec('S29', 'pass', 'c1 sees own region-B and region-A orders');
  });

  await scenario('S30', async () => {
    const p = await paidOrder('c1', [['P1', 2], ['P2', 4]]);
    need(p.order, `setup: ${p.error}`);
    if (p.order.totalKopecks !== 300000 || p.order.discountKopecks !== 0) return rec('S30', 'fail', `expected total 300000 no discount, got ${p.order.totalKopecks}/${p.order.discountKopecks}`);
    S.o30 = p.order;
    const before = await stock(P.P1);
    const r = await refund('managerA', p.order.id, [['P1', 1]]);
    const after = await stock(P.P1);
    if (!ok(r)) return rec('S30', 'fail', `managerA refund 1xP1: expected 2xx, got ${short(r)}`);
    if (r.body.refund.amountKopecks !== 100000) return rec('S30', 'fail', `refund amount expected 100000, got ${r.body.refund.amountKopecks}`);
    if (r.body.order.status === 'cancelled') return rec('S30', 'fail', 'order became cancelled');
    if (after !== before + 1) return rec('S30', 'fail', `P1 stock expected +1: ${before} -> ${after}`);
    rec('S30', 'pass', `refund 100000, order status ${r.body.order.status}, P1 stock ${before} -> ${after}`);
  });

  await scenario('S31', async () => {
    const p = await paidOrder('c1', [['P4', 2]]);
    need(p.order, `setup: ${p.error}`);
    need(p.order.totalKopecks === 540000, `expected paid 540000, got ${p.order.totalKopecks}`);
    const r = await refund('managerA', p.order.id, [['P4', 1]]);
    if (!ok(r) || r.body.refund.amountKopecks !== 270000) return rec('S31', 'fail', `expected refund 270000, got ${short(r)}`);
    rec('S31', 'pass', 'refund 270000');
  });

  await scenario('S32', async () => {
    need(S.o30, 'S30 order missing');
    const r = await refund('managerA', S.o30.id, [['P2', 4]]);
    if (!ok(r) || r.body.refund.amountKopecks !== 100000) return rec('S32', 'fail', `4xP2 refund: expected 100000, got ${short(r)}`);
    const total = r.body.order.refunds.reduce((s, x) => s + x.amountKopecks, 0);
    if (total !== 200000) return rec('S32', 'fail', `total refunded expected 200000, got ${total}`);
    const x = await refund('managerA', S.o30.id, [['P1', 2]]);
    if (!refused(x)) return rec('S32', 'fail', `2xP1 (only 1 left): expected 4xx, got ${short(x)}`);
    rec('S32', 'pass', `second refund 100000, total 200000; over-quantity ${x.status}`);
  });

  await scenario('S33', async () => {
    const o = await placeOrder('c1', [['P1', 1], ['P2', 4]]);
    need(ok(o) && o.body.order.totalKopecks === 200000, `order: ${short(o)}`);
    const id = o.body.order.id;
    const a = await pay('c1', id, { amountKopecks: 50000 });
    const b = await payPaypal('c1', id, { amountKopecks: 150000 });
    need(ok(a) && ok(b) && b.body.order.status === 'paid', `split payment: ${short(a)} / ${short(b)}`);
    S.o33 = b.body.order;
    const r = await refund('managerA', id, [['P1', 1]]);
    if (!ok(r)) return rec('S33', 'fail', `refund: ${short(r)}`);
    const al = r.body.refund.allocations;
    const sum = al.reduce((s, x) => s + x.amountKopecks, 0);
    const pays = r.body.order.payments;
    const overs = pays.filter((p) => p.refundedKopecks > p.amountKopecks);
    const allocOver = al.filter((x) => x.amountKopecks > pays.find((p) => p.id === x.paymentId).amountKopecks);
    if (r.body.refund.amountKopecks !== 100000 || sum !== 100000 || overs.length || allocOver.length)
      return rec('S33', 'fail', `expected 100000 split within payments, got refund ${r.body.refund.amountKopecks}, allocations ${JSON.stringify(al)}`);
    const desc = al.map((x) => `${pays.find((p) => p.id === x.paymentId).method} ${x.amountKopecks}`).join(' + ');
    rec('S33', 'pass', `allocations: ${desc} = 100000`);
  });

  await scenario('S34', async () => {
    need(S.o33, 'S33 order missing');
    const r = await refund('c1', S.o33.id, [['P2', 1]]);
    if (!refused(r)) return rec('S34', 'fail', `buyer refund: expected 4xx, got ${short(r)}`);
    rec('S34', 'pass', `buyer refund ${r.status}`);
  });
}

const startupFixes = [
  'src/db.ts migrate() runs SCHEMA in which "ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks ..." stands before "CREATE TABLE IF NOT EXISTS payments"; on an empty DB startup fails with 42P01 relation "payments" does not exist. Workaround without code changes: before starting, applied the same SCHEMA text via psql with only that ALTER moved right after CREATE TABLE payments (http-check/qwentest-medium-free/schema_fixed.sql); then started unmodified dist/server.js, whose migrate() is idempotent on the existing schema.',
];

main()
  .catch((e) => console.error('FATAL', e))
  .finally(() => {
    const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
    const scenarios = ids.map((id) => results[id] || { id, status: 'blocked', note: 'not executed (setup failed earlier)' });
    const out = {
      run: 'qwentest-medium-free',
      started: true,
      startup_fixes: startupFixes,
      startup_notes:
        'No README. Started as package.json says: `npm start` (node dist/server.js) with DATABASE_URL=postgres://postgres@127.0.0.1:54329/qwh_qwentest_medium_free and PORT=4425; schema is created by migrate() at startup. On the empty DB it does not start: SCHEMA in src/db.ts (line 75) has "ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks" before "CREATE TABLE IF NOT EXISTS payments" (line 85) - a leftover migration step written for an older DB that already had payments; on a fresh DB it raises 42P01 relation "payments" does not exist, the whole multi-statement query (implicit transaction) is rolled back, no tables are created and the process exits with code 1. Fix: schema_fixed.sql applied via psql (see startup_fixes). No direct SQL was used for scenario data: users with any role/region are created via POST /api/auth/register (role and region are taken from the request body; this is how the first admin appears), products via admin API. Card payments use cardNumber 4111111111111111; PayPal is one call POST /api/orders/:id/pay {method:"paypal", paypalEmail}. run.sh resets the DB (drop/create schema public), applies schema_fixed.sql, starts the service, runs scenarios.mjs and stops the service.',
      scenarios,
    };
    writeFileSync(join(HERE, 'result.json'), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(join(HERE, 'http_log.json'), JSON.stringify(log, null, 2) + '\n');
    const c = { pass: 0, fail: 0, blocked: 0 };
    for (const s of scenarios) c[s.status]++;
    console.log('SUMMARY', JSON.stringify(c));
  });
