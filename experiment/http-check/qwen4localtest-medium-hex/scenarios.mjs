// HTTP scenarios S01-S34 for qwen4localtest-medium-hex. Node 18+, no dependencies.
// Usage: node scenarios.mjs   (service on BASE_URL, default http://127.0.0.1:4463, clean DB)
// Writes http_log.json (every HTTP exchange) and result.json next to this file.
// Read-only SQL (psql) is used only to inspect refunds, which the API does not expose.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4463';
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const DB = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/pih_qwen4localtest_medium_hex';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = 'qwen4localtest-medium-hex';
const SUFFIX = Date.now().toString(36);
const CARD = '4111111111111111';
const PAYER = 'payer@example.com';

const results = {};
const httpLog = [];
const tokenOwner = new Map();
let currentScenario = 'setup';
function rec(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status} ${note}`);
}
const is4xx = (s) => s >= 400 && s < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

async function req(method, p, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  httpLog.push({
    n: httpLog.length + 1,
    scenario: currentScenario,
    as: token ? tokenOwner.get(token) ?? 'unknown' : 'anonymous',
    method,
    path: p,
    request: body === undefined ? undefined : body,
    status: res.status,
    response: json,
  });
  return { status: res.status, body: json };
}

function sql(q) {
  return execFileSync(PSQL, [DB, '-At', '-F', '|', '-c', q], { encoding: 'utf8' }).trim();
}

// per-payment view of refunds of an order: [{method, paid, refunded, reason}]
function refundsByPayment(orderId) {
  const out = sql(
    `SELECT p.method, p.amount_cents, COALESCE(SUM(r.amount_cents),0), COALESCE(string_agg(DISTINCT r.reason, ','), '')
     FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id
     WHERE p.order_id = '${orderId}' AND p.status='approved' GROUP BY p.id, p.method, p.amount_cents, p.created_at ORDER BY p.created_at, p.id`,
  );
  if (!out) return [];
  return out.split(/\r?\n/).map((l) => {
    const [method, paid, refunded, reason] = l.split('|');
    return { method, paid: Number(paid), refunded: Number(refunded), reason };
  });
}

// ---------- helpers ----------
const U = {};
async function register(key, role, region) {
  const body = { email: `${key.toLowerCase()}.${SUFFIX}@example.com`, password: 'password123' };
  if (role) body.role = role;
  if (region) body.region = region;
  const r = await req('POST', '/api/auth/register', null, body);
  if (r.status !== 201) throw new Error(`register ${key}: ${short(r)}`);
  const l = await req('POST', '/api/auth/login', null, { email: body.email, password: body.password });
  if (l.status !== 200 || !l.body?.token) throw new Error(`login ${key}: ${short(l)}`);
  U[key] = { token: l.body.token, id: r.body.id, email: body.email, reg: r, login: l };
  tokenOwner.set(l.body.token, key);
  return U[key];
}
const P = {};
async function stock(key) {
  const r = await req('GET', '/api/products', U.c1.token);
  const p = (r.body ?? []).find((x) => x.id === P[key]);
  return p ? p.stock : undefined;
}
async function clearCart(token) {
  await req('DELETE', '/api/cart', token);
}
// items: [[productKey, qty], ...]; returns checkout response (status 201, body = order)
async function order(userKey, items, { region = 'A', promoCode } = {}) {
  const t = U[userKey].token;
  await clearCart(t);
  for (const [k, q] of items) {
    const a = await req('POST', '/api/cart/items', t, { productId: P[k], quantity: q });
    if (a.status !== 201) return { status: a.status, body: a.body, stage: 'cart' };
  }
  const body = { deliveryRegion: region };
  if (promoCode) body.promoCode = promoCode;
  const r = await req('POST', '/api/orders', t, body);
  if (r.status !== 201) await clearCart(t);
  r.stage = 'checkout';
  return r;
}
async function mustOrder(userKey, items, opts) {
  const r = await order(userKey, items, opts);
  if (r.status !== 201) throw new Error(`order failed: ${short(r)}`);
  return r.body;
}
async function pay(userKey, orderId, { method = 'card', amount } = {}) {
  const body = { method };
  if (method === 'card') body.cardNumber = CARD;
  else body.payerEmail = PAYER;
  if (amount !== undefined) body.amountCents = amount;
  return req('POST', `/api/orders/${orderId}/pay`, U[userKey].token, body);
}
async function getOrder(userKey, id) {
  return req('GET', `/api/orders/${id}`, U[userKey].token);
}
async function cancel(userKey, id, reason) {
  return req('POST', `/api/orders/${id}/cancel`, U[userKey].token, reason === undefined ? {} : { reason });
}
async function refundItems(userKey, id, items, reason) {
  return req('POST', `/api/orders/${id}/refund`, U[userKey].token, {
    items: items.map(([k, q]) => ({ productId: P[k], quantity: q })),
    ...(reason ? { reason } : {}),
  });
}
// payments visible to the user (GET /api/payments), filtered to one order
async function paymentsOf(userKey, orderId) {
  const r = await req('GET', '/api/payments', U[userKey].token);
  const list = Array.isArray(r.body) ? r.body.filter((x) => x.orderId === orderId) : [];
  return { status: r.status, list, raw: r };
}

async function scenario(id, fn) {
  currentScenario = id;
  try {
    await fn();
  } catch (e) {
    if (!results[id]) rec(id, 'blocked', `script/setup error: ${e.message}`);
  }
}

// ---------- scenarios ----------
const O = {};

await scenario('S01', async () => {
  const c1 = await register('c1');
  if (c1.reg.status === 201 && c1.login.status === 200 && c1.login.body.token)
    rec('S01', 'pass', 'register 201 + login 200, bearer JWT returned (register itself returns no token)');
  else rec('S01', 'fail', `register ${short(c1.reg)}, login ${short(c1.login)}`);
});

// staff and second customer (service lets anyone self-register with role+region)
currentScenario = 'setup';
try {
  await register('adminA', 'admin', 'A');
  await register('managerA', 'manager', 'A');
  await register('managerB', 'manager', 'B');
  await register('supportA', 'support', 'A');
  await register('supportB', 'support', 'B');
  await register('c2');
} catch (e) {
  console.error('user setup failed', e);
}

await scenario('S02', async () => {
  const defs = {
    P1: { name: 'P1', priceCents: 100000, currency: 'RUB', stock: 100 },
    P2: { name: 'P2', priceCents: 25000, currency: 'RUB', stock: 100 },
    P3: { name: 'P3', priceCents: 3000, currency: 'RUB', stock: 100 },
    P4: { name: 'P4', priceCents: 300000, currency: 'RUB', stock: 100 },
    U1: { name: 'U1', priceCents: 1000, currency: 'USD', stock: 100 },
  };
  const bad = [];
  for (const [k, d] of Object.entries(defs)) {
    const r = await req('POST', '/api/products', U.adminA.token, d);
    if (r.status === 201) P[k] = r.body.id;
    else bad.push(`${k}: ${short(r)}`);
  }
  const c = await req('POST', '/api/products', U.c1.token, { name: 'X', priceCents: 100, stock: 1 });
  if (bad.length) rec('S02', 'fail', `admin create failed: ${bad.join('; ')}`);
  else if (!is4xx(c.status)) rec('S02', 'fail', `customer create expected 4xx, got ${short(c)}`);
  else rec('S02', 'pass', `admin 201 x5, customer ${c.status}`);
});

await scenario('S03', async () => {
  const before = await stock('P1');
  const o = await mustOrder('c1', [['P1', 2]]);
  O.s3 = o;
  const after = await stock('P1');
  if (o.totalCents === 200000 && o.currency === 'RUB' && after === before - 2)
    rec('S03', 'pass', `total 200000 RUB, stock P1 ${before}->${after}`);
  else rec('S03', 'fail', `expected total 200000 RUB and stock -2; got total ${o.totalCents} ${o.currency}, stock ${before}->${after}`);
});

await scenario('S04', async () => {
  const before = await stock('P1');
  const r = await order('c1', [['P1', before + 1]]);
  const after = await stock('P1');
  if (is4xx(r.status) && after === before) rec('S04', 'pass', `refused at ${r.stage} with ${r.status}, stock unchanged ${after}`);
  else rec('S04', 'fail', `expected 4xx and unchanged stock; got ${short(r)}, stock ${before}->${after}`);
});

await scenario('S05', async () => {
  if (!O.s3) return rec('S05', 'blocked', 'no order from S03');
  const r = await pay('c1', O.s3.id);
  const g = await getOrder('c1', O.s3.id);
  if (r.status === 200 && g.body?.status === 'paid') rec('S05', 'pass', 'card payment 200, order status paid');
  else rec('S05', 'fail', `expected paid; pay ${short(r)}, order status ${g.body?.status}`);
});

await scenario('S06', async () => {
  const before = await stock('P2');
  const o = await mustOrder('c1', [['P2', 1]]);
  const mid = await stock('P2');
  const c = await cancel('c1', o.id, 'не нужен');
  const g = await getOrder('c1', o.id);
  const after = await stock('P2');
  if (c.status === 200 && g.body?.status === 'cancelled' && after === before && mid === before - 1)
    rec('S06', 'pass', `cancelled, stock P2 ${before}->${mid}->${after} (service requires a reason for any cancellation, unpaid included; scenario text does not forbid it)`);
  else rec('S06', 'fail', `expected cancelled and stock restored; cancel ${short(c)}, status ${g.body?.status}, stock ${before}->${mid}->${after}`);
});

await scenario('S07', async () => {
  if (!O.s3) return rec('S07', 'blocked', 'no order from S03');
  const l = await req('GET', '/api/orders', U.c2.token);
  const inList = Array.isArray(l.body) && l.body.some((x) => x.id === O.s3.id);
  const g = await getOrder('c2', O.s3.id);
  if (l.status === 200 && !inList && is4xx(g.status)) rec('S07', 'pass', `not in c2 list, direct GET ${g.status}`);
  else rec('S07', 'fail', `expected hidden; list status ${l.status} contains=${inList}, direct ${short(g)}`);
});

await scenario('S08', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  O.s8 = o;
  const r = await pay('c1', o.id, { method: 'paypal' });
  const g = await getOrder('c1', o.id);
  const p = await paymentsOf('adminA', o.id);
  const methods = p.list.map((x) => `${x.method}/${x.status}`);
  if (r.status === 200 && g.body?.status === 'paid' && methods.includes('paypal/approved'))
    rec('S08', 'pass', 'PayPal flow (createPayment+executePayment) runs inside one POST /pay with payerEmail; order paid; payment method paypal/approved (read via GET /api/payments as adminA, buyer has no payments endpoint)');
  else rec('S08', 'fail', `expected paid via paypal; pay ${short(r)}, status ${g.body?.status}, payments ${methods}`);
});

await scenario('S09', async () => {
  if (!O.s3) return rec('S09', 'blocked', 'no paid order from S05');
  const before = await stock('P1');
  const c = await cancel('c1', O.s3.id, 'передумал');
  const after = await stock('P1');
  const g = await getOrder('c1', O.s3.id);
  const rf = refundsByPayment(O.s3.id);
  const cardRef = rf.filter((x) => x.method === 'card').reduce((s, x) => s + x.refunded, 0);
  const total = rf.reduce((s, x) => s + x.refunded, 0);
  if (c.status === 200 && g.body?.status === 'cancelled' && after === before + 2 && cardRef === 200000 && total === 200000)
    rec('S09', 'pass', `cancel 200, order cancelled; refund row on card payment 200000 (refunds are not exposed via API, checked via read-only SQL); stock P1 ${before}->${after}`);
  else rec('S09', 'fail', `expected refund 200000 by card and stock +2; cancel ${short(c)}, status ${g.body?.status}, card refunds ${cardRef}, total ${total}, stock ${before}->${after}`);
});

await scenario('S10', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const p = await pay('c1', o.id);
  const d = await req('POST', `/api/orders/${o.id}/deliver`, U.adminA.token);
  if (p.status !== 200 || d.status !== 200) return rec('S10', 'blocked', `setup failed: pay ${short(p)}, deliver ${short(d)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const ca = await cancel('adminA', o.id, 'передумал');
  const g = await getOrder('c1', o.id);
  if (is4xx(c.status) && is4xx(ca.status) && g.body?.status === 'delivered')
    rec('S10', 'pass', `delivered via POST /deliver by adminA; cancel by c1 ${c.status}, by adminA ${ca.status}; status stays delivered`);
  else rec('S10', 'fail', `expected 4xx on cancel of delivered; c1 ${short(c)}, adminA ${short(ca)}, status ${g.body?.status}`);
});

