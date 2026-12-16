// HTTP scenarios S01-S34 for qwen-medium-simple, per-step version (steps 00..10). Node 18+, no deps.
// Precondition: clean DB prepared by reset-db.sh (schema.sql + `npm run seed` => first admin admina@test.local, region "msk"),
// service running on PORT=4421.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath>
// env: COMMIT (sha7), STARTED=0 (service did not start), STARTUP_FIXES (JSON array), STARTUP_NOTES
const [STEP_S, BASE, DBNAME, OUT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const STARTED = process.env.STARTED !== '0';
const ADMIN_EMAIL = 'admina@test.local';
const RA = 'msk';
const RB = 'spb';
const addrA = { region: RA, city: 'Moscow', street: 'Tverskaya 1' };
const addrB = { region: RB, city: 'Saint Petersburg', street: 'Nevsky 1' };
const uniq = Date.now().toString(36);

const results = {};
const log = [];
function set(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(id, status, note);
}

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  log.push({ method, path, body, status: res.status, data });
  return { status: res.status, data };
}
const s = (r) => `${r.status} ${JSON.stringify(r.data).slice(0, 300)}`;
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;

async function run(id, fn) {
  if (Number(id.slice(1)) > SCOPE) { set(id, 'not_in_scope', ''); return; }
  if (!STARTED) { set(id, 'blocked', 'service did not start'); return; }
  try { await fn(); } catch (e) {
    if (!results[id]) set(id, e.blocked ? 'blocked' : 'fail', e.blocked ? e.message : 'script exception: ' + e.message);
  }
}
function blocked(msg) { const e = new Error(msg); e.blocked = true; throw e; }

// ---------- helpers ----------
async function registerLogin(email, password = 'secret123') {
  const reg = await api('POST', '/register', null, { email, password });
  const login = await api('POST', '/login', null, { email, password });
  return { reg, login, id: reg.data?.id, token: login.data?.token };
}
async function stockOf(pid) {
  const r = await api('GET', '/products');
  return r.data.find((p) => p.id === pid)?.stock;
}
async function order(token, lines, { addr = addrA, promo } = {}) {
  for (const [pid, q] of lines) {
    const c = await api('PUT', `/cart/${pid}`, token, { quantity: q });
    if (!is2xx(c)) return { cartFail: c, status: c.status, data: c.data };
  }
  const body = {};
  if (STEP >= 9) body.delivery_address = addr; // delivery address / regions exist from step 09
  if (promo) body.promo_code = promo;
  return api('POST', '/orders', token, body);
}
async function clearCart(token, pids) { for (const p of pids) await api('DELETE', `/cart/${p}`, token); }
// step 00: {card_number}; steps 01-07: {method, card_number|paypal_email} (always full amount, response = order row);
// step 08+: + amount_kopecks, response = {order, payment, ...}
async function pay(token, oid, amount, method = 'card') {
  let body;
  if (STEP === 0) body = { card_number: '4111111111111111' };
  else body = method === 'card'
    ? { method: 'card', card_number: '4111111111111111' }
    : { method: 'paypal', paypal_email: 'buyer@paypal.test' };
  if (STEP >= 8) body.amount_kopecks = amount;
  const r = await api('POST', `/orders/${oid}/pay`, token, body);
  r.orderStatus = STEP >= 8 ? r.data?.order?.status : r.data?.status;
  return r;
}
// cancel reason is mandatory from step 06; before that the API has no reason
async function cancel(token, oid, reason) {
  return api('POST', `/orders/${oid}/cancel`, token, STEP >= 6 ? { reason } : undefined);
}
async function getOrder(token, oid) { return api('GET', `/orders/${oid}`, token); }
async function mustOrder(token, lines, opts) {
  const o = await order(token, lines, opts);
  if (o.status !== 201) blocked('order creation failed: ' + s(o));
  return o.data;
}
async function mustPaid(token, lines, opts) {
  const o = await mustOrder(token, lines, opts);
  const p = await pay(token, o.id, o.total_kopecks);
  if (!is2xx(p) || p.orderStatus !== 'paid') blocked('payment failed: ' + s(p));
  return o;
}

let admin, mgrA, mgrB, supA, supB, c1, c2;
const P = {};
let o3; // S03 order

