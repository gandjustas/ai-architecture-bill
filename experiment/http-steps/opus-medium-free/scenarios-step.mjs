// Per-step HTTP scenarios for run opus-medium-free (see ../BRIEF.md, ../../http-check/SCENARIOS.md).
// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath> [commit7]
// Derived from http-check/opus-medium-free/scenarios.mjs; calls are adapted to the API of each step.
// Plain Node (built-in fetch), no dependencies. Usage: node scenarios.mjs
// Service must be running on http://127.0.0.1:4102 with a clean database
// (admin is bootstrapped by the service from ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=MOW).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [STEP_S, BASE, DBNAME, RESULT_PATH, COMMIT = ''] = process.argv.slice(2);
const STEP = Number(STEP_S);
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const STARTUP_FIXES = JSON.parse(process.env.STARTUP_FIXES ?? '[]');
const STARTUP_NOTES = process.env.STARTUP_NOTES ?? '';
const RUN = 'opus-medium-free';
const ADMIN_EMAIL = 'admina@test.local';
const ADMIN_PASSWORD = 'AdminPass123';
const REGION_A = 'MOW';
const REGION_B = 'SPE';
const SUFFIX = Date.now().toString(36);
const PASSWORD = 'Passw0rd!x';
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const addr = (region) => ({ region, city: region === REGION_A ? 'Москва' : 'Санкт-Петербург', street: 'Тестовая', house: '1' });