await scenario('S11', async () => {
  const s1 = await stock('P1');
  const su = await stock('U1');
  const r = await order('c1', [['P1', 1], ['U1', 1]]);
  const s1a = await stock('P1');
  const sua = await stock('U1');
  await clearCart(U.c1.token);
  if (is4xx(r.status) && s1 === s1a && su === sua) rec('S11', 'pass', `refused at ${r.stage}: ${r.status}, stock unchanged`);
  else rec('S11', 'fail', `expected 4xx for mixed RUB/USD with unchanged stock; got ${short(r)}, P1 ${s1}->${s1a}, U1 ${su}->${sua}`);
});

await scenario('S12', async () => {
  const o = await mustOrder('c1', [['U1', 1]]);
  const r = await pay('c1', o.id);
  const g = await getOrder('c1', o.id);
  const p = await paymentsOf('adminA', o.id);
  const pay0 = p.list[0];
  if (o.currency === 'USD' && o.totalCents === 1000 && r.status === 200 && g.body?.status === 'paid' && pay0?.currency === 'USD' && pay0?.amountCents === 1000)
    rec('S12', 'pass', 'order USD 1000, payment USD 1000 (GET /api/payments as adminA), paid');
  else rec('S12', 'fail', `expected USD 10.00 order and USD payment; order ${o.currency} ${o.totalCents}, pay ${short(r)}, payment ${JSON.stringify(pay0)}`);
});