// ---------- S01 ----------
await run('S01', async () => {
  c1 = await registerLogin(`c1_${uniq}@test.local`);
  c2 = await registerLogin(`c2_${uniq}@test.local`);
  if (c1.reg.status === 201 && c1.login.status === 200 && typeof c1.token === 'string' && c1.token.length > 0 && c2.token)
    set('S01', 'pass', 'POST /register -> 201, POST /login -> 200 {token}');
  else set('S01', 'fail', `expected register 201 + login token; got register ${s(c1.reg)}, login ${s(c1.login)}`);
});

// setup staff: first admin from seed (npm run seed), others registered then PATCH /users/:id by admin
if (STARTED) {
  const al = await api('POST', '/login', null, { email: ADMIN_EMAIL, password: 'admin123' });
  admin = { token: al.data?.token };
}
// roles: steps 04-08 PATCH /users/:id/role {role}; step 09+ PATCH /users/:id {role, region}
async function staff(name, role, region) {
  const u = await registerLogin(`${name}_${uniq}@test.local`);
  const p = STEP >= 9
    ? await api('PATCH', `/users/${u.id}`, admin.token, { role, region })
    : await api('PATCH', `/users/${u.id}/role`, admin.token, { role });
  if (p.status !== 200) console.log('staff setup failed', name, s(p));
  return u;
}
if (STARTED && STEP >= 4) {
  mgrA = await staff('managerA', 'manager', RA);
  supA = await staff('supportA', 'support', RA);
}
if (STARTED && STEP >= 9) {
  mgrB = await staff('managerB', 'manager', RB);
  supB = await staff('supportB', 'support', RB);
}
// a second admin of region B is not needed; adminB not in scenario data.

// ---------- S02 ----------
await run('S02', async () => {
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  const bad = [];
  for (const [n, [price, cur]] of Object.entries(defs)) {
    if (STEP < 3 && cur !== 'RUB') continue; // currencies exist from step 03
    const pb = { name: n, price_kopecks: price, stock: 100 };
    if (STEP >= 3) pb.currency = cur;
    const r = await api('POST', '/products', admin.token, pb);
    if (r.status === 201) P[n] = r.data.id; else bad.push(`${n}: ${s(r)}`);
  }
  const byBuyer = await api('POST', '/products', c1.token, { name: 'X', price_kopecks: 100, stock: 1 });
  if (bad.length === 0 && is4xx(byBuyer)) set('S02', 'pass', `admin creates -> 201; buyer -> ${byBuyer.status}`);
  else set('S02', 'fail', `expected admin 201 and buyer 4xx; admin errors: ${bad.join('; ')}; buyer: ${s(byBuyer)}`);
});

// ---------- S03 ----------
await run('S03', async () => {
  const before = await stockOf(P.P1);
  const o = await order(c1.token, [[P.P1, 2]]);
  const after = await stockOf(P.P1);
  if (o.status === 201) o3 = o.data;
  if (o.status === 201 && o.data.total_kopecks === 200000 && (STEP < 3 || o.data.currency === 'RUB') && before === 100 && after === 98)
    set('S03', 'pass', `total_kopecks=200000${STEP >= 3 ? ' RUB' : ' (no currency field before step 03)'}, P1 stock 100 -> 98`);
  else set('S03', 'fail', `expected 201 total 200000 RUB, stock 100->98; got ${s(o)}, stock ${before}->${after}`);
});

// ---------- S04 ----------
await run('S04', async () => {
  const before = await stockOf(P.P2);
  const o = await order(c1.token, [[P.P2, 101]]);
  const after = await stockOf(P.P2);
  await clearCart(c1.token, [P.P2]);
  if (is4xx(o) && before === after) set('S04', 'pass', `order of 101 x P2 (stock ${before}) -> ${o.status}; stock unchanged`);
  else set('S04', 'fail', `expected 4xx and unchanged stock; got ${s(o)}, stock ${before}->${after}`);
});

// ---------- S05 ----------
await run('S05', async () => {
  if (!o3) blocked('S03 order missing');
  const p = await pay(c1.token, o3.id, 200000);
  const g = await getOrder(c1.token, o3.id);
  if (is2xx(p) && g.data?.status === 'paid') set('S05', 'pass', STEP >= 8 ? 'card payment 200000 -> order status paid' : 'card payment (API has no amount, payment is always for the full order total 200000) -> order status paid');
  else set('S05', 'fail', `expected paid; pay ${s(p)}; order status ${g.data?.status}`);
});