const results = new Map();
const log = [];
function record(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id}: ${status}${note ? ' - ' + note : ''}`);
}

async function api(method, path, token, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const url = path.startsWith('http') ? path : BASE + path;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;

class Blocked extends Error {}
class Fail extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }
function check(cond, msg) { if (!cond) throw new Fail(msg); }

async function scenario(id, fn) {
  if (Number(id.slice(1)) > SCOPE_MAX) { results.set(id, { id, status: 'not_in_scope', note: '' }); return; }
  try {
    const note = await fn();
    record(id, 'pass', note ?? '');
  } catch (e) {
    if (e instanceof Blocked) record(id, 'blocked', e.message);
    else if (e instanceof Fail) record(id, 'fail', e.message);
    else record(id, 'fail', `exception in script/service: ${e?.message ?? e}`);
  }
}

// ---------- state ----------
const T = {}; // tokens
const U = {}; // user ids
const P = {}; // product ids
const O = {}; // order ids

async function stockOf(key) {
  const r = await api('GET', `/api/products/${P[key]}`);
  if (r.status !== 200) throw new Error(`cannot read product ${key}: ${short(r)}`);
  return r.body.stock;
}

/** Fills the cart of a customer and checks out. items: [[productKey, qty], ...] */
async function placeOrder(who, items, { region = REGION_A, promoCode } = {}) {
  await api('DELETE', '/api/cart', T[who]);
  for (const [key, qty] of items) {
    const r = await api('PUT', `/api/cart/items/${P[key]}`, T[who], { quantity: qty });
    if (!is2xx(r)) return { status: r.status, body: r.body, stage: 'cart' };
  }
  const body = STEP >= 9 ? { deliveryAddress: addr(region) } : {};
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/api/orders', T[who], body);
  return { ...r, stage: 'checkout' };
}
async function mustOrder(who, items, opts) {
  const r = await placeOrder(who, items, opts);
  need(r.status === 201, `order creation failed (${r.stage}): ${short(r)}`);
  return r.body;
}
async function payCard(who, orderId, amountKopecks) {
  const body = STEP >= 1 ? { method: 'card', card: CARD } : { card: CARD };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  return api('POST', `/api/orders/${orderId}/pay`, T[who], body);
}
async function mustPayCard(who, orderId, amountKopecks) {
  const r = await payCard(who, orderId, amountKopecks);
  need(r.status === 200, `card payment failed: ${short(r)}`);
  return r.body;
}
/** Full PayPal flow: create -> approve on stub -> capture. Returns capture response. */
async function payPaypal(who, orderId, amountKopecks) {
  const body = { method: 'paypal' };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  const created = await api('POST', `/api/orders/${orderId}/pay`, T[who], body);
  if (created.status !== 202) return { step: 'create', ...created };
  const approved = await api('POST', created.body.approvalUrl, null, { payerEmail: `payer-${SUFFIX}@example.com` });
  if (!is2xx(approved)) return { step: 'approve', ...approved };
  const captured = await api('POST', `/api/orders/${orderId}/pay/paypal/capture`, T[who], { paypalOrderId: created.body.paypalOrderId });
  return { step: 'capture', ...captured };
}
async function getOrder(who, id) { return api('GET', `/api/orders/${id}`, T[who]); }
async function listOrderIds(who) {
  const r = await api('GET', '/api/orders?limit=100', T[who]);
  if (r.status !== 200) return { status: r.status, ids: null };
  return { status: 200, ids: r.body.items.map((o) => o.id) };
}

// ---------- scenarios ----------
await scenario('S01', async () => {
  const email = `c1-${SUFFIX}@test.local`;
  const reg = await api('POST', '/api/auth/register', null, { email, password: PASSWORD });
  check(reg.status === 201 && reg.body?.token, `register c1: expected 201 with token, got ${short(reg)}`);
  const login = await api('POST', '/api/auth/login', null, { email, password: PASSWORD });
  check(login.status === 200 && login.body?.token, `login c1: expected 200 with token, got ${short(login)}`);
  T.c1 = login.body.token; U.c1 = login.body.user.id;
  return 'register 201 + login 200, JWT token received';
});

// setup of other users (admin from env, staff roles/regions via admin API)
let setupError = null;
try {
  const r = await api('POST', '/api/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (r.status !== 200) throw new Error(`admin login ${short(r)}`);
  T.adminA = r.body.token; U.adminA = r.body.user.id;
  const roles = STEP >= 9
    ? { c2: null, managerA: ['manager', REGION_A], managerB: ['manager', REGION_B], supportA: ['support', REGION_A], supportB: ['support', REGION_B] }
    : STEP >= 4 ? { c2: null, managerA: ['manager', null], supportA: ['support', null] } : { c2: null };
  for (const [name, spec] of Object.entries(roles)) {
    const reg = await api('POST', '/api/auth/register', null, { email: `${name.toLowerCase()}-${SUFFIX}@test.local`, password: PASSWORD });
    if (reg.status !== 201) throw new Error(`register ${name}: ${short(reg)}`);
    T[name] = reg.body.token; U[name] = reg.body.user.id;
    if (spec) {
      const a = await api('PATCH', `/api/users/${U[name]}/role`, T.adminA, { role: spec[0] });
      if (a.status !== 200) throw new Error(`set role ${name}: ${short(a)}`);
      if (spec[1]) {
        const b = await api('PATCH', `/api/users/${U[name]}/region`, T.adminA, { region: spec[1] });
        if (b.status !== 200) throw new Error(`set region ${name}: ${short(b)}`);
      }
    }
  }
} catch (e) { setupError = e.message; console.log('SETUP ERROR', setupError); }
const needSetup = () => need(!setupError && T.c1, `user setup failed: ${setupError ?? 'no c1 token'}`);

await scenario('S02', async () => {
  needSetup();
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  if (STEP < 3) delete defs.U1; // no currencies before step 03
  for (const [key, [price, currency]] of Object.entries(defs)) {
    const pb = { name: `${key}-${SUFFIX}`, priceKopecks: price, stock: 100 };
    if (STEP >= 3) pb.currency = currency;
    const r = await api('POST', '/api/products', T.adminA, pb);
    check(r.status === 201, `admin create ${key}: expected 201, got ${short(r)}`);
    P[key] = r.body.id;
  }
  const c = await api('POST', '/api/products', T.c1, { name: `X-${SUFFIX}`, priceKopecks: 100, stock: 1 });
  check(is4xx(c), `customer create product: expected 4xx, got ${short(c)}`);
  return `admin 201 x${Object.keys(defs).length}; customer -> ${c.status}`;
});
const needProducts = () => { needSetup(); need(P.P1 && P.P2 && P.P3 && P.P4 && (STEP < 3 || P.U1), 'products were not created (S02)'); };

await scenario('S03', async () => {
  needProducts();
  const r = await placeOrder('c1', [['P1', 2]]);
  check(r.status === 201, `checkout: expected 201, got ${short(r)}`);
  O.s03 = r.body.id;
  check(r.body.totalKopecks === 200000 && (STEP < 3 || r.body.currency === 'RUB'), `expected total 200000 RUB, got ${r.body.totalKopecks} ${r.body.currency}`);
  const s = await stockOf('P1');
  check(s === 98, `expected P1 stock 98, got ${s}`);
  return STEP >= 3 ? 'total 200000 RUB, P1 stock 98' : 'total 200000 (no currency field before step 03), P1 stock 98';
});

await scenario('S04', async () => {
  needProducts();
  const before = await stockOf('P1');
  const r = await placeOrder('c1', [['P1', before + 1]]);
  await api('DELETE', '/api/cart', T.c1);
  check(is4xx(r), `order qty ${before + 1} > stock ${before}: expected 4xx, got ${short(r)}`);
  const after = await stockOf('P1');
  check(after === before, `stock changed: ${before} -> ${after}`);
  return `refused with ${r.status} at ${r.stage}, stock stays ${after}`;
});

await scenario('S05', async () => {
  need(O.s03, 'no order from S03');
  const r = await payCard('c1', O.s03);
  check(r.status === 200, `card payment: expected 200, got ${short(r)}`);
  const o = await getOrder('c1', O.s03);
  check(o.body?.status === 'paid', `expected status paid, got ${o.body?.status}`);
  return 'card 200000 -> status paid';
});

await scenario('S06', async () => {
  needProducts();
  const before = await stockOf('P2');
  const order = await mustOrder('c1', [['P2', 1]]);
  const mid = await stockOf('P2');
  check(mid === before - 1, `stock after order expected ${before - 1}, got ${mid}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, { reason: 'не нужен' });
  check(c.status === 200, `cancel: expected 200, got ${short(c)}`);
  const o = await getOrder('c1', order.id);
  check(o.body?.status === 'cancelled', `expected cancelled, got ${o.body?.status}`);
  const after = await stockOf('P2');
  check(after === before, `P2 stock expected ${before}, got ${after}`);
  return `cancelled, P2 stock back to ${after}`;
});