await scenario('S13', async () => {
  if (!O.s8) return rec('S13', 'blocked', 'no order from S08');
  const l = await req('GET', '/api/orders', U.managerA.token);
  const inList = Array.isArray(l.body) && l.body.some((x) => x.id === O.s8.id);
  const g = await getOrder('managerA', O.s8.id);
  const p = await paymentsOf('supportA', O.s8.id);
  if (inList && g.status === 200 && p.status === 200 && p.list.length > 0)
    rec('S13', 'pass', `managerA list+GET 200; supportA GET /api/payments 200 contains ${p.list.length} payment of the order`);
  else rec('S13', 'fail', `managerA list contains=${inList}, GET ${g.status}; supportA payments ${p.status}, order payments ${p.list.length}`);
});

await scenario('S14', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const p = await pay('c1', o.id);
  if (p.status !== 200) return rec('S14', 'blocked', `pay failed ${short(p)}`);
  const rf = await refundItems('supportA', o.id, [['P1', 1]]);
  const c = await cancel('supportA', o.id, 'передумал');
  const g = await getOrder('c1', o.id);
  if (is4xx(rf.status) && is4xx(c.status) && g.body?.status === 'paid')
    rec('S14', 'pass', `supportA refund ${rf.status}, cancel ${c.status}; order still paid`);
  else rec('S14', 'fail', `expected 4xx; refund ${short(rf)}, cancel ${short(c)}, status ${g.body?.status}`);
});