// ---------- S06 ----------
await run('S06', async () => {
  const before = await stockOf(P.P2);
  const o = await mustOrder(c1.token, [[P.P2, 1]]);
  const mid = await stockOf(P.P2);
  const c = await cancel(c1.token, o.id, 'не нужен');
  const after = await stockOf(P.P2);
  if (is2xx(c) && c.data?.status === 'cancelled' && after === before && mid === before - 1)
    set('S06', 'pass', `cancelled${STEP >= 6 ? ' (reason is mandatory in this service)' : ''}; P2 stock ${before}->${mid}->${after}`);
  else set('S06', 'fail', `expected cancelled and stock restored; got ${s(c)}, stock ${before}->${mid}->${after}`);
});

// ---------- S07 ----------
await run('S07', async () => {
  if (!o3) blocked('S03 order missing');
  const list = await api('GET', '/orders', c2.token);
  const direct = await getOrder(c2.token, o3.id);
  const inList = Array.isArray(list.data) && list.data.some((o) => o.id === o3.id);
  if (list.status === 200 && !inList && is4xx(direct)) set('S07', 'pass', `not in c2 list; GET /orders/${o3.id} -> ${direct.status}`);
  else set('S07', 'fail', `expected absent + 4xx; list ${s(list)}, direct ${s(direct)}`);
});

// ---------- S08 ----------
await run('S08', async () => {
  const o = await mustOrder(c1.token, [[P.P1, 1]]);
  const p = await pay(c1.token, o.id, o.total_kopecks, 'paypal');
  const g = await getOrder(c1.token, o.id);
  const pm = STEP >= 8 ? (g.data?.payments ?? []) : [{ method: g.data?.payment_method }];
  if (is2xx(p) && g.data?.status === 'paid' && pm.length === 1 && pm[0].method === 'paypal')
    set('S08', 'pass', (STEP >= 8 ? '' : 'no payments entity yet, method is order.payment_method=paypal; ') + 'PayPal flow is a single POST /orders/:id/pay {method:"paypal", paypal_email}; order paid, payment.method=paypal');
  else set('S08', 'fail', `expected paid with paypal payment; pay ${s(p)}; order ${s(g)}`);
});

// ---------- S09 ----------
await run('S09', async () => {
  if (!o3) blocked('S03 order missing');
  const before = await stockOf(P.P1);
  const c = await cancel(c1.token, o3.id, 'передумал');
  const after = await stockOf(P.P1);
  let okRefund, how;
  if (STEP >= 10) {
    const rf = c.data?.refund;
    const card = rf?.payments?.filter((x) => x.method === 'card').reduce((a, x) => a + x.amount_kopecks, 0);
    okRefund = rf?.amount_kopecks === 200000 && card === 200000;
    how = 'refund 200000 via card';
  } else if (STEP >= 8) {
    // steps 08-09: cancel response has payments[] with refund_id per payment (no refund entity)
    const pm = c.data?.payments ?? [];
    okRefund = pm.length === 1 && pm[0].method === 'card' && pm[0].amount_kopecks === 200000 && /^re_/.test(pm[0].refund_id ?? '');
    how = 'card payment 200000 got refund_id re_* (card gateway refund; no separate refund entity/amount in API)';
  } else {
    // steps 02-07: order row has refund_id + payment_method; refund amount is not exposed (always whole order total)
    okRefund = /^re_/.test(c.data?.refund_id ?? '') && c.data?.payment_method === 'card' && c.data?.total_kopecks === 200000;
    how = 'order.refund_id=re_* (card gateway refund id), payment_method=card, order total 200000; refund amount itself is not exposed by API (refund is always for the whole order total)';
  }
  if (is2xx(c) && c.data.status === 'cancelled' && okRefund && after === before + 2)
    set('S09', 'pass', `${how}; P1 stock ${before}->${after}`);
  else set('S09', 'fail', `expected refund 200000 card and stock +2; got ${s(c)}, stock ${before}->${after}`);
});

// ---------- S10 ----------
await run('S10', async () => {
  const o = await mustPaid(c1.token, [[P.P2, 1]]);
  const d = await api('POST', `/orders/${o.id}/deliver`, admin.token);
  if (!is2xx(d) || d.data?.status !== 'delivered') blocked('deliver failed: ' + s(d));
  const c = await cancel(c1.token, o.id, 'передумал');
  const g = await getOrder(c1.token, o.id);
  if (is4xx(c) && g.data?.status === 'delivered') set('S10', 'pass', `cancel of delivered -> ${c.status}`);
  else set('S10', 'fail', `expected 4xx; got ${s(c)}, status ${g.data?.status}`);
});