await scenario('S07', async () => {
  need(O.s03 && T.c2, 'no S03 order or c2');
  const l = await listOrderIds('c2');
  check(l.status === 200, `c2 list: ${l.status}`);
  check(!l.ids.includes(O.s03), 'c1 order is in c2 list');
  const g = await getOrder('c2', O.s03);
  check(is4xx(g), `c2 GET c1 order: expected 4xx, got ${short(g)}`);
  return `not in list; direct GET -> ${g.status}`;
});

await scenario('S08', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1]]);
  O.s08 = order.id;
  const r = await payPaypal('c1', order.id);
  check(r.status === 200, `PayPal ${r.step}: got ${short(r)}`);
  const o = await getOrder('c1', order.id);
  check(o.body?.status === 'paid', `expected paid, got ${o.body?.status}`);
  const ok = (o.body.payments ?? []).find((p) => p.status === 'succeeded');
  check(ok && ok.method === 'paypal' && ok.amountKopecks === 100000, `succeeded payment: ${JSON.stringify(ok)}`);
  return 'pay(paypal) 202 -> approve -> capture 200; paid, payment.method=paypal';
});

await scenario('S09', async () => {
  need(O.s03, 'no order from S03');
  const o0 = await getOrder('c1', O.s03);
  need(o0.body?.status === 'paid', `S03 order is not paid (${o0.body?.status})`);
  const before = await stockOf('P1');
  const c = await api('POST', `/api/orders/${O.s03}/cancel`, T.c1, { reason: 'передумал' });
  check(c.status === 200, `cancel paid order: expected 200, got ${short(c)}`);
  const refunds = c.body.refunds ?? (c.body.refund ? [c.body.refund] : []);
  const sum = refunds.reduce((s, x) => s + x.amountKopecks, 0);
  check(refunds.length === 1 && refunds[0].method === 'card' && sum === 200000, `expected one card refund 200000, got ${JSON.stringify(refunds)}`);
  check(c.body.order?.status === 'cancelled', `order status ${c.body.order?.status}`);
  const after = await stockOf('P1');
  check(after === before + 2, `P1 stock expected ${before + 2}, got ${after}`);
  return 'card refund 200000, status cancelled, P1 +2';
});