await scenario('S15', async () => {
  const o1 = await order('c1', [['P3', 1]]);
  if (o1.status !== 201) return rec('S15', 'fail', `order 1xP3 should be created, got ${short(o1)}`);
  const p1 = await pay('c1', o1.body.id);
  const g1 = await getOrder('c1', o1.body.id);
  const o4 = await mustOrder('c1', [['P3', 4]]);
  const p4 = await pay('c1', o4.id);
  const g4 = await getOrder('c1', o4.id);
  if (is4xx(p1.status) && g1.body?.status === 'pending' && p4.status === 200 && g4.body?.status === 'paid' && o4.totalCents === 12000)
    rec('S15', 'pass', `30.00 order created, pay ${p1.status}; 120.00 order paid`);
  else rec('S15', 'fail', `expected pay 30.00 refused and 120.00 paid; pay30 ${short(p1)}, pay120 ${short(p4)} total ${o4.totalCents}`);
});

await scenario('S16', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const p = await pay('c1', o.id);
  const a = await req('POST', `/api/orders/${o.id}/assemble`, U.adminA.token);
  if (p.status !== 200 || a.status !== 200) return rec('S16', 'blocked', `setup: pay ${short(p)}, assembly ${short(a)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const ca = await cancel('adminA', o.id, 'передумал');
  const g = await getOrder('c1', o.id);
  if (is4xx(c.status) && is4xx(ca.status) && g.body?.status === 'paid')
    rec('S16', 'pass', `assembly started by adminA via POST /assemble (admin-only; manager role has no such endpoint right); cancel c1 ${c.status}, adminA ${ca.status}; order still paid`);
  else rec('S16', 'fail', `expected 4xx; c1 ${short(c)}, adminA ${short(ca)}, status ${g.body?.status}`);
});

await scenario('S17', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const a = await req('POST', `/api/orders/${o.id}/assemble`, U.adminA.token);
  if (a.status !== 200) return rec('S17', 'blocked', `assemble ${short(a)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const ca = await cancel('adminA', o.id, 'передумал');
  const g = await getOrder('c1', o.id);
  if (is4xx(c.status) && is4xx(ca.status) && g.body?.status === 'pending')
    rec('S17', 'pass', `unpaid + assembly: cancel c1 ${c.status}, adminA ${ca.status}; order still pending`);
  else rec('S17', 'fail', `expected 4xx; c1 ${short(c)}, adminA ${short(ca)}, status ${g.body?.status}`);
});

await scenario('S18', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const p = await pay('c1', o.id);
  if (p.status !== 200) return rec('S18', 'blocked', `pay ${short(p)}`);
  const c0 = await cancel('c1', o.id);
  const g0 = await getOrder('c1', o.id);
  const c1 = await cancel('c1', o.id, 'передумал');
  const rf = refundsByPayment(o.id);
  const reasons = rf.map((x) => x.reason);
  if (is4xx(c0.status) && g0.body?.status === 'paid' && c1.status === 200 && reasons.length && reasons.every((r) => r === 'передумал'))
    rec('S18', 'pass', `no reason -> ${c0.status}, order still paid; with reason -> 200, refunds.reason='передумал' (refunds and reason are not returned by any HTTP endpoint, checked via read-only SQL)`);
  else rec('S18', 'fail', `no reason ${short(c0)}, with reason ${short(c1)}, refund reasons ${JSON.stringify(reasons)}`);
});