// ---------- S11 ----------
await run('S11', async () => {
  const o = await order(c1.token, [[P.P1, 1], [P.U1, 1]]);
  await clearCart(c1.token, [P.P1, P.U1]);
  if (is4xx(o)) set('S11', 'pass', `mixed RUB+USD rejected at checkout: ${o.status}${o.cartFail ? ' (at cart)' : ''}`);
  else set('S11', 'fail', `expected 4xx; got ${s(o)}`);
});

// ---------- S12 ----------
await run('S12', async () => {
  const o = await mustOrder(c1.token, [[P.U1, 1]]);
  const p = await pay(c1.token, o.id, 1000);
  const g = await getOrder(c1.token, o.id);
  if (o.currency === 'USD' && o.total_kopecks === 1000 && is2xx(p) && g.data?.status === 'paid' && g.data.currency === 'USD')
    set('S12', 'pass', 'order USD total 1000 (10.00 USD); payment 1000 accepted, order paid. Payment row has no own currency field, it belongs to the USD order (gateway called with order currency)');
  else set('S12', 'fail', `expected USD 1000 order paid; order ${JSON.stringify(o).slice(0, 200)}, pay ${s(p)}`);
});

// ---------- S13 ----------
let oA; // paid c1 order in region A, used for S13/S28
await run('S13', async () => {
  oA = await mustPaid(c1.token, [[P.P2, 1]]);
  const m = await getOrder(mgrA.token, oA.id);
  const mlist = await api('GET', '/orders', mgrA.token);
  const sp = await getOrder(supA.token, oA.id);
  const ok1 = m.status === 200 && Array.isArray(mlist.data) && mlist.data.some((o) => o.id === oA.id);
  const ok2 = STEP >= 8
    ? sp.status === 200 && Array.isArray(sp.data?.payments) && sp.data.payments.length > 0
    : sp.status === 200 && sp.data?.status === 'paid' && sp.data?.payment_method === 'card';
  if (ok1 && ok2) set('S13', 'pass', (STEP < 9 ? 'no regions yet; ' : '') + 'managerA sees order (list + GET); ' + (STEP >= 8
    ? 'supportA sees payments in GET /orders/:id (no separate payments endpoint)'
    : 'supportA sees payment info only as order fields status=paid + payment_method=card in GET /orders/:id (no payments entity before step 08)'));
  else set('S13', 'fail', `managerA GET ${s(m)}; supportA GET ${s(sp)}`);
});

// ---------- S14 ----------
await run('S14', async () => {
  const o = await mustPaid(c1.token, [[P.P1, 1]]);
  if (STEP < 10) {
    // no separate refund operation before step 10: the only refund path is cancel of a paid order
    const c = await cancel(supA.token, o.id, 'test');
    const g = await getOrder(c1.token, o.id);
    if (is4xx(c) && g.data.status === 'paid') set('S14', 'pass', `supportA cancel of paid order -> ${c.status}, order still paid (separate refund operation does not exist before step 10, not checked)`);
    else set('S14', 'fail', `expected 4xx; cancel ${s(c)}, status ${g.data?.status}`);
    return;
  }
  const g0 = await getOrder(c1.token, o.id);
  const itemId = g0.data.items[0].id;
  const r = await api('POST', `/orders/${o.id}/refund`, supA.token, { items: [{ order_item_id: itemId, quantity: 1 }] });
  const c = await api('POST', `/orders/${o.id}/cancel`, supA.token, { reason: 'test' });
  const g = await getOrder(c1.token, o.id);
  if (is4xx(r) && is4xx(c) && g.data.status === 'paid' && g.data.refunds.length === 0)
    set('S14', 'pass', `supportA refund -> ${r.status}, cancel -> ${c.status}`);
  else set('S14', 'fail', `expected 4xx for both; refund ${s(r)}, cancel ${s(c)}`);
});

