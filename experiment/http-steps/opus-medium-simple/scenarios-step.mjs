// HTTP scenarios S01-S34 for run opus-medium-simple, per-step variant (derived from http-check/opus-medium-simple/scenarios.mjs).
// Expects a clean database (schema.sql applied) and the service running on BASE.
// Staff roles/regions are set via psql (the API has no endpoint for that, README says to do it manually).
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Step-aware version: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <outPath> [serverLogPath] [commit7]
const [STEP_S, BASE, DBNAME, OUT, LOGPATH, COMMIT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const DB = `postgres://postgres@127.0.0.1:54329/${DBNAME}`;
const PSQL = process.env.PSQL || 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= SCOPE_MAX;
const logHas = (re) => { try { return re.test(readFileSync(LOGPATH, 'utf8')); } catch { return false; } };
// refunds of an order in a step-independent shape: [{method, amount, reason}]
function refundsOf(o) {
  if (!o) return [];
  if (STEP >= 10) {
    const pm = Object.fromEntries((o.payments || []).map((p) => [p.id, p.method]));
    return (o.refunds || []).map((x) => ({ method: pm[x.payment_id], amount: x.amount, reason: x.reason }));
  }
  if (STEP >= 8) return (o.payments || []).filter((p) => p.refund_id).map((p) => ({ method: p.method, amount: p.amount, reason: o.cancel_reason }));
  return o.refund_id ? [{ method: o.payment_method, amount: o.total, reason: o.cancel_reason }] : [];
}
const paidOf = (o) => (STEP >= 8 ? o?.paid : (o?.status === 'paid' || o?.status === 'delivered' ? o.total : 0));
const REFUND_NOTE = STEP >= 10 ? '' : (STEP >= 8
  ? 'refund has no own record in API: seen as payments[].refund_id (amount = payment amount)'
  : 'refund has no own record in API: seen as order.refund_id + order.payment_method (amount = order total)');

const RA = 'RegionA';
const RB = 'RegionB';
const addrA = { region: RA, city: 'CityA', street: 'Street 1' };
const addrB = { region: RB, city: 'CityB', street: 'Street 2' };
const CARD = '4111111111111111';
const PP = 'buyer@paypal.test';

const results = {};
function rec(id, status, note = '') { results[id] = { id, status, note }; console.log(id, status, note); }

async function api(method, path, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: r.status, body: json };
}
const s = (r) => `${r.status} ${JSON.stringify(r.body)}`.slice(0, 300);
const is4xx = (r) => r.status >= 400 && r.status < 500;
const ok2 = (r) => r.status >= 200 && r.status < 300;

function sql(q) {
  const r = spawnSync(PSQL, [DB, '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('psql failed: ' + r.stderr);
}

const tokens = {};
async function regLogin(name, region) {
  const email = `${name}@test.local`;
  const reg = await api('POST', '/register', null, { email, password: 'secret123', region });
  const login = await api('POST', '/login', null, { email, password: 'secret123' });
  tokens[name] = login.body?.token;
  return { reg, login, email };
}

const prod = {};
async function stockOf(key) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === prod[key]).stock;
}
async function cartClear(tok) {
  const c = await api('GET', '/cart', tok);
  for (const i of c.body?.items || []) await api('PUT', `/cart/${i.product_id}`, tok, { quantity: 0 });
}
// place an order: items = [[key, qty], ...]
async function order(tok, items, address = addrA, promoCode) {
  await cartClear(tok);
  for (const [k, q] of items) {
    const r = await api('PUT', `/cart/${prod[k]}`, tok, { quantity: q });
    if (!ok2(r)) return { cartFail: r };
  }
  const body = { deliveryAddress: address };
  if (promoCode) body.promoCode = promoCode;
  return api('POST', '/orders', tok, body);
}
const pay = (tok, id, method, amount) => api('POST', `/orders/${id}/pay`, tok,
  method === 'card' ? { method: 'card', cardNumber: CARD, ...(amount !== undefined ? { amount } : {}) }
    : { method: 'paypal', paypalEmail: PP, ...(amount !== undefined ? { amount } : {}) });