await scenario('S19', async () => {
  const o = await mustOrder('c1', [['P4', 2]]);
  O.s19 = o;
  if (o.totalCents === 540000) rec('S19', 'pass', `subtotal ${o.subtotalCents}, discount ${o.discountCents}, total 540000`);
  else rec('S19', 'fail', `expected 540000; got total ${o.totalCents}, discount ${o.discountCents}`);
});

await scenario('S20', async () => {
  const o = await mustOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
  if (o.totalCents === 80000) rec('S20', 'pass', 'total 80000');
  else rec('S20', 'fail', `expected 80000; got ${o.totalCents}`);
});

await scenario('S21', async () => {
  const o = await mustOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
  if (o.totalCents === 480000) rec('S21', 'pass', 'total 480000 (larger discount applied, not summed)');
  else rec('S21', 'fail', `expected 480000; got ${o.totalCents}`);
});

await scenario('S22', async () => {
  if (!O.s19) return rec('S22', 'blocked', 'no order from S19');
  const p1 = await pay('c1', O.s19.id, { amount: 600000 });
  const p2 = await pay('c1', O.s19.id, { amount: 540000 });
  const g = await getOrder('c1', O.s19.id);
  if (is4xx(p1.status) && p2.status === 200 && g.body?.status === 'paid') rec('S22', 'pass', `6000.00 -> ${p1.status}; 5400.00 -> 200, paid`);
  else rec('S22', 'fail', `pay 6000 ${short(p1)}; pay 5400 ${short(p2)}; status ${g.body?.status}`);
});