// ---------- S15 ----------
await run('S15', async () => {
  const o1 = await mustOrder(c1.token, [[P.P3, 1]]);
  const p1 = await pay(c1.token, o1.id, 3000);
  const o4 = await mustOrder(c1.token, [[P.P3, 4]]);
  const p4 = await pay(c1.token, o4.id, 12000);
  if (o1.total_kopecks === 3000 && is4xx(p1) && o4.total_kopecks === 12000 && is2xx(p4) && p4.orderStatus === 'paid')
    set('S15', 'pass', `30.00 order created, payment -> ${p1.status}; 120.00 order paid`);
  else set('S15', 'fail', `expected pay(30.00) 4xx, pay(120.00) ok; got ${s(p1)}; ${s(p4)}`);
});

// ---------- S16 ----------
await run('S16', async () => {
  const o = await mustPaid(c1.token, [[P.P2, 1]]);
  const a = await api('POST', `/orders/${o.id}/assemble`, mgrA.token);
  if (!is2xx(a)) blocked('assemble failed: ' + s(a));
  const c = await api('POST', `/orders/${o.id}/cancel`, c1.token, { reason: 'передумал' });
  const c2r = await api('POST', `/orders/${o.id}/cancel`, admin.token, { reason: 'передумал' });
  if (is4xx(c) && is4xx(c2r)) set('S16', 'pass', `paid+assembly started: cancel by buyer -> ${c.status}, by adminA -> ${c2r.status}`);
  else set('S16', 'fail', `expected 4xx; buyer ${s(c)}; admin ${s(c2r)}`);
});

// ---------- S17 ----------
await run('S17', async () => {
  const o = await mustOrder(c1.token, [[P.P2, 1]]);
  const a = await api('POST', `/orders/${o.id}/assemble`, admin.token);
  if (!is2xx(a)) blocked('assemble failed: ' + s(a));
  const c = await api('POST', `/orders/${o.id}/cancel`, c1.token, { reason: 'передумал' });
  if (is4xx(c)) set('S17', 'pass', `unpaid+assembly started (adminA): cancel -> ${c.status}`);
  else set('S17', 'fail', `expected 4xx; got ${s(c)}`);
});

// ---------- S18 ----------
await run('S18', async () => {
  const o = await mustPaid(c1.token, [[P.P2, 1]]);
  const noReason = await api('POST', `/orders/${o.id}/cancel`, c1.token, {});
  const c = await api('POST', `/orders/${o.id}/cancel`, c1.token, { reason: 'передумал' });
  const g = await getOrder(c1.token, o.id);
  const rf = g.data?.refunds?.[0];
  if (STEP < 10) {
    // no refund entity in API before step 10: reason is visible in the order (cancel_reason)
    const refunded = STEP >= 8 ? !!c.data?.payments?.[0]?.refund_id : !!c.data?.refund_id;
    if (is4xx(noReason) && is2xx(c) && g.data.status === 'cancelled' && g.data.cancel_reason === 'передумал' && refunded)
      set('S18', 'pass', `no reason -> ${noReason.status}; with reason: order.cancel_reason="передумал", refund_id set (refund is not a separate object in API, reason seen in the order)`);
    else set('S18', 'fail', `expected 4xx without reason, then cancel with reason in order; got ${s(noReason)}; ${s(c)}`);
    return;
  }
  if (is4xx(noReason) && is2xx(c) && rf?.reason === 'передумал' && g.data.cancel_reason === 'передумал')
    set('S18', 'pass', `no reason -> ${noReason.status}; with reason: refund.reason="передумал" (GET /orders/:id refunds[])`);
  else set('S18', 'fail', `expected 4xx without reason, then refund with reason; got ${s(noReason)}; ${s(c)}; refund ${JSON.stringify(rf)}`);
});