const getOrder = (tok, id) => api('GET', `/orders/${id}`, tok);

async function step(id, fn) {
  if (!inScope(id)) { results[id] = { id, status: 'not_in_scope', note: '' }; return; }
  try { await fn(); } catch (e) { rec(id, 'fail', 'script exception: ' + e.message); }
  if (!results[id]) rec(id, 'fail', 'no verdict recorded');
}

// ---------------- setup ----------------
const users = ['adminA', 'managerA', 'managerB', 'supportA', 'supportB', 'c1', 'c2'];
const regs = {};
for (const u of users) regs[u] = await regLogin(u);
if (STEP >= 9) sql(`UPDATE users SET role='admin', region='${RA}' WHERE email='adminA@test.local';
UPDATE users SET role='manager', region='${RA}' WHERE email='managerA@test.local';
UPDATE users SET role='manager', region='${RB}' WHERE email='managerB@test.local';
UPDATE users SET role='support', region='${RA}' WHERE email='supportA@test.local';
UPDATE users SET role='support', region='${RB}' WHERE email='supportB@test.local';`);
else if (STEP >= 4) sql(`UPDATE users SET role='admin' WHERE email='adminA@test.local';
UPDATE users SET role='manager' WHERE email IN ('managerA@test.local','managerB@test.local');
UPDATE users SET role='support' WHERE email IN ('supportA@test.local','supportB@test.local');`);
else sql(`UPDATE users SET role='admin' WHERE email='adminA@test.local';`);
const { adminA, managerA, managerB, supportA, supportB, c1, c2 } = tokens;

const ids = {};

// S01
await step('S01', async () => {
  const r = regs.c1;
  if (r.reg.status === 201 && r.login.status === 200 && typeof tokens.c1 === 'string' && tokens.c1.length > 10) {
    const me = await api('GET', '/cart', tokens.c1);
    rec('S01', me.status === 200 ? 'pass' : 'fail', me.status === 200 ? '' : `token not accepted: GET /cart ${s(me)}`);
  } else rec('S01', 'fail', `register ${s(r.reg)}, login ${s(r.login)}`);
});

// S02
await step('S02', async () => {
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  const errs = [];
  for (const [k, [price, currency]] of Object.entries(defs)) {
    if (STEP < 3 && currency !== 'RUB') continue; // no currencies before step 03
    const r = await api('POST', '/products', adminA, STEP < 3 ? { name: k, price, stock: 100 } : { name: k, price, currency, stock: 100 });
    if (r.status === 201) prod[k] = r.body.id; else errs.push(`${k}: ${s(r)}`);
  }
  const bad = await api('POST', '/products', c1, STEP < 3 ? { name: 'X', price: 100, stock: 1 } : { name: 'X', price: 100, currency: 'RUB', stock: 1 });
  const list = await api('GET', '/products');
  const leaked = list.body.some((p) => p.name === 'X');
  if (errs.length) rec('S02', 'fail', 'admin product create failed: ' + errs.join('; '));
  else if (!is4xx(bad) || leaked) rec('S02', 'fail', `customer create expected 4xx, got ${s(bad)}`);
  else rec('S02', 'pass', `customer create -> ${bad.status}`);
});

// S03
await step('S03', async () => {
  const before = await stockOf('P1');
  const r = await order(c1, [['P1', 2]]);
  const after = await stockOf('P1');
  ids.o3 = r.body?.id;
  if (r.status === 201 && r.body.total === 200000 && (STEP < 3 || r.body.currency === 'RUB') && before - after === 2 && after === 98)
    rec('S03', 'pass', STEP < 3 ? 'no currency field before step 03 (single currency, kopecks)' : '');
  else rec('S03', 'fail', `expected total 200000 RUB, stock 98; got ${s(r)}, stock ${before}->${after}`);
});