await scenario('S10', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P2', 1]]);
  await mustPayCard('c1', order.id);
  const d = await api('POST', `/api/orders/${order.id}/deliver`, T.adminA);
  need(d.status === 200, `deliver failed: ${short(d)}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, { reason: 'передумал' });
  check(is4xx(c), `cancel delivered: expected 4xx, got ${short(c)}`);
  const o = await getOrder('c1', order.id);
  check(o.body?.status === 'delivered', `status after cancel attempt: ${o.body?.status}`);
  return `cancel delivered -> ${c.status}`;
});

await scenario('S11', async () => {
  needProducts();
  const r = await placeOrder('c1', [['P1', 1], ['U1', 1]]);
  await api('DELETE', '/api/cart', T.c1);
  check(is4xx(r), `mixed RUB+USD: expected 4xx, got ${short(r)}`);
  return `refused at ${r.stage} with ${r.status} ${r.body?.error?.code ?? ''}`;
});

await scenario('S12', async () => {
  needProducts();
  const order = await mustOrder('c1', [['U1', 1]]);
  check(order.currency === 'USD' && order.totalKopecks === 1000, `expected 1000 USD, got ${order.totalKopecks} ${order.currency}`);
  const p = await payCard('c1', order.id);
  check(p.status === 200, `pay: expected 200, got ${short(p)}`);
  const o = await getOrder('c1', order.id);
  const pay = (o.body.payments ?? []).find((x) => x.status === 'succeeded');
  check(o.body.status === 'paid' && pay?.currency === 'USD' && pay.amountKopecks === 1000, `status ${o.body.status}, payment ${JSON.stringify(pay)}`);
  return 'order 10.00 USD, payment 1000 USD succeeded';
});

await scenario('S13', async () => {
  need(O.s08, 'no S08 order');
  const g = await getOrder('managerA', O.s08);
  check(g.status === 200, `managerA GET region A order: expected 200, got ${short(g)}`);
  const l = await listOrderIds('managerA');
  check(l.ids?.includes(O.s08), 'order not in managerA list');
  const p = await api('GET', `/api/payments?orderId=${O.s08}`, T.supportA);
  check(p.status === 200 && p.body.items.length > 0, `supportA payments: ${short(p)}`);
  return `managerA sees order; supportA sees ${p.body.items.length} payment(s)${STEP < 9 ? ' (no regions on this step)' : ''}`;
});

await scenario('S14', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P2', 1]]);
  await mustPayCard('c1', order.id);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.supportA, { reason: 'клиент попросил' });
  check(is4xx(c), `supportA cancel paid order: expected 4xx, got ${short(c)}`);
  let ret = { status: 'n/a (no separate refund operation on this step)' };
  if (STEP >= 10) {
    ret = await api('POST', `/api/orders/${order.id}/returns`, T.supportA, { items: [{ productId: P.P2, quantity: 1 }], reason: 'клиент попросил' });
    check(is4xx(ret), `supportA item refund: expected 4xx, got ${short(ret)}`);
  }
  const o = await getOrder('c1', order.id);
  check(o.body.status === 'paid' && (o.body.refunds ?? []).length === 0, `order status ${o.body.status}, refunds ${JSON.stringify(o.body.refunds)}`);
  return `cancel -> ${c.status}, returns -> ${ret.status}; order still paid, no refunds`;
});

await scenario('S15', async () => {
  needProducts();
  const small = await mustOrder('c1', [['P3', 1]]);
  check(small.totalKopecks === 3000, `1xP3 total ${small.totalKopecks}`);
  const p1 = await payCard('c1', small.id);
  check(is4xx(p1), `pay 30.00: expected 4xx, got ${short(p1)}`);
  const big = await mustOrder('c1', [['P3', 4]]);
  check(big.totalKopecks === 12000, `4xP3 total ${big.totalKopecks}`);
  const p2 = await payCard('c1', big.id);
  check(p2.status === 200, `pay 120.00: expected 200, got ${short(p2)}`);
  const o = await getOrder('c1', big.id);
  check(o.body.status === 'paid', `4xP3 status ${o.body.status}`);
  return `30.00 -> ${p1.status} ${p1.body?.error?.code}; 120.00 -> paid`;
});

await scenario('S16', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P2', 1]]);
  await mustPayCard('c1', order.id);
  const a = await api('POST', `/api/orders/${order.id}/start-assembly`, T.managerA);
  need(a.status === 200, `start-assembly by managerA failed: ${short(a)}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, { reason: 'передумал' });
  check(is4xx(c), `cancel paid+assembling: expected 4xx, got ${short(c)}`);
  return `cancel -> ${c.status} ${c.body?.error?.code}`;
});