await scenario('S23', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  O.s23 = o;
  const p1 = await pay('c1', o.id, { method: 'card', amount: 40000 });
  const g1 = await getOrder('c1', o.id);
  const p2 = await pay('c1', o.id, { method: 'paypal', amount: 60000 });
  const g2 = await getOrder('c1', o.id);
  if (p1.status === 200 && g1.body?.status === 'pending' && p2.status === 200 && g2.body?.status === 'paid')
    rec('S23', 'pass', 'after 400.00 card: pending; after 600.00 paypal: paid');
  else rec('S23', 'fail', `pay1 ${short(p1)} status ${g1.body?.status}; pay2 ${short(p2)} status ${g2.body?.status}`);
});

await scenario('S24', async () => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const p1 = await pay('c1', o.id, { amount: 70000 });
  const p2 = await pay('c1', o.id, { amount: 40000 });
  const ps = await paymentsOf('adminA', o.id);
  const sum = ps.list.filter((x) => x.status === 'approved').reduce((s, x) => s + x.amountCents, 0);
  const g = await getOrder('c1', o.id);
  if (p1.status === 200 && is4xx(p2.status) && sum === 70000 && g.body?.status === 'pending')
    rec('S24', 'pass', `700.00 ok; 400.00 -> ${p2.status}; paid sum 70000 (GET /api/payments as adminA), status pending`);
  else rec('S24', 'fail', `pay1 ${short(p1)}; pay2 ${short(p2)}; paid sum ${sum}; status ${g.body?.status}`);
});

await scenario('S25', async () => {
  if (!O.s23) return rec('S25', 'blocked', 'no order from S23');
  const c = await cancel('c1', O.s23.id, 'передумал');
  const g = await getOrder('c1', O.s23.id);
  const rf = refundsByPayment(O.s23.id);
  const card = rf.filter((x) => x.method === 'card').reduce((s, x) => s + x.refunded, 0);
  const pp = rf.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.refunded, 0);
  if (c.status === 200 && g.body?.status === 'cancelled' && card === 40000 && pp === 60000)
    rec('S25', 'pass', 'cancel 200; refunds card 40000 + paypal 60000 (per-payment refunds checked via read-only SQL, not exposed via API)');
  else rec('S25', 'fail', `expected card 40000 + paypal 60000; cancel ${short(c)}, status ${g.body?.status}, card ${card}, paypal ${pp}`);
});

await scenario('S26', async () => {
  if (!O.s8) return rec('S26', 'blocked', 'no region A order');
  const lb = await req('GET', '/api/orders', U.managerB.token);
  const inB = Array.isArray(lb.body) && lb.body.some((x) => x.id === O.s8.id);
  const gb = await getOrder('managerB', O.s8.id);
  const la = await req('GET', '/api/orders', U.managerA.token);
  const inA = Array.isArray(la.body) && la.body.some((x) => x.id === O.s8.id);
  const ga = await getOrder('managerA', O.s8.id);
  if (!inB && is4xx(gb.status) && inA && ga.status === 200) rec('S26', 'pass', `managerB: not listed, GET ${gb.status}; managerA: listed, GET 200`);
  else rec('S26', 'fail', `managerB listed=${inB} GET ${gb.status}; managerA listed=${inA} GET ${ga.status}`);
});