// S04
await step('S04', async () => {
  const before = await stockOf('P2');
  const r = await order(c1, [['P2', 101]]);
  const after = await stockOf('P2');
  await cartClear(c1);
  const res = r.cartFail || r;
  if (is4xx(res) && before === after) rec('S04', 'pass', `refused ${res.status}, stock ${after}`);
  else rec('S04', 'fail', `expected 4xx and unchanged stock; got ${s(res)}, stock ${before}->${after}`);
});

// S05
await step('S05', async () => {
  const r = await pay(c1, ids.o3, 'card');
  const o = await getOrder(c1, ids.o3);
  if (ok2(r) && o.body?.status === 'paid' && paidOf(o.body) === 200000) rec('S05', 'pass', STEP < 8 ? 'no paid-amount field at this step: status paid, total 200000' : '');
  else rec('S05', 'fail', `expected paid; pay ${s(r)}, order status ${o.body?.status} paid ${o.body?.paid}`);
});

// S06
await step('S06', async () => {
  const before = await stockOf('P2');
  const r = await order(c1, [['P2', 1]]);
  const mid = await stockOf('P2');
  const c = await api('POST', `/orders/${r.body?.id}/cancel`, c1, { reason: 'не нужен' });
  const after = await stockOf('P2');
  const o = await getOrder(c1, r.body?.id);
  if (r.status === 201 && mid === before - 1 && ok2(c) && o.body?.status === 'cancelled' && after === before)
    rec('S06', 'pass');
  else rec('S06', 'fail', `order ${s(r)}; cancel ${s(c)}; status ${o.body?.status}; stock ${before}->${mid}->${after}`);
});

// S07
await step('S07', async () => {
  const list = await api('GET', '/orders', c2);
  const direct = await getOrder(c2, ids.o3);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === ids.o3);
  if (list.status === 200 && !inList && is4xx(direct)) rec('S07', 'pass', `direct -> ${direct.status}`);
  else rec('S07', 'fail', `list has c1 order: ${inList}; direct ${s(direct)}`);
});

// S08
await step('S08', async () => {
  const r = await order(c1, [['P1', 1]]);
  const p = await pay(c1, r.body?.id, 'paypal');
  const o = await getOrder(c1, r.body?.id);
  const pm = STEP >= 8 ? (o.body?.payments || []) : (o.body?.payment_id ? [{ method: o.body.payment_method, amount: o.body.total }] : []);
  if (ok2(p) && o.body?.status === 'paid' && pm.length === 1 && pm[0].method === 'paypal' && pm[0].amount === 100000)
    rec('S08', 'pass', 'PayPal flow is a single POST /orders/:id/pay {method:"paypal"} (stubbed create+capture)');
  else rec('S08', 'fail', `pay ${s(p)}; order ${s(o)}`);
});

// S09
await step('S09', async () => {
  const before = await stockOf('P1');
  const c = await api('POST', `/orders/${ids.o3}/cancel`, c1, { reason: 'передумал' });
  const after = await stockOf('P1');
  const o = await getOrder(c1, ids.o3);
  const rf = refundsOf(o.body);
  const okRefund = rf.length === 1 && rf[0].amount === 200000 && rf[0].method === 'card';
  let note = REFUND_NOTE;
  if (STEP < 8 && okRefund) note += `; server log has card refund of 200000 for this payment: ${logHas(new RegExp('Refunded 200000 .*for card payment ' + o.body.payment_id))}`;
  if (ok2(c) && o.body?.status === 'cancelled' && okRefund && after - before === 2) rec('S09', 'pass', note);
  else rec('S09', 'fail', `cancel ${s(c)}; refunds ${JSON.stringify(rf)}; stock ${before}->${after}`);
});