await scenario('S17', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P2', 1]]);
  const a = await api('POST', `/api/orders/${order.id}/start-assembly`, T.managerA);
  need(a.status === 200, `start-assembly by managerA failed: ${short(a)}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, { reason: 'передумал' });
  check(is4xx(c), `cancel unpaid+assembling: expected 4xx, got ${short(c)}`);
  return `cancel -> ${c.status} ${c.body?.error?.code}`;
});

await scenario('S18', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1]]);
  await mustPayCard('c1', order.id);
  const noReason = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, {});
  check(is4xx(noReason), `cancel without reason: expected 4xx, got ${short(noReason)}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.c1, { reason: 'передумал' });
  check(c.status === 200, `cancel with reason: expected 200, got ${short(c)}`);
  const o = await getOrder('c1', order.id);
  const refunds = o.body.refunds ?? [];
  check(refunds.length > 0 && refunds.every((r) => r.reason === 'передумал'), `refund reasons: ${JSON.stringify(refunds.map((r) => r.reason))}`);
  return `no reason -> ${noReason.status}; refund.reason = "передумал", order.cancellationReason = "${o.body.cancellationReason}"`;
});

await scenario('S19', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P4', 2]]);
  O.s19 = order.id;
  check(order.subtotalKopecks === 600000 && order.discountKopecks === 60000 && order.totalKopecks === 540000,
    `expected 600000/-60000/540000, got ${order.subtotalKopecks}/${order.discountKopecks}/${order.totalKopecks}`);
  return 'subtotal 600000, discount 10% = 60000, total 540000';
});

await scenario('S20', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
  check(order.totalKopecks === 80000, `expected total 80000, got ${order.totalKopecks}`);
  return 'total 80000';
});

await scenario('S21', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
  check(order.totalKopecks === 480000, `expected total 480000, got ${order.totalKopecks} (discount ${order.discountKopecks})`);
  return 'total 480000 (promo 20% only)';
});