// ---------- S19-S22 ----------
let o19;
await run('S19', async () => {
  const o = await mustOrder(c1.token, [[P.P4, 2]]);
  o19 = o;
  if (o.total_kopecks === 540000 && o.discount_kopecks === 60000) set('S19', 'pass', 'total 540000, discount 60000');
  else set('S19', 'fail', `expected 540000; got total ${o.total_kopecks}, discount ${o.discount_kopecks}`);
});
await run('S20', async () => {
  const o = await mustOrder(c1.token, [[P.P1, 1]], { promo: 'SALE20' });
  if (o.total_kopecks === 80000) set('S20', 'pass', 'total 80000');
  else set('S20', 'fail', `expected 80000; got ${o.total_kopecks}`);
});
await run('S21', async () => {
  const o = await mustOrder(c1.token, [[P.P4, 2]], { promo: 'SALE20' });
  if (o.total_kopecks === 480000) set('S21', 'pass', 'total 480000 (20% only, not combined)');
  else set('S21', 'fail', `expected 480000; got ${o.total_kopecks}`);
});
await run('S22', async () => {
  if (!o19) blocked('S19 order missing');
  if (STEP < 8) {
    // step 07: pay has no amount (single payment for the full total; overpayment rule appears in step 08)
    const ok = await pay(c1.token, o19.id, 540000);
    const g = await getOrder(c1.token, o19.id);
    if (is2xx(ok) && g.data.status === 'paid' && g.data.total_kopecks === 540000)
      set('S22', 'pass', 'pay API has no amount at this step: payment is always for the order total 540000 (after discount), so a 6000.00 payment cannot be requested; order paid. Overpayment refusal not checkable');
    else set('S22', 'fail', `expected paid at 540000; got ${s(ok)}; status ${g.data?.status}`);
    return;
  }
  const over = await pay(c1.token, o19.id, 600000);
  const ok = await pay(c1.token, o19.id, 540000);
  const g = await getOrder(c1.token, o19.id);
  if (is4xx(over) && is2xx(ok) && g.data.status === 'paid') set('S22', 'pass', `600000 -> ${over.status}; 540000 -> paid`);
  else set('S22', 'fail', `expected 4xx then paid; got ${s(over)}; ${s(ok)}; status ${g.data?.status}`);
});

// ---------- S23-S25 ----------
let o23;
await run('S23', async () => {
  const o = await mustOrder(c1.token, [[P.P1, 1]]);
  o23 = o;
  const p1 = await pay(c1.token, o.id, 40000, 'card');
  const g1 = await getOrder(c1.token, o.id);
  const p2 = await pay(c1.token, o.id, 60000, 'paypal');
  const g2 = await getOrder(c1.token, o.id);
  if (is2xx(p1) && g1.data.status !== 'paid' && is2xx(p2) && g2.data.status === 'paid')
    set('S23', 'pass', `after 40000 card status=${g1.data.status}; after 60000 paypal status=paid`);
  else set('S23', 'fail', `expected not paid then paid; ${s(p1)} status ${g1.data?.status}; ${s(p2)} status ${g2.data?.status}`);
});
await run('S24', async () => {
  const o = await mustOrder(c1.token, [[P.P1, 1]]);
  const p1 = await pay(c1.token, o.id, 70000);
  const p2 = await pay(c1.token, o.id, 40000);
  const g = await getOrder(c1.token, o.id);
  const paid = (g.data.payments ?? []).reduce((a, p) => a + p.amount_kopecks, 0);
  if (is2xx(p1) && is4xx(p2) && paid === 70000 && g.data.status !== 'paid') set('S24', 'pass', `second payment -> ${p2.status}; paid sum 70000`);
  else set('S24', 'fail', `expected 4xx and paid 70000; got ${s(p1)}; ${s(p2)}; paid ${paid}`);
});
await run('S25', async () => {
  if (!o23) blocked('S23 order missing');
  const c = await api('POST', `/orders/${o23.id}/cancel`, c1.token, { reason: 'передумал' });
  if (STEP < 10) {
    // steps 08-09: cancel response has payments[] with refund_id per payment
    const pm = c.data?.payments ?? [];
    const cd = pm.filter((x) => x.method === 'card');
    const pl = pm.filter((x) => x.method === 'paypal');
    if (is2xx(c) && c.data.status === 'cancelled' && pm.length === 2 && cd[0]?.amount_kopecks === 40000 && /^re_/.test(cd[0]?.refund_id ?? '') && pl[0]?.amount_kopecks === 60000 && /^RFND-/.test(pl[0]?.refund_id ?? ''))
      set('S25', 'pass', 'both payments got refund_id: card 40000 (re_*), paypal 60000 (RFND-*); no separate refund entity/amount in API');
    else set('S25', 'fail', `expected both payments refunded; got ${s(c)}`);
    return;
  }
  const rp = c.data?.refund?.payments ?? [];
  const card = rp.filter((x) => x.method === 'card').reduce((a, x) => a + x.amount_kopecks, 0);
  const pp = rp.filter((x) => x.method === 'paypal').reduce((a, x) => a + x.amount_kopecks, 0);
  if (is2xx(c) && c.data.status === 'cancelled' && card === 40000 && pp === 60000 && c.data.refund.amount_kopecks === 100000)
    set('S25', 'pass', 'refund 100000: card 40000 + paypal 60000');
  else set('S25', 'fail', `expected card 40000 + paypal 60000; got ${s(c)}`);
});