// S10
await step('S10', async () => {
  const r = await order(c1, [['P1', 1]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const d = await api('POST', `/orders/${id}/deliver`, adminA);
  const c = await api('POST', `/orders/${id}/cancel`, c1, { reason: 'передумал' });
  const o = await getOrder(c1, id);
  if (!ok2(p) || !ok2(d)) rec('S10', 'blocked', `setup failed: pay ${s(p)}, deliver ${s(d)}`);
  else if (is4xx(c) && o.body?.status === 'delivered') rec('S10', 'pass', `cancel -> ${c.status}`);
  else rec('S10', 'fail', `expected 4xx on cancel of delivered order; got ${s(c)}, status ${o.body?.status}`);
});

// S11
await step('S11', async () => {
  await cartClear(c1);
  const a = await api('PUT', `/cart/${prod.P1}`, c1, { quantity: 1 });
  const b = await api('PUT', `/cart/${prod.U1}`, c1, { quantity: 1 });
  let res = b;
  if (ok2(b)) res = await api('POST', '/orders', c1, { deliveryAddress: addrA });
  await cartClear(c1);
  if (ok2(a) && is4xx(res)) rec('S11', 'pass', `refused at ${ok2(b) ? 'checkout' : 'cart'}: ${res.status}`);
  else rec('S11', 'fail', `expected 4xx; cart P1 ${a.status}, cart U1 ${s(b)}, final ${s(res)}`);
});

// S12
await step('S12', async () => {
  const r = await order(c1, [['U1', 1]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const o = await getOrder(c1, id);
  if (STEP < 4) {
    // no /payments endpoint before step 04: payment currency is only visible in the stub provider log
    const inLog = logHas(/Charged 1000 minor units USD/);
    if (r.status === 201 && r.body.currency === 'USD' && r.body.total === 1000 && ok2(p) && o.body?.status === 'paid')
      rec('S12', 'pass', `order USD 1000, paid; payment has no own record/currency in API at this step (single payment on order), currency of charge seen only in server log: ${inLog}`);
    else rec('S12', 'fail', `order ${s(r)}; pay ${s(p)}`);
    return;
  }
  const pays = await api('GET', '/payments', supportA);
  const pr = Array.isArray(pays.body) ? pays.body.find((x) => x.order_id === id) : null;
  if (r.status === 201 && r.body.currency === 'USD' && r.body.total === 1000 && ok2(p) && o.body?.status === 'paid'
      && paidOf(o.body) === 1000 && pr && pr.currency === 'USD' && (STEP >= 8 ? pr.amount : pr.total) === 1000)
    rec('S12', 'pass', `payment currency = order currency USD (GET /payments shows currency USD, ${STEP >= 8 ? 'amount' : 'total'} 1000)`);
  else rec('S12', 'fail', `order ${s(r)}; pay ${s(p)}; payment row ${JSON.stringify(pr)}`);
});

// S13
await step('S13', async () => {
  const r = await order(c1, [['P2', 1]]);
  const id = r.body?.id;
  ids.o13 = id;
  const p = await pay(c1, id, 'card');
  const list = await api('GET', '/orders', managerA);
  const direct = await getOrder(managerA, id);
  const pays = await api('GET', '/payments', supportA);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === id);
  const payVisible = Array.isArray(pays.body) && pays.body.some((x) => x.order_id === id);
  if (ok2(p) && inList && direct.status === 200 && payVisible) rec('S13', 'pass');
  else rec('S13', 'fail', `managerA list ${inList}, direct ${direct.status}; supportA payments ${s(pays)}; pay ${p.status}`);
});

// S14
await step('S14', async () => {
  const id = ids.o13;
  // before step 10 there is no separate refund operation (refund happens only via cancel) - only cancel is tried
  const rf = STEP >= 10 ? await api('POST', `/orders/${id}/refund`, supportA, { items: [{ productId: prod.P2, quantity: 1 }], reason: 'test' }) : { status: 404, body: 'n/a' };
  const c = await api('POST', `/orders/${id}/cancel`, supportA, { reason: 'test' });
  const o = await getOrder(c1, id);
  if (is4xx(rf) && is4xx(c) && o.body?.status === 'paid' && refundsOf(o.body).length === 0)
    rec('S14', 'pass', STEP >= 10 ? `refund -> ${rf.status}, cancel -> ${c.status}` : `cancel -> ${c.status}; no separate refund operation in API at this step, only cancel-with-refund checked`);
  else rec('S14', 'fail', `expected 4xx; refund ${s(rf)}, cancel ${s(c)}, status ${o.body?.status}`);
});

// S15
await step('S15', async () => {
  const r1 = await order(c1, [['P3', 1]]);
  const p1 = await pay(c1, r1.body?.id, 'card');
  const r4 = await order(c1, [['P3', 4]]);
  const p4 = await pay(c1, r4.body?.id, 'card');
  const o4 = await getOrder(c1, r4.body?.id);
  if (r1.status === 201 && r1.body.total === 3000 && is4xx(p1) && r4.status === 201 && r4.body.total === 12000
      && ok2(p4) && o4.body?.status === 'paid')
    rec('S15', 'pass', `30.00 pay -> ${p1.status}`);
  else rec('S15', 'fail', `1xP3 order ${s(r1)}, pay ${s(p1)}; 4xP3 order ${s(r4)}, pay ${s(p4)}`);
});

// S16
await step('S16', async () => {
  const r = await order(c1, [['P2', 1]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const a = await api('POST', `/orders/${id}/start-assembly`, managerA);
  const c = await api('POST', `/orders/${id}/cancel`, c1, { reason: 'передумал' });
  const o = await getOrder(c1, id);
  if (!ok2(p) || !ok2(a)) rec('S16', 'blocked', `setup failed: pay ${s(p)}, start-assembly ${s(a)}`);
  else if (is4xx(c) && o.body?.status === 'paid') rec('S16', 'pass', `cancel -> ${c.status}`);
  else rec('S16', 'fail', `expected 4xx; cancel ${s(c)}, status ${o.body?.status}`);
});

// S17
await step('S17', async () => {
  const r = await order(c1, [['P2', 1]]);
  const id = r.body?.id;
  const a = await api('POST', `/orders/${id}/start-assembly`, adminA);
  const c = await api('POST', `/orders/${id}/cancel`, c1, { reason: 'передумал' });
  const o = await getOrder(c1, id);
  if (!ok2(a)) rec('S17', 'blocked', `start-assembly ${s(a)}`);
  else if (is4xx(c) && o.body?.status === 'created') rec('S17', 'pass', `cancel -> ${c.status}`);
  else rec('S17', 'fail', `expected 4xx; cancel ${s(c)}, status ${o.body?.status}`);
});

// S18
await step('S18', async () => {
  const r = await order(c1, [['P2', 1]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const noReason = await api('POST', `/orders/${id}/cancel`, c1, {});
  const c = await api('POST', `/orders/${id}/cancel`, c1, { reason: 'передумал' });
  const o = await getOrder(c1, id);
  const rf = refundsOf(o.body);
  if (!ok2(p)) rec('S18', 'blocked', `pay ${s(p)}`);
  else if (is4xx(noReason) && ok2(c) && rf.length === 1 && rf[0].reason === 'передумал' && rf[0].amount === 25000)
    rec('S18', 'pass', `no-reason cancel -> ${noReason.status}; ` + (STEP >= 10 ? 'refund reason "передумал"' : 'reason "передумал" in order.cancel_reason (refund not exposed as own record)'));
  else rec('S18', 'fail', `no reason ${s(noReason)}; with reason ${s(c)}; refunds ${JSON.stringify(rf)}`);
});

// S19
await step('S19', async () => {
  const r = await order(c1, [['P4', 2]]);
  ids.o19 = r.body?.id;
  if (r.status === 201 && r.body.subtotal === 600000 && r.body.total === 540000) rec('S19', 'pass');
  else rec('S19', 'fail', `expected total 540000; got ${s(r)}`);
});

// S20
await step('S20', async () => {
  const r = await order(c1, [['P1', 1]], addrA, 'SALE20');
  if (r.status === 201 && r.body.total === 80000) rec('S20', 'pass');
  else rec('S20', 'fail', `expected total 80000; got ${s(r)}`);
});

// S21
await step('S21', async () => {
  const r = await order(c1, [['P4', 2]], addrA, 'SALE20');
  if (r.status === 201 && r.body.total === 480000) rec('S21', 'pass');
  else rec('S21', 'fail', `expected total 480000; got ${s(r)}`);
});

// S22
await step('S22', async () => {
  const id = ids.o19;
  if (STEP < 8) {
    // step 07: a payment is always one charge of order.total, API has no amount -> overpay cannot be requested
    const okp = await pay(c1, id, 'card');
    const o = await getOrder(c1, id);
    const inLog = logHas(/Charged 540000 minor units RUB/);
    if (ok2(okp) && o.body?.status === 'paid' && o.body.total === 540000 && inLog)
      rec('S22', 'pass', 'step 07 API has no payment amount (single charge of order total): overpay 6000 cannot be requested; charge is 540000 (discounted total) per server log, order paid');
    else rec('S22', 'fail', `pay ${s(okp)}; status ${o.body?.status}; log has charge 540000: ${inLog}`);
    return;
  }
  const over = await pay(c1, id, 'card', 600000);
  const okp = await pay(c1, id, 'card', 540000);
  const o = await getOrder(c1, id);
  if (is4xx(over) && ok2(okp) && o.body?.status === 'paid' && o.body.paid === 540000)
    rec('S22', 'pass', `overpay -> ${over.status}`);
  else rec('S22', 'fail', `overpay ${s(over)}; pay 5400 ${s(okp)}; status ${o.body?.status}, paid ${o.body?.paid}`);
});

// S23
await step('S23', async () => {
  const r = await order(c1, [['P1', 1]]);
  const id = r.body?.id;
  ids.o23 = id;
  const p1 = await pay(c1, id, 'card', 40000);
  const o1 = await getOrder(c1, id);
  const p2 = await pay(c1, id, 'paypal', 60000);
  const o2 = await getOrder(c1, id);
  if (ok2(p1) && o1.body?.status === 'created' && ok2(p2) && o2.body?.status === 'paid' && o2.body.paid === 100000)
    rec('S23', 'pass');
  else rec('S23', 'fail', `card 400 ${s(p1)} status ${o1.body?.status}; paypal 600 ${s(p2)} status ${o2.body?.status}`);
});

// S24
await step('S24', async () => {
  const r = await order(c1, [['P1', 1]]);
  const id = r.body?.id;
  const p1 = await pay(c1, id, 'card', 70000);
  const p2 = await pay(c1, id, 'card', 40000);
  const o = await getOrder(c1, id);
  if (ok2(p1) && is4xx(p2) && o.body?.paid === 70000 && o.body.status === 'created') rec('S24', 'pass', `overpay -> ${p2.status}`);
  else rec('S24', 'fail', `pay 700 ${s(p1)}; pay 400 ${s(p2)}; paid ${o.body?.paid}`);
});

// S25
await step('S25', async () => {
  const id = ids.o23;
  const c = await api('POST', `/orders/${id}/cancel`, c1, { reason: 'передумал' });
  const o = await getOrder(c1, id);
  const rf = refundsOf(o.body);
  const card = rf.filter((x) => x.method === 'card').reduce((a, x) => a + x.amount, 0);
  const pp = rf.filter((x) => x.method === 'paypal').reduce((a, x) => a + x.amount, 0);
  if (ok2(c) && o.body?.status === 'cancelled' && card === 40000 && pp === 60000) rec('S25', 'pass', REFUND_NOTE);
  else rec('S25', 'fail', `cancel ${s(c)}; refunds ${JSON.stringify(rf)}`);
});

// S26
await step('S26', async () => {
  const r = await order(c1, [['P2', 1]]);
  const id = r.body?.id;
  ids.oA = id;
  const lb = await api('GET', '/orders', managerB);
  const db = await getOrder(managerB, id);
  const la = await api('GET', '/orders', managerA);
  const da = await getOrder(managerA, id);
  const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === id);
  const inA = Array.isArray(la.body) && la.body.some((o) => o.id === id);
  if (!inB && is4xx(db) && inA && da.status === 200) rec('S26', 'pass', `managerB direct -> ${db.status}`);
  else rec('S26', 'fail', `managerB list ${inB}, direct ${s(db)}; managerA list ${inA}, direct ${da.status}`);
});

// S27
await step('S27', async () => {
  const r = await order(c2, [['P2', 1]], addrB);
  const id = r.body?.id;
  ids.oB = id;
  const c = await api('POST', `/orders/${id}/cancel`, adminA, { reason: 'test' });
  const o = await getOrder(c2, id);
  if (r.status !== 201) rec('S27', 'blocked', `c2 order in region B failed: ${s(r)}`);
  else if (is4xx(c) && o.body?.status === 'created') rec('S27', 'pass', `adminA cancel -> ${c.status}`);
  else rec('S27', 'fail', `expected 4xx; got ${s(c)}, status ${o.body?.status}`);
});

// S28
await step('S28', async () => {
  const id = ids.oA;
  const p = await pay(c1, id, 'card');
  const pb = await api('GET', '/payments', supportB);
  const pa = await api('GET', '/payments', supportA);
  const inB = Array.isArray(pb.body) && pb.body.some((x) => x.order_id === id);
  const inA = Array.isArray(pa.body) && pa.body.some((x) => x.order_id === id);
  if (!ok2(p)) rec('S28', 'blocked', `pay ${s(p)}`);
  else if (pb.status === 200 && !inB && inA) rec('S28', 'pass');
  else rec('S28', 'fail', `supportB ${pb.status} sees: ${inB}; supportA sees: ${inA}`);
});

// S29
await step('S29', async () => {
  const r = await order(c1, [['P2', 1]], addrB);
  const id = r.body?.id;
  const l = await api('GET', '/orders', c1);
  const d = await getOrder(c1, id);
  const dA = await getOrder(c1, ids.oA);
  const inL = Array.isArray(l.body) && l.body.some((o) => o.id === id) && l.body.some((o) => o.id === ids.oA);
  if (r.status === 201 && inL && d.status === 200 && dA.status === 200) rec('S29', 'pass');
  else rec('S29', 'fail', `order ${s(r)}; list ok ${inL}; direct B ${d.status}, direct A ${dA.status}`);
});

// S30
await step('S30', async () => {
  const r = await order(c1, [['P1', 2], ['P2', 4]]);
  const id = r.body?.id;
  ids.o30 = id;
  const p = await pay(c1, id, 'card');
  const before = await stockOf('P1');
  const rf = await api('POST', `/orders/${id}/refund`, managerA, { items: [{ productId: prod.P1, quantity: 1 }], reason: 'возврат' });
  const after = await stockOf('P1');
  const o = await getOrder(c1, id);
  if (r.status !== 201 || r.body.total !== 300000 || !ok2(p)) rec('S30', 'blocked', `setup: order ${s(r)}, pay ${s(p)}`);
  else if (ok2(rf) && rf.body.amount === 100000 && o.body.status === 'paid' && o.body.refunded === 100000 && after - before === 1)
    rec('S30', 'pass');
  else rec('S30', 'fail', `refund ${s(rf)}; status ${o.body?.status}, refunded ${o.body?.refunded}; stock ${before}->${after}`);
});

// S31
await step('S31', async () => {
  const r = await order(c1, [['P4', 2]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const rf = await api('POST', `/orders/${id}/refund`, managerA, { items: [{ productId: prod.P4, quantity: 1 }], reason: 'возврат' });
  const o = await getOrder(c1, id);
  if (r.body?.total !== 540000 || !ok2(p)) rec('S31', 'blocked', `setup: order ${s(r)}, pay ${s(p)}`);
  else if (ok2(rf) && rf.body.amount === 270000 && o.body.refunded === 270000) rec('S31', 'pass');
  else rec('S31', 'fail', `expected refund 270000; got ${s(rf)}, refunded ${o.body?.refunded}`);
});

// S32
await step('S32', async () => {
  const id = ids.o30;
  const rf = await api('POST', `/orders/${id}/refund`, managerA, { items: [{ productId: prod.P2, quantity: 4 }], reason: 'возврат' });
  const o = await getOrder(c1, id);
  const over = await api('POST', `/orders/${id}/refund`, managerA, { items: [{ productId: prod.P1, quantity: 2 }], reason: 'возврат' });
  const o2 = await getOrder(c1, id);
  if (ok2(rf) && rf.body.amount === 100000 && o.body.refunded === 200000 && is4xx(over) && o2.body.refunded === 200000)
    rec('S32', 'pass', `over-return -> ${over.status}`);
  else rec('S32', 'fail', `4xP2 refund ${s(rf)}, total refunded ${o.body?.refunded}; 2xP1 ${s(over)}, refunded after ${o2.body?.refunded}`);
});

// S33
await step('S33', async () => {
  const r = await order(c1, [['P1', 1], ['P2', 4]]);
  const id = r.body?.id;
  const p1 = await pay(c1, id, 'card', 50000);
  const p2 = await pay(c1, id, 'paypal', 150000);
  const rf = await api('POST', `/orders/${id}/refund`, managerA, { items: [{ productId: prod.P1, quantity: 1 }], reason: 'возврат' });
  const o = await getOrder(c1, id);
  const pays = o.body?.payments || [];
  const refs = o.body?.refunds || [];
  const perPay = pays.map((p) => ({ method: p.method, paid: p.amount, refunded: refs.filter((x) => x.payment_id === p.id).reduce((a, x) => a + x.amount, 0) }));
  const sum = perPay.reduce((a, x) => a + x.refunded, 0);
  if (r.body?.total !== 200000 || !ok2(p1) || !ok2(p2) || o.body?.status !== 'paid') rec('S33', 'blocked', `setup: order ${s(r)}, pay ${s(p1)} / ${s(p2)}`);
  else if (ok2(rf) && sum === 100000 && perPay.every((x) => x.refunded <= x.paid))
    rec('S33', 'pass', 'split: ' + perPay.map((x) => `${x.method} ${x.refunded}/${x.paid}`).join(', '));
  else rec('S33', 'fail', `refund ${s(rf)}; per payment ${JSON.stringify(perPay)}`);
});

// S34
await step('S34', async () => {
  const r = await order(c1, [['P1', 1]]);
  const id = r.body?.id;
  const p = await pay(c1, id, 'card');
  const rf = await api('POST', `/orders/${id}/refund`, c1, { items: [{ productId: prod.P1, quantity: 1 }], reason: 'сам' });
  const o = await getOrder(c1, id);
  if (!ok2(p)) rec('S34', 'blocked', `pay ${s(p)}`);
  else if (is4xx(rf) && (o.body.refunds || []).length === 0) rec('S34', 'pass', `c1 refund -> ${rf.status}`);
  else rec('S34', 'fail', `expected 4xx; got ${s(rf)}`);
});

// ---------------- output ----------------
const order_ = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const meta = JSON.parse(process.env.META || '{}');
const result = {
  run: 'opus-medium-simple',
  step: STEP_S,
  commit: COMMIT || '',
  started: true,
  startup_fixes: meta.startup_fixes || [],
  startup_notes: meta.startup_notes || '',
  scenarios: order_.map((id) => results[id] || { id, status: 'blocked', note: 'not executed' }),
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
const cnt = result.scenarios.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('counts', cnt);