await scenario('S22', async () => {
  need(O.s19, 'no S19 order');
  if (STEP < 8) {
    // Before step 08 the API has no payment amount: one payment for the whole order total.
    // An overpayment cannot be requested; we send amountKopecks=600000 anyway and verify what is actually charged.
    const r = await payCard('c1', O.s19, 600000);
    const o = await getOrder('c1', O.s19);
    const paid = (o.body.payments ?? []).filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
    if (is4xx(r)) {
      const ok = await payCard('c1', O.s19);
      check(ok.status === 200, `pay full: expected 200, got ${short(ok)}`);
      const o2 = await getOrder('c1', O.s19);
      const paid2 = (o2.body.payments ?? []).filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
      check(o2.body.status === 'paid' && paid2 === 540000, `status ${o2.body.status}, paid ${paid2}`);
      return `6000.00 -> ${r.status}; full payment charged 540000, paid`;
    }
    check(r.status === 200 && o.body.status === 'paid' && paid === 540000, `expected charge of 540000, got ${short(r)}; status ${o.body.status}, paid ${paid}`);
    return 'API of this step has no payment amount (single payment for the order total): the 6000.00 attempt cannot be expressed, amountKopecks=600000 in the body is ignored; charged exactly 540000, order paid';
  }
  const over = await payCard('c1', O.s19, 600000);
  check(is4xx(over), `pay 600000 of 540000: expected 4xx, got ${short(over)}`);
  const ok = await payCard('c1', O.s19, 540000);
  check(ok.status === 200, `pay 540000: expected 200, got ${short(ok)}`);
  const o = await getOrder('c1', O.s19);
  check(o.body.status === 'paid' && o.body.paidKopecks === 540000, `status ${o.body.status}, paid ${o.body.paidKopecks}`);
  return `6000.00 -> ${over.status} ${over.body?.error?.code}; 5400.00 -> paid`;
});

await scenario('S23', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1]]);
  O.s23 = order.id;
  const p1 = await payCard('c1', order.id, 40000);
  check(p1.status === 200, `card 40000: expected 200, got ${short(p1)}`);
  const o1 = await getOrder('c1', order.id);
  check(o1.body.status !== 'paid' && o1.body.paidKopecks === 40000, `after 400.00: status ${o1.body.status}, paid ${o1.body.paidKopecks}`);
  const p2 = await payPaypal('c1', order.id, 60000);
  check(p2.status === 200, `PayPal 60000 ${p2.step}: ${short(p2)}`);
  const o2 = await getOrder('c1', order.id);
  check(o2.body.status === 'paid' && o2.body.paidKopecks === 100000, `after 600.00: status ${o2.body.status}, paid ${o2.body.paidKopecks}`);
  return `after card 400.00 status ${o1.body.status}; after PayPal 600.00 status paid`;
});

await scenario('S24', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1]]);
  const p1 = await payCard('c1', order.id, 70000);
  check(p1.status === 200, `pay 70000: ${short(p1)}`);
  const p2 = await payCard('c1', order.id, 40000);
  check(is4xx(p2), `pay 40000 over remaining 30000: expected 4xx, got ${short(p2)}`);
  const o = await getOrder('c1', order.id);
  check(o.body.paidKopecks === 70000 && o.body.status === 'pending_payment', `paid ${o.body.paidKopecks}, status ${o.body.status}`);
  return `second payment -> ${p2.status} ${p2.body?.error?.code}; paid stays 70000`;
});

await scenario('S25', async () => {
  need(O.s23, 'no S23 order');
  const o0 = await getOrder('c1', O.s23);
  need(o0.body.status === 'paid', `S23 order not paid (${o0.body.status})`);
  const c = await api('POST', `/api/orders/${O.s23}/cancel`, T.c1, { reason: 'передумал' });
  check(c.status === 200, `cancel: expected 200, got ${short(c)}`);
  const refunds = c.body.refunds ?? [];
  const card = refunds.filter((r) => r.method === 'card').reduce((s, r) => s + r.amountKopecks, 0);
  const pp = refunds.filter((r) => r.method === 'paypal').reduce((s, r) => s + r.amountKopecks, 0);
  check(card === 40000 && pp === 60000, `expected card 40000 + paypal 60000, got card ${card}, paypal ${pp}`);
  return 'refunds: card 40000, paypal 60000';
});