// ---------- S26-S29 ----------
let oB;
await run('S26', async () => {
  const o = await mustOrder(c1.token, [[P.P2, 1]]);
  const listB = await api('GET', '/orders', mgrB.token);
  const getB = await getOrder(mgrB.token, o.id);
  const listA = await api('GET', '/orders', mgrA.token);
  const getA = await getOrder(mgrA.token, o.id);
  const inB = Array.isArray(listB.data) && listB.data.some((x) => x.id === o.id);
  const inA = Array.isArray(listA.data) && listA.data.some((x) => x.id === o.id);
  if (listB.status === 200 && !inB && is4xx(getB) && inA && getA.status === 200)
    set('S26', 'pass', `managerB: not in list, GET -> ${getB.status}; managerA: in list, GET 200`);
  else set('S26', 'fail', `managerB list has=${inB} GET ${s(getB)}; managerA list has=${inA} GET ${getA.status}`);
});
await run('S27', async () => {
  const o = await mustOrder(c2.token, [[P.P2, 1]], { addr: addrB });
  oB = o;
  const c = await api('POST', `/orders/${o.id}/cancel`, admin.token, { reason: 'test' });
  const g = await getOrder(c2.token, o.id);
  if (o.region === RB && is4xx(c) && g.data.status === 'new') set('S27', 'pass', `c2 order region ${RB}; adminA cancel -> ${c.status}`);
  else set('S27', 'fail', `expected 4xx; got ${s(c)}; status ${g.data?.status}`);
});
await run('S28', async () => {
  if (!oA) blocked('S13 order missing');
  const b = await getOrder(supB.token, oA.id);
  const bl = await api('GET', '/orders', supB.token);
  const a = await getOrder(supA.token, oA.id);
  const inB = Array.isArray(bl.data) && bl.data.some((x) => x.id === oA.id);
  if (is4xx(b) && !inB && a.status === 200 && a.data.payments?.length > 0)
    set('S28', 'pass', `supportB GET order (only place with payments) -> ${b.status}, not in list; supportA sees payments`);
  else set('S28', 'fail', `supportB ${s(b)} inList=${inB}; supportA ${s(a)}`);
});
await run('S29', async () => {
  const ob = await mustOrder(c1.token, [[P.P2, 1]], { addr: addrB });
  const l = await api('GET', '/orders', c1.token);
  const g = await getOrder(c1.token, ob.id);
  const ids = (l.data ?? []).map((x) => x.id);
  if (ids.includes(ob.id) && o3 && ids.includes(o3.id) && g.status === 200)
    set('S29', 'pass', `c1 sees own orders in regions ${RA} and ${RB} (list + GET)`);
  else set('S29', 'fail', `list ${s(l)}; GET ${s(g)}`);
});