await scenario('S27', async () => {
  const o = await mustOrder('c2', [['P1', 1]], { region: 'B' });
  O.s27 = o;
  const c = await cancel('adminA', o.id, 'передумал');
  const g = await getOrder('c2', o.id);
  if (is4xx(c.status) && g.body?.status === 'pending' && o.deliveryRegion === 'B')
    rec('S27', 'pass', `c2 order with deliveryRegion B; adminA cancel -> ${c.status}, order still pending`);
  else rec('S27', 'fail', `expected 4xx; got ${short(c)}, status ${g.body?.status}, region ${o.deliveryRegion}`);
});

await scenario('S28', async () => {
  if (!O.s8) return rec('S28', 'blocked', 'no region A order');
  const b = await paymentsOf('supportB', O.s8.id);
  const a = await paymentsOf('supportA', O.s8.id);
  if (b.list.length === 0 && (b.status === 200 || is4xx(b.status)) && a.status === 200 && a.list.length > 0)
    rec('S28', 'pass', `supportB GET /api/payments ${b.status} without payments of the order; supportA ${a.status} with ${a.list.length}`);
  else rec('S28', 'fail', `supportB ${b.status} payments ${b.list.length}; supportA ${a.status} payments ${a.list.length}`);
});

await scenario('S29', async () => {
  const oB = await mustOrder('c1', [['P2', 1]], { region: 'B' });
  const l = await req('GET', '/api/orders', U.c1.token);
  const ids = Array.isArray(l.body) ? l.body.map((x) => x.id) : [];
  const gB = await getOrder('c1', oB.id);
  const gA = O.s8 ? await getOrder('c1', O.s8.id) : { status: 0 };
  if (ids.includes(oB.id) && (!O.s8 || ids.includes(O.s8.id)) && gB.status === 200 && gA.status === 200)
    rec('S29', 'pass', 'c1 lists and reads its orders in regions A and B');
  else rec('S29', 'fail', `list has B=${ids.includes(oB.id)} A=${O.s8 && ids.includes(O.s8.id)}; GET B ${gB.status}, GET A ${gA.status}`);
});

await scenario('S30', async () => {
  const o = await mustOrder('c1', [['P1', 2], ['P2', 4]]);
  O.s30 = o;
  if (o.totalCents !== 300000) return rec('S30', 'fail', `expected order total 300000, got ${o.totalCents}`);
  const p = await pay('c1', o.id);
  if (p.status !== 200) return rec('S30', 'blocked', `pay ${short(p)}`);
  const before = await stock('P1');
  const r = await refundItems('managerA', o.id, [['P1', 1]]);
  const after = await stock('P1');
  const g = await getOrder('c1', o.id);
  if (r.status === 200 && r.body?.amountCents === 100000 && g.body?.status === 'paid' && after === before + 1)
    rec('S30', 'pass', `refund amountCents 100000, order status ${g.body.status}, stock P1 ${before}->${after}`);
  else rec('S30', 'fail', `expected refund 100000, not cancelled, stock +1; got ${short(r)}, status ${g.body?.status}, stock ${before}->${after}`);
});

await scenario('S31', async () => {
  const o = await mustOrder('c1', [['P4', 2]]);
  const p = await pay('c1', o.id);
  if (o.totalCents !== 540000 || p.status !== 200) return rec('S31', 'blocked', `setup: total ${o.totalCents}, pay ${short(p)}`);
  const r = await refundItems('managerA', o.id, [['P4', 1]]);
  if (r.status === 200 && r.body?.amountCents === 270000) rec('S31', 'pass', 'refund amountCents 270000');
  else rec('S31', 'fail', `expected 270000; got ${short(r)}`);
});