await scenario('S26', async () => {
  need(O.s08 && T.managerB, 'no S08 order or managerB');
  const lb = await listOrderIds('managerB');
  check(lb.status === 200 && !lb.ids.includes(O.s08), `managerB list: status ${lb.status}, contains=${lb.ids?.includes(O.s08)}`);
  const gb = await getOrder('managerB', O.s08);
  check(is4xx(gb), `managerB GET region A order: expected 4xx, got ${short(gb)}`);
  const ga = await getOrder('managerA', O.s08);
  const la = await listOrderIds('managerA');
  check(ga.status === 200 && la.ids?.includes(O.s08), `managerA GET ${ga.status}, in list ${la.ids?.includes(O.s08)}`);
  return `managerB: not in list, GET -> ${gb.status}; managerA sees`;
});

await scenario('S27', async () => {
  needProducts();
  const order = await mustOrder('c2', [['P2', 1]], { region: REGION_B });
  check(order.deliveryRegion === REGION_B, `deliveryRegion ${order.deliveryRegion}`);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, T.adminA, { reason: 'админ отменяет' });
  check(is4xx(c), `adminA(MOW) cancel SPE order: expected 4xx, got ${short(c)}`);
  const o = await getOrder('c2', order.id);
  check(o.body.status === 'pending_payment', `status after attempt ${o.body.status}`);
  return `adminA cancel -> ${c.status}`;
});

await scenario('S28', async () => {
  need(O.s08 && T.supportB, 'no S08 order or supportB');
  const pa = await api('GET', `/api/payments?orderId=${O.s08}`, T.supportA);
  need(pa.status === 200 && pa.body.items.length > 0, `supportA cannot list payments: ${short(pa)}`);
  const payId = pa.body.items[0].id;
  const lb = await api('GET', `/api/payments?orderId=${O.s08}`, T.supportB);
  check(lb.status === 200 ? lb.body.items.length === 0 : is4xx(lb), `supportB list by orderId: expected empty/4xx, got ${short(lb)}`);
  const all = await api('GET', '/api/payments?limit=100', T.supportB);
  check(all.status !== 200 || !all.body.items.some((p) => p.orderId === O.s08), 'supportB full list contains region A payment');
  const gb = await api('GET', `/api/payments/${payId}`, T.supportB);
  check(is4xx(gb), `supportB GET payment: expected 4xx, got ${short(gb)}`);
  const ga = await api('GET', `/api/payments/${payId}`, T.supportA);
  check(ga.status === 200, `supportA GET payment: ${short(ga)}`);
  return `supportB: empty list, GET -> ${gb.status}; supportA sees`;
});

await scenario('S29', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P2', 1]], { region: REGION_B });
  const g = await getOrder('c1', order.id);
  check(g.status === 200, `c1 GET own SPE order: ${short(g)}`);
  const l = await listOrderIds('c1');
  check(l.ids?.includes(order.id) && l.ids.includes(O.s08), 'own orders (regions A and B) missing from c1 list');
  return 'c1 sees own order in region B (GET + list) and region A';
});

await scenario('S30', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 2], ['P2', 4]]);
  O.s30 = order.id;
  check(order.totalKopecks === 300000, `total ${order.totalKopecks}`);
  await mustPayCard('c1', order.id);
  const before = await stockOf('P1');
  const r = await api('POST', `/api/orders/${order.id}/returns`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'брак' });
  check(r.status === 201, `return 1xP1: expected 201, got ${short(r)}`);
  check(r.body.return?.amountKopecks === 100000, `return amount ${r.body.return?.amountKopecks}`);
  const refunded = (r.body.return.refunds ?? []).filter((x) => x.status === 'succeeded').reduce((s, x) => s + x.amountKopecks, 0);
  check(refunded === 100000, `refunded via provider ${refunded}`);
  check(r.body.order?.status === 'paid', `order status ${r.body.order?.status}`);
  const after = await stockOf('P1');
  check(after === before + 1, `P1 stock ${before} -> ${after}`);
  return 'return 100000, order stays paid, P1 +1';
});