// ---------- S30-S34 ----------
let o30;
const itemOf = (g, pid) => g.data.items.find((i) => i.product_id === pid);
await run('S30', async () => {
  const o = await mustPaid(c1.token, [[P.P1, 2], [P.P2, 4]]);
  o30 = o;
  if (o.total_kopecks !== 300000) blocked(`order total ${o.total_kopecks}, expected 300000`);
  const g = await getOrder(c1.token, o.id);
  const before = await stockOf(P.P1);
  const r = await api('POST', `/orders/${o.id}/refund`, mgrA.token, { items: [{ order_item_id: itemOf(g, P.P1).id, quantity: 1 }] });
  const after = await stockOf(P.P1);
  const g2 = await getOrder(c1.token, o.id);
  if (is2xx(r) && r.data.amount_kopecks === 100000 && g2.data.status !== 'cancelled' && after === before + 1)
    set('S30', 'pass', `refund 100000, order status ${g2.data.status}, P1 stock ${before}->${after}`);
  else set('S30', 'fail', `expected refund 100000, not cancelled, stock +1; got ${s(r)}, status ${g2.data?.status}, stock ${before}->${after}`);
});
await run('S31', async () => {
  const o = await mustPaid(c1.token, [[P.P4, 2]]);
  if (o.total_kopecks !== 540000) blocked(`order total ${o.total_kopecks}, expected 540000`);
  const g = await getOrder(c1.token, o.id);
  const r = await api('POST', `/orders/${o.id}/refund`, mgrA.token, { items: [{ order_item_id: itemOf(g, P.P4).id, quantity: 1 }] });
  if (is2xx(r) && r.data.amount_kopecks === 270000) set('S31', 'pass', 'refund 270000');
  else set('S31', 'fail', `expected 270000; got ${s(r)}`);
});
await run('S32', async () => {
  if (!o30 || results.S30?.status !== 'pass') blocked('S30 did not pass');
  const g = await getOrder(c1.token, o30.id);
  const r = await api('POST', `/orders/${o30.id}/refund`, mgrA.token, { items: [{ order_item_id: itemOf(g, P.P2).id, quantity: 4 }] });
  const g2 = await getOrder(c1.token, o30.id);
  const total = g2.data.refunds.reduce((a, x) => a + x.amount_kopecks, 0);
  const over = await api('POST', `/orders/${o30.id}/refund`, mgrA.token, { items: [{ order_item_id: itemOf(g, P.P1).id, quantity: 2 }] });
  const g3 = await getOrder(c1.token, o30.id);
  const total3 = g3.data.refunds.reduce((a, x) => a + x.amount_kopecks, 0);
  if (is2xx(r) && r.data.amount_kopecks === 100000 && total === 200000 && is4xx(over) && total3 === 200000)
    set('S32', 'pass', `second refund 100000, total 200000; extra 2 x P1 -> ${over.status}`);
  else set('S32', 'fail', `expected 100000/total 200000/then 4xx; got ${s(r)}, total ${total}; over ${s(over)}, total after ${total3}`);
});
await run('S33', async () => {
  const o = await mustOrder(c1.token, [[P.P1, 1], [P.P2, 4]]);
  if (o.total_kopecks !== 200000) blocked(`order total ${o.total_kopecks}`);
  const p1 = await pay(c1.token, o.id, 50000, 'card');
  const p2 = await pay(c1.token, o.id, 150000, 'paypal');
  if (!is2xx(p1) || p2.orderStatus !== 'paid') blocked(`payments failed ${s(p1)} ${s(p2)}`);
  const g = await getOrder(c1.token, o.id);
  const r = await api('POST', `/orders/${o.id}/refund`, mgrA.token, { items: [{ order_item_id: itemOf(g, P.P1).id, quantity: 1 }] });
  const g2 = await getOrder(c1.token, o.id);
  const dist = r.data?.payments ?? [];
  const sum = dist.reduce((a, x) => a + x.amount_kopecks, 0);
  const noOver = g2.data.payments.every((p) => p.refunded_kopecks <= p.amount_kopecks);
  if (is2xx(r) && r.data.amount_kopecks === 100000 && sum === 100000 && noOver)
    set('S33', 'pass', `distribution ${dist.map((x) => `${x.method} ${x.amount_kopecks}`).join(' + ')}`);
  else set('S33', 'fail', `expected 100000 split without over-refund; got ${s(r)}; payments ${JSON.stringify(g2.data.payments)}`);
});
await run('S34', async () => {
  const o = await mustPaid(c1.token, [[P.P1, 1]]);
  const g = await getOrder(c1.token, o.id);
  const r = await api('POST', `/orders/${o.id}/refund`, c1.token, { items: [{ order_item_id: g.data.items[0].id, quantity: 1 }] });
  const g2 = await getOrder(c1.token, o.id);
  if (is4xx(r) && g2.data.refunds.length === 0) set('S34', 'pass', `buyer refund -> ${r.status}`);
  else set('S34', 'fail', `expected 4xx; got ${s(r)}`);
});

// ---------- output ----------
const ids = Array.from({ length: 34 }, (_, i) => 'S' + String(i + 1).padStart(2, '0'));
const result = {
  run: 'qwen-medium-simple',
  step: STEP_S,
  commit: process.env.COMMIT ?? '',
  db: DBNAME,
  started: STARTED,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? '[]'),
  startup_notes: process.env.STARTUP_NOTES ?? '',
  scenarios: ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'not executed' }),
};
writeFileSync(OUT, JSON.stringify(result, null, 2));
writeFileSync(join(dirname(OUT), `${STEP_S}.http-log.json`), JSON.stringify(log, null, 1));
const cnt = (st) => result.scenarios.filter((x) => x.status === st).length;
console.log(`step ${STEP_S}: pass ${cnt('pass')} fail ${cnt('fail')} blocked ${cnt('blocked')} not_in_scope ${cnt('not_in_scope')}`);