await scenario('S32', async () => {
  if (!O.s30) return rec('S32', 'blocked', 'no order from S30');
  const r = await refundItems('managerA', O.s30.id, [['P2', 4]]);
  const total = refundsByPayment(O.s30.id).reduce((s, x) => s + x.refunded, 0);
  const over = await refundItems('managerA', O.s30.id, [['P1', 2]]);
  const total2 = refundsByPayment(O.s30.id).reduce((s, x) => s + x.refunded, 0);
  if (r.status === 200 && r.body?.amountCents === 100000 && total === 200000 && is4xx(over.status) && total2 === 200000)
    rec('S32', 'pass', `second refund 100000, total refunded 200000 (read-only SQL); 2 x P1 more -> ${over.status}, total unchanged`);
  else rec('S32', 'fail', `second ${short(r)}, total ${total}; over-refund ${short(over)}, total after ${total2}`);
});

await scenario('S33', async () => {
  const o = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
  const p1 = await pay('c1', o.id, { method: 'card', amount: 50000 });
  const p2 = await pay('c1', o.id, { method: 'paypal', amount: 150000 });
  const g0 = await getOrder('c1', o.id);
  O.s33 = o;
  if (o.totalCents !== 200000 || p1.status !== 200 || p2.status !== 200 || g0.body?.status !== 'paid')
    return rec('S33', 'blocked', `setup: total ${o.totalCents}, pay1 ${short(p1)}, pay2 ${short(p2)}, status ${g0.body?.status}`);
  const r = await refundItems('managerA', o.id, [['P1', 1]]);
  const rf = refundsByPayment(o.id);
  const total = rf.reduce((s, x) => s + x.refunded, 0);
  const ok = rf.every((x) => x.refunded <= x.paid);
  const split = rf.map((x) => `${x.method}:${x.refunded}/${x.paid}`).join(', ');
  if (r.status === 200 && r.body?.amountCents === 100000 && total === 100000 && ok)
    rec('S33', 'pass', `refund 100000 split ${split} (refunded/paid per payment, read-only SQL)`);
  else rec('S33', 'fail', `refund ${short(r)}; split ${split}; total ${total}`);
});

await scenario('S34', async () => {
  const id = O.s33?.id ?? O.s30?.id;
  if (!id) return rec('S34', 'blocked', 'no paid order');
  const before = refundsByPayment(id).reduce((s, x) => s + x.refunded, 0);
  const r = await refundItems('c1', id, [['P2', 1]]);
  const after = refundsByPayment(id).reduce((s, x) => s + x.refunded, 0);
  if (is4xx(r.status) && before === after) rec('S34', 'pass', `c1 refund -> ${r.status}, refunded total unchanged (${after})`);
  else rec('S34', 'fail', `expected 4xx and no refund; got ${short(r)}, refunded ${before}->${after}`);
});

// ---------- output ----------
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'not executed' });
const out = {
  run: RUN,
  started: true,
  startup_fixes: [],
  startup_notes:
    'README describes startup: npm start (node dist/main.js) with DATABASE_URL and PORT=4463; no separate migration step, schema is created idempotently on server start (PostgresSchema.init). The only DB step in run.sh is wiping the public schema before each run. Users of all roles/regions are created via public POST /api/auth/register (role+region in body) and then POST /api/auth/login; no SQL used for setup. Read-only SQL (psql SELECT on payments/refunds) is used only to inspect refunds (per-payment split and cancellation reason), because refunds are not exposed by any HTTP endpoint (S09, S18, S25, S32, S33, S34). Payments of buyers are read through GET /api/payments as adminA (buyers have no payments endpoint).',
  scenarios,
};
writeFileSync(path.join(HERE, 'result.json'), JSON.stringify(out, null, 2) + '\n');
writeFileSync(path.join(HERE, 'http_log.json'), JSON.stringify(httpLog, null, 2) + '\n');
const c = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${c('pass')} fail ${c('fail')} blocked ${c('blocked')}`);