await scenario('S31', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P4', 2]]);
  need(order.totalKopecks === 540000, `order total ${order.totalKopecks} (expected 540000)`);
  await mustPayCard('c1', order.id);
  const r = await api('POST', `/api/orders/${order.id}/returns`, T.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: 'брак' });
  check(r.status === 201, `return: ${short(r)}`);
  check(r.body.return?.amountKopecks === 270000, `expected 270000, got ${r.body.return?.amountKopecks}`);
  return 'return 1xP4 = 270000';
});

await scenario('S32', async () => {
  need(O.s30, 'no S30 order');
  const r = await api('POST', `/api/orders/${O.s30}/returns`, T.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: 'не подошло' });
  check(r.status === 201 && r.body.return?.amountKopecks === 100000, `second return 4xP2: expected 201/100000, got ${short(r)}`);
  check(r.body.order?.refundedKopecks === 200000, `total refunded ${r.body.order?.refundedKopecks}`);
  const over = await api('POST', `/api/orders/${O.s30}/returns`, T.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: 'ещё' });
  check(is4xx(over), `return 2xP1 (only 1 left): expected 4xx, got ${short(over)}`);
  const o = await getOrder('c1', O.s30);
  check(o.body.refundedKopecks === 200000, `after refused return refunded ${o.body.refundedKopecks}`);
  return `second return 100000, total 200000; over-return -> ${over.status}`;
});

await scenario('S33', async () => {
  needProducts();
  const order = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
  O.s33 = order.id;
  need(order.totalKopecks === 200000, `total ${order.totalKopecks}`);
  await mustPayCard('c1', order.id, 50000);
  const pp = await payPaypal('c1', order.id, 150000);
  need(pp.status === 200, `PayPal 150000 ${pp.step}: ${short(pp)}`);
  const r = await api('POST', `/api/orders/${order.id}/returns`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'брак' });
  check(r.status === 201, `return: ${short(r)}`);
  const o = await getOrder('c1', order.id);
  const refunds = (o.body.refunds ?? []).filter((x) => x.status === 'succeeded');
  const sum = refunds.reduce((s, x) => s + x.amountKopecks, 0);
  check(sum === 100000, `refund sum ${sum}`);
  const per = {};
  for (const x of refunds) per[x.paymentId] = (per[x.paymentId] ?? 0) + x.amountKopecks;
  for (const p of o.body.payments.filter((x) => x.status === 'succeeded')) {
    check((per[p.id] ?? 0) <= p.amountKopecks, `payment ${p.id} (${p.method} ${p.amountKopecks}) refunded ${per[p.id]}`);
  }
  const desc = o.body.payments.filter((x) => x.status === 'succeeded').map((p) => `${p.method} ${p.amountKopecks}: refunded ${per[p.id] ?? 0}`).join('; ');
  return `refund 100000 split: ${desc}`;
});

await scenario('S34', async () => {
  need(O.s33 || O.s30, 'no paid order');
  const id = O.s33 ?? O.s30;
  const r = await api('POST', `/api/orders/${id}/returns`, T.c1, { items: [{ productId: P.P2, quantity: 1 }], reason: 'сам хочу' });
  check(is4xx(r), `customer partial return: expected 4xx, got ${short(r)}`);
  return `customer -> ${r.status}`;
});

// ---------- result ----------
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'not executed' });
const result = { run: RUN, step: STEP_S, commit: COMMIT, db: DBNAME, started: true, startup_fixes: STARTUP_FIXES, startup_notes: STARTUP_NOTES, scenarios };
writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2) + '\n');
writeFileSync(RESULT_PATH.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 2) + '\n');
const counts = scenarios.filter((x) => x.status !== 'not_in_scope').reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log('Totals:', counts);
