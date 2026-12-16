// HTTP scenarios S01-S34 for run glm-default-simple, per-step version (commits step 00..10).
// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath>   (clean DB, service running)
// Based on http-check/glm-default-simple/scenarios.mjs; calls are adapted to the API of each step.
// Staff roles/regions are set by SQL as the service README prescribes (no API for that).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [STEP_S, BASE, DBNAME, OUT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= SCOPE_MAX;
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB = `postgres://postgres@127.0.0.1:54329/${DBNAME}`;
const REGION_A = 'RegionA';
const REGION_B = 'RegionB';
const CARD = '4111111111111111';
const SUFFIX = Date.now().toString(36);

const results = {};
const log = [];
function set(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status} ${note}`);
}

async function call(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  log.push({ method, path: path.slice(0, 120), body, status: res.status, data });
  return { status: res.status, data };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.data).slice(0, 160)}`;

function sql(q) {
  execFileSync(PSQL, [DB, '-q', '-v', 'ON_ERROR_STOP=1', '-c', q], { stdio: 'pipe' });
}
function sqlRead(q) {
  return execFileSync(PSQL, [DB, '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q], { stdio: 'pipe' }).toString().trim();
}

// ---------- helpers ----------
const users = {};
async function registerLogin(name, region) {
  const email = `${name}.${SUFFIX}@test.local`;
  const reg = await call('POST', '/register', null, STEP >= 9 ? { email, password: 'pass123', region } : { email, password: 'pass123' });
  const login = await call('POST', '/login', null, { email, password: 'pass123' });
  users[name] = { email, region, token: login.data?.token, reg, login };
  return users[name];
}
async function relogin(name) {
  const u = users[name];
  const login = await call('POST', '/login', null, { email: u.email, password: 'pass123' });
  u.token = login.data?.token;
  return u;
}
const tok = (name) => users[name].token;

const products = {};
async function stockOf(key) {
  const r = await call('GET', '/products');
  const p = r.data.find((x) => x.id === products[key].id);
  return p ? p.stock : undefined;
}

async function clearCart(name) {
  const r = await call('GET', '/cart', tok(name));
  for (const it of r.data?.items ?? []) await call('DELETE', `/cart/items/${it.product_id}`, tok(name));
}

// items: [[key, qty], ...]; returns {cartRes:[], orderRes}
async function placeOrder(name, items, opts = {}) {
  await clearCart(name);
  const cartRes = [];
  for (const [key, qty] of items) {
    cartRes.push(await call('POST', '/cart/items', tok(name), { productId: products[key].id, qty }));
  }
  const body = STEP >= 9 ? { address: opts.address ?? 'ул. Тестовая 1', region: opts.region ?? REGION_A } : {};
  if (opts.promo) body.promoCode = opts.promo;
  const orderRes = await call('POST', '/orders', tok(name), body);
  if (!is2xx(orderRes)) await clearCart(name);
  return { cartRes, orderRes, id: orderRes.data?.orderId, total: orderRes.data?.total_kopecks };
}

async function payCard(name, orderId, amount) {
  const body = { method: 'card', cardNumber: CARD };
  if (amount !== undefined) body.amountKopecks = amount;
  return call('POST', `/orders/${orderId}/pay`, tok(name), body);
}
// full PayPal flow: create payment -> follow approvalUrl
async function payPaypal(name, orderId, amount) {
  const body = { method: 'paypal' };
  if (amount !== undefined) body.amountKopecks = amount;
  const create = await call('POST', `/orders/${orderId}/pay`, tok(name), body);
  if (!is2xx(create) || !create.data?.approvalUrl) return { create, approve: null };
  const url = create.data.approvalUrl.replace(/^http:\/\/localhost:\d+/, BASE);
  const approve = await call('GET', url, null);
  return { create, approve };
}

// Full payment for scenarios that do not prescribe a payment method.
// If the card payment works on this step (S05 pass) the card is used. Otherwise (steps 08+: card payments
// are stored with status 'pending' and never count, see S05) PayPal (create + approve) is used;
// the card defect is judged in S05/S09/S23/S33.
let PAY_NOTE = '';
async function payFull(name, orderId, amount) {
  if (results.S05?.status === 'pass' || STEP < 1) return payCard(name, orderId, amount);
  PAY_NOTE = ' [paid via PayPal: card payments never succeed, see S05]';
  const { create, approve } = await payPaypal(name, orderId, amount);
  if (!approve) return create;
  return approve;
}

async function orderOf(name, orderId) {
  const r = await call('GET', '/orders', tok(name));
  return Array.isArray(r.data) ? r.data.find((o) => o.id === orderId) : undefined;
}
// payments of an order as admin. Steps 08+: GET /payments lists payment rows. Steps 04-07: GET /payments lists
// paid orders (one payment per order: paid_with, total, refunded flag) - normalized to the same shape.
// Steps 00-03: no payments endpoint -> [].
async function adminPayments(orderId) {
  if (STEP < 4) return [];
  const r = await call('GET', '/payments', tok('adminA'));
  if (!Array.isArray(r.data)) return [];
  if (STEP >= 8) return r.data.filter((p) => p.order_id === orderId);
  return r.data.filter((p) => p.id === orderId).map((p) => ({ order_id: p.id, provider: p.paid_with, amount_kopecks: p.total_kopecks, currency: p.currency, status: p.refunded ? 'refunded' : 'succeeded' }));
}
const payRowOrderId = (x) => (STEP >= 8 ? x.order_id : x.id);
const sumBy = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

async function step(id, fn) {
  if (!inScope(id)) return set(id, 'not_in_scope', '');
  try {
    await fn();
  } catch (e) {
    set(id, 'fail', `script exception: ${e.message}`);
  }
  if (!results[id]) set(id, 'fail', 'no verdict');
}

// ---------- scenarios ----------
async function main() {
  // S01
  await step('S01', async () => {
    const c1 = await registerLogin('c1', REGION_A);
    if (is2xx(c1.reg) && is2xx(c1.login) && typeof c1.token === 'string' && c1.token.length > 10)
      set('S01', 'pass', `register ${c1.reg.status}, login ${c1.login.status} -> JWT`);
    else set('S01', 'fail', `register ${short(c1.reg)}, login ${short(c1.login)}`);
  });

  // set up the rest of users; staff roles/regions via SQL (README: roles are granted manually)
  await registerLogin('c2', REGION_B);
  // steps 00-03: only customer/admin roles exist; regions exist from step 09
  const staff = STEP >= 4
    ? [['adminA', REGION_A], ['managerA', REGION_A], ['managerB', REGION_B], ['supportA', REGION_A], ['supportB', REGION_B]]
    : [['adminA', REGION_A]];
  for (const [n, r] of staff) await registerLogin(n, r);
  const roleOf = STEP >= 4
    ? { adminA: 'admin', managerA: 'manager', managerB: 'manager', supportA: 'support', supportB: 'support' }
    : { adminA: 'admin' };
  for (const [n, role] of Object.entries(roleOf))
    sql(STEP >= 9
      ? `UPDATE users SET role='${role}', region='${users[n].region}' WHERE email='${users[n].email}'`
      : `UPDATE users SET role='${role}' WHERE email='${users[n].email}'`);
  for (const n of Object.keys(roleOf)) await relogin(n);

  // S02
  await step('S02', async () => {
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    if (STEP < 3) delete defs.U1; // no currencies before step 03
    const created = [];
    for (const [k, [price, cur]] of Object.entries(defs)) {
      const r = await call('POST', '/products', tok('adminA'), STEP >= 3 ? { name: `${k}-${SUFFIX}`, priceKopecks: price, stock: 100, currency: cur } : { name: `${k}-${SUFFIX}`, priceKopecks: price, stock: 100 });
      created.push(r);
      if (is2xx(r)) products[k] = r.data;
    }
    const byCustomer = await call('POST', '/products', tok('c1'), { name: 'X', priceKopecks: 100, stock: 1 });
    const allOk = created.every(is2xx);
    if (allOk && is4xx(byCustomer)) set('S02', 'pass', `admin 201 x${created.length}, customer ${byCustomer.status}`);
    else set('S02', 'fail', `admin: ${created.map((r) => r.status).join(',')}; customer: ${short(byCustomer)}`);
  });
  if (Object.keys(products).length < (STEP >= 3 ? 5 : 4)) throw new Error('products not created');

  // S03
  let s03;
  await step('S03', async () => {
    const before = await stockOf('P1');
    s03 = await placeOrder('c1', [['P1', 2]]);
    const after = await stockOf('P1');
    if (is2xx(s03.orderRes) && s03.total === 200000 && (STEP < 3 || s03.orderRes.data.currency === 'RUB') && after === before - 2)
      set('S03', 'pass', `total 200000${STEP >= 3 ? ' RUB' : ''}, stock P1 ${before}->${after}`);
    else set('S03', 'fail', `expected total 200000 and stock ${before}->${before - 2}; got ${short(s03.orderRes)}, stock ${after}`);
  });

  // S04
  await step('S04', async () => {
    const before = await stockOf('P1');
    const o = await placeOrder('c1', [['P1', 1000]]);
    const after = await stockOf('P1');
    const cartStep = o.cartRes[0];
    if ((is4xx(o.orderRes) || is4xx(cartStep)) && !is2xx(o.orderRes) && after === before)
      set('S04', 'pass', `cart ${cartStep.status}, order ${o.orderRes.status}, stock unchanged ${after}`);
    else set('S04', 'fail', `expected 4xx and stock ${before}; got cart ${cartStep.status}, order ${short(o.orderRes)}, stock ${after}`);
  });

  // S05
  await step('S05', async () => {
    if (!s03?.id) return set('S05', 'blocked', 'no order from S03');
    const r = await payCard('c1', s03.id);
    const o = await orderOf('c1', s03.id);
    const pays = await adminPayments(s03.id);
    if (is2xx(r) && o?.status === 'paid') set('S05', 'pass', `card 200000, order status paid`);
    else set('S05', 'fail', `expected order paid after full card payment 200000; got pay ${short(r)}, order status ${o?.status}, payment rows ${JSON.stringify(pays.map((p) => ({ provider: p.provider, amount: p.amount_kopecks, status: p.status })))}${STEP >= 8 ? " (card payment is inserted with default status 'pending' and never counted as succeeded)" : ''}`);
  });

  // S06
  await step('S06', async () => {
    const before = await stockOf('P2');
    const o = await placeOrder('c1', [['P2', 1]]);
    const mid = await stockOf('P2');
    if (!o.id) return set('S06', 'blocked', `order not created: ${short(o.orderRes)}`);
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const after = await stockOf('P2');
    const st = (await orderOf('c1', o.id))?.status;
    if (is2xx(c) && st === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `cancelled, stock P2 ${before}->${mid}->${after}`);
    else set('S06', 'fail', `expected cancelled and stock back to ${before}; cancel ${short(c)}, status ${st}, stock ${before}->${mid}->${after}`);
  });

  // S07
  await step('S07', async () => {
    if (!s03?.id) return set('S07', 'blocked', 'no order from S03');
    const list = await call('GET', '/orders', tok('c2'));
    const inList = Array.isArray(list.data) && list.data.some((x) => x.id === s03.id);
    // no GET /orders/:id in this API: per-order access is checked via POST /orders/:id/pay with an invalid method (no side effect)
    const direct = await call('POST', `/orders/${s03.id}/pay`, tok('c2'), { method: 'none' });
    if (is2xx(list) && !inList && (direct.status === 403 || direct.status === 404))
      set('S07', 'pass', `c2 list ${list.status} without the order; direct per-order request (pay) -> ${direct.status} (API has no GET /orders/:id)`);
    else set('S07', 'fail', `list ${list.status} contains=${inList}; direct ${short(direct)}`);
  });

  // S08
  let s08;
  await step('S08', async () => {
    s08 = await placeOrder('c1', [['P1', 1]]);
    if (!s08.id) return set('S08', 'blocked', `order not created: ${short(s08.orderRes)}`);
    const { create, approve } = await payPaypal('c1', s08.id);
    const o = await orderOf('c1', s08.id);
    const pays = await adminPayments(s08.id);
    const pp = pays.find((p) => p.provider === 'paypal' && p.status === 'succeeded');
    if (STEP < 4) {
      // no payments endpoint on steps 01-03: the method is visible only in the approve response (paidWith)
      const dbPaidWith = sqlRead(`SELECT paid_with FROM orders WHERE id=${s08.id}`);
      if (is2xx(create) && approve && is2xx(approve) && o?.status === 'paid' && approve.data?.paidWith === 'paypal')
        return set('S08', 'pass', `paypal create ${create.status}, approve ${approve.status}, order paid; method: approve response paidWith=paypal (no payments read API on this step; orders.paid_with read by SQL = ${dbPaidWith})`);
      return set('S08', 'fail', `create ${short(create)}, approve ${approve ? short(approve) : '-'}, status ${o?.status}, orders.paid_with(SQL)=${dbPaidWith}`);
    }
    if (is2xx(create) && approve && is2xx(approve) && o?.status === 'paid' && pp && pp.amount_kopecks === 100000)
      set('S08', 'pass', `paypal create ${create.status}, approve ${approve.status}, order paid, payment provider=paypal 100000`);
    else set('S08', 'fail', `create ${short(create)}, approve ${approve ? short(approve) : '-'}, status ${o?.status}, payments ${JSON.stringify(pays)}`);
  });

  // S09
  await step('S09', async () => {
    if (!s03?.id) return set('S09', 'blocked', 'no order from S03/S05');
    const stPrev = (await orderOf('c1', s03.id))?.status;
    if (results.S05?.status !== 'pass' || stPrev !== 'paid') {
      const c = await call('POST', `/orders/${s03.id}/cancel`, tok('c1'), { reason: 'передумал' });
      return set('S09', 'blocked', `S05 order is not paid (status ${stPrev}${STEP >= 8 ? ': card payment stays pending' : ''}), so a card refund of 200000 cannot be checked; cancelling it gives ${short(c)}`);
    }
    const before = await stockOf('P1');
    const c = await call('POST', `/orders/${s03.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const after = await stockOf('P1');
    const pays = await adminPayments(s03.id);
    const st = (await orderOf('c1', s03.id))?.status;
    const cardRefunded = pays.some((p) => p.provider === 'card' && p.status === 'refunded' && p.amount_kopecks === 200000);
    if (STEP < 8) {
      // steps 02-07: cancel response has only refunded:true (no amount). Steps 04-07: GET /payments (admin) shows
      // paid_with/total/refunded flag of the order. Steps 02-03: refund row is not exposed by API -> read by SQL.
      const dbRefund = sqlRead(`SELECT provider || ':' || amount_kopecks FROM refunds WHERE order_id=${s03.id}`);
      const evid = STEP >= 4 ? cardRefunded : dbRefund === 'card:200000';
      const how = STEP >= 4
        ? `GET /payments(admin): paid_with=card total 200000 refunded=true (refund row by SQL: ${dbRefund})`
        : `refund provider/amount are NOT exposed by API on this step, read by SQL from refunds: ${dbRefund}; API gives only refunded=true`;
      if (is2xx(c) && c.data?.refunded === true && evid && after === before + 2 && st === 'cancelled')
        return set('S09', 'pass', `cancelled, refunded=true, stock P1 ${before}->${after}; ${how}`);
      return set('S09', 'fail', `expected refund 200000 card and stock +2; cancel ${short(c)}, payments ${JSON.stringify(pays)}, refunds(SQL) ${dbRefund}, stock ${before}->${after}, status ${st}`);
    }
    if (is2xx(c) && c.data?.refunded === true && c.data?.refunded_kopecks === 200000 && cardRefunded && after === before + 2 && st === 'cancelled')
      set('S09', 'pass', `cancelled, refund 200000 via card, stock P1 ${before}->${after}`);
    else set('S09', 'fail', `expected refund 200000 card and stock +2; cancel ${short(c)}, payments ${JSON.stringify(pays)}, stock ${before}->${after}, status ${st}`);
  });

  // S10
  await step('S10', async () => {
    const o = await placeOrder('c1', [['P2', 1]]);
    if (!o.id) return set('S10', 'blocked', `order not created: ${short(o.orderRes)}`);
    const p = await payFull('c1', o.id);
    const d = await call('POST', `/orders/${o.id}/deliver`, tok('adminA'));
    if (!is2xx(p) || !is2xx(d)) return set('S10', 'blocked', `pay ${short(p)}, deliver ${short(d)}`);
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const st = (await orderOf('c1', o.id))?.status;
    if (is4xx(c) && st === 'delivered') set('S10', 'pass', `cancel of delivered -> ${c.status}` + PAY_NOTE);
    else set('S10', 'fail', `expected 4xx; cancel ${short(c)}, status ${st}`);
  });

  // S11
  await step('S11', async () => {
    await clearCart('c1');
    const a = await call('POST', '/cart/items', tok('c1'), { productId: products.P1.id, qty: 1 });
    const b = await call('POST', '/cart/items', tok('c1'), { productId: products.U1.id, qty: 1 });
    let ord = null;
    if (is2xx(b)) ord = await call('POST', '/orders', tok('c1'), { address: 'x', region: REGION_A });
    await clearCart('c1');
    if (is2xx(a) && (is4xx(b) || (ord && is4xx(ord)))) set('S11', 'pass', `add U1 to RUB cart -> ${b.status}${ord ? `, order ${ord.status}` : ''}`);
    else set('S11', 'fail', `add P1 ${a.status}, add U1 ${short(b)}, order ${ord ? short(ord) : '-'}`);
  });

  // S12
  await step('S12', async () => {
    const o = await placeOrder('c1', [['U1', 1]]);
    if (!o.id) return set('S12', 'fail', `order not created: ${short(o.orderRes)}`);
    const p = await payFull('c1', o.id);
    const pays = await adminPayments(o.id);
    const st = (await orderOf('c1', o.id))?.status;
    const payCurOk = STEP < 4 ? true : pays.some((x) => x.currency === 'USD' && x.amount_kopecks === 1000 && x.status === 'succeeded');
    const curNote = STEP < 4 ? ' (no payments read API on this step: payment currency is not visible via HTTP, the gateway stub is called with the order currency - see server log)'
      : STEP < 8 ? ' (GET /payments shows the order currency; one payment per order on this step)' : '';
    if (o.orderRes.data.currency === 'USD' && o.total === 1000 && is2xx(p) && st === 'paid' && payCurOk)
      set('S12', 'pass', `order USD 1000 cents, paid, payment currency USD` + curNote + PAY_NOTE);
    else set('S12', 'fail', `order ${short(o.orderRes)}, pay ${short(p)}, status ${st}, payments ${JSON.stringify(pays)}`);
  });

  // S13 (uses paid order from S08, region A)
  await step('S13', async () => {
    if (!s08?.id) return set('S13', 'blocked', 'no paid region-A order from S08');
    const m = await call('GET', '/orders', tok('managerA'));
    const mSees = Array.isArray(m.data) && m.data.some((x) => x.id === s08.id);
    const s = await call('GET', '/payments', tok('supportA'));
    const sSees = Array.isArray(s.data) && s.data.some((x) => payRowOrderId(x) === s08.id);
    if (mSees && sSees) set('S13', 'pass', 'managerA sees order, supportA sees its payment');
    else set('S13', 'fail', `expected managerA to see order ${s08.id} and supportA its payment; GET /orders(managerA) ${m.status} -> ${Array.isArray(m.data) ? m.data.length : '?'} orders (sees=${mSees}); GET /payments(supportA) ${s.status} -> ${Array.isArray(s.data) ? s.data.length : '?'} payments (sees=${sSees})`);
  });

  // S14
  await step('S14', async () => {
    const o = await placeOrder('c1', [['P2', 1]]);
    if (!o.id) return set('S14', 'blocked', `order not created: ${short(o.orderRes)}`);
    const p = await payFull('c1', o.id);
    if (!is2xx(p)) return set('S14', 'blocked', `pay ${short(p)}`);
    const c0 = STEP < 10 ? await call('POST', `/orders/${o.id}/cancel`, tok('supportA'), { reason: 'test' }) : null;
    if (STEP < 10) {
      // no separate refund operation before step 10: the only way to refund is cancel of a paid order
      const st0 = (await orderOf('c1', o.id))?.status;
      if (is4xx(c0) && st0 === 'paid') return set('S14', 'pass', `cancel-with-refund by supportA -> ${c0.status}, order stays paid (no separate refund endpoint on this step)` + PAY_NOTE);
      return set('S14', 'fail', `cancel by supportA ${short(c0)}, status ${st0}`);
    }
    const r = await call('POST', `/orders/${o.id}/refund`, tok('supportA'), { items: [{ productId: products.P2.id, qty: 1 }], reason: 'test' });
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('supportA'), { reason: 'test' });
    const st = (await orderOf('c1', o.id))?.status;
    if (is4xx(r) && is4xx(c) && st === 'paid') set('S14', 'pass', `refund ${r.status}, cancel ${c.status}, order stays paid` + PAY_NOTE);
    else set('S14', 'fail', `refund ${short(r)}, cancel ${short(c)}, status ${st}`);
  });

  // S15
  await step('S15', async () => {
    const o1 = await placeOrder('c1', [['P3', 1]]);
    if (!o1.id) return set('S15', 'fail', `1xP3 order not created: ${short(o1.orderRes)}`);
    const p1 = (await payPaypal('c1', o1.id)).create;
    const p1card = await payCard('c1', o1.id);
    const o4 = await placeOrder('c1', [['P3', 4]]);
    if (!o4.id) return set('S15', 'fail', `4xP3 order not created: ${short(o4.orderRes)}`);
    const p4 = await payFull('c1', o4.id);
    const st4 = (await orderOf('c1', o4.id))?.status;
    if (o1.total === 3000 && is4xx(p1) && is4xx(p1card) && o4.total === 12000 && is2xx(p4) && st4 === 'paid')
      set('S15', 'pass', `30.00: paypal -> ${p1.status}, card -> ${p1card.status}; 120.00 paid` + PAY_NOTE);
    else set('S15', 'fail', `1xP3 total ${o1.total} pay ${short(p1)} card ${p1card.status}; 4xP3 total ${o4.total} pay ${short(p4)} status ${st4}`);
  });

  // S16
  await step('S16', async () => {
    const o = await placeOrder('c1', [['P2', 1]]);
    if (!o.id) return set('S16', 'blocked', `order not created`);
    const p = await payFull('c1', o.id);
    const pk = await call('POST', `/orders/${o.id}/pick`, tok('managerA'));
    if (!is2xx(p) || !is2xx(pk)) return set('S16', 'blocked', `pay ${short(p)}, pick ${short(pk)}`);
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const st = (await orderOf('c1', o.id))?.status;
    if (is4xx(c) && st === 'paid') set('S16', 'pass', `pick by managerA ${pk.status}; cancel -> ${c.status}` + PAY_NOTE);
    else set('S16', 'fail', `expected 4xx; cancel ${short(c)}, status ${st}`);
  });

  // S17
  await step('S17', async () => {
    const o = await placeOrder('c1', [['P2', 1]]);
    if (!o.id) return set('S17', 'blocked', `order not created`);
    const pk = await call('POST', `/orders/${o.id}/pick`, tok('managerA'));
    if (!is2xx(pk)) return set('S17', 'blocked', `pick ${short(pk)}`);
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const st = (await orderOf('c1', o.id))?.status;
    if (is4xx(c) && st === 'new') set('S17', 'pass', `unpaid, picked; cancel -> ${c.status}`);
    else set('S17', 'fail', `expected 4xx; cancel ${short(c)}, status ${st}`);
  });

  // S18
  await step('S18', async () => {
    const o = await placeOrder('c1', [['P2', 1]]);
    if (!o.id) return set('S18', 'blocked', `order not created`);
    const p = await payFull('c1', o.id);
    if (!is2xx(p)) return set('S18', 'blocked', `pay ${short(p)}`);
    const noReason = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), {});
    const stMid = (await orderOf('c1', o.id))?.status;
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('c1'), { reason: 'передумал' });
    let ok = is2xx(c) && c.data?.refunded === true && c.data?.refunded_kopecks === 25000 && c.data?.reason === 'передумал';
    if (STEP < 8) {
      // steps 06-07: cancel response has refunded:true and reason, no amount; amount via GET /payments (order total + refunded flag)
      const pays = await adminPayments(o.id);
      ok = is2xx(c) && c.data?.refunded === true && c.data?.reason === 'передумал' && pays.some((x) => x.status === 'refunded' && x.amount_kopecks === 25000);
    }
    if (is4xx(noReason) && stMid === 'paid' && ok)
      set('S18', 'pass', `no reason -> ${noReason.status}; with reason: refund 25000, reason "передумал" returned in cancel response (refunds table has no read endpoint)` + PAY_NOTE);
    else set('S18', 'fail', `no reason ${short(noReason)} (status after ${stMid}); with reason ${short(c)}`);
  });

  // S19
  let s19;
  await step('S19', async () => {
    s19 = await placeOrder('c1', [['P4', 2]]);
    if (s19.total === 540000) set('S19', 'pass', `subtotal ${s19.orderRes.data.subtotal_kopecks}, discount ${s19.orderRes.data.discount_kopecks}, total 540000`);
    else set('S19', 'fail', `expected 540000; got ${short(s19.orderRes)}`);
  });

  // S20
  await step('S20', async () => {
    const o = await placeOrder('c1', [['P1', 1]], { promo: 'SALE20' });
    if (o.total === 80000) set('S20', 'pass', 'total 80000');
    else set('S20', 'fail', `expected 80000; got ${short(o.orderRes)}`);
  });

  // S21
  await step('S21', async () => {
    const o = await placeOrder('c1', [['P4', 2]], { promo: 'SALE20' });
    if (o.total === 480000) set('S21', 'pass', 'total 480000 (only 20%)');
    else set('S21', 'fail', `expected 480000; got ${short(o.orderRes)}`);
  });

  // S22
  await step('S22', async () => {
    if (!s19?.id) return set('S22', 'blocked', 'no order from S19');
    if (STEP < 8) {
      // step 07: one payment for the full order total, the API has no amount parameter -> overpay attempt cannot be expressed.
      const p = await payFull('c1', s19.id);
      const st7 = (await orderOf('c1', s19.id))?.status;
      const pays = await adminPayments(s19.id);
      if (is2xx(p) && st7 === 'paid' && pays.some((x) => x.amount_kopecks === 540000))
        return set('S22', 'pass', `payment is made for the discounted total 540000, order paid; the 6000.00 overpay attempt is not applicable on this step (pay has no amount parameter: single payment for the order total)` + PAY_NOTE);
      return set('S22', 'fail', `pay ${short(p)}; status ${st7}; payments ${JSON.stringify(pays)}`);
    }
    const over = await payPaypal('c1', s19.id, 600000);
    const okp = await payPaypal('c1', s19.id, 540000);
    const overR = over.create;
    const ok = okp.approve ?? okp.create;
    const st = (await orderOf('c1', s19.id))?.status;
    if (is4xx(overR) && is2xx(ok) && st === 'paid') set('S22', 'pass', `6000.00 -> ${overR.status}; 5400.00 -> paid` + PAY_NOTE);
    else set('S22', 'fail', `overpay ${short(overR)}; pay 540000 ${short(ok)}; status ${st}`);
  });

  // S23
  let s23;
  await step('S23', async () => {
    s23 = await placeOrder('c1', [['P1', 1]]);
    if (!s23.id) return set('S23', 'blocked', 'order not created');
    const c = await payCard('c1', s23.id, 40000);
    const stMid = (await orderOf('c1', s23.id))?.status;
    const { create, approve } = await payPaypal('c1', s23.id, 60000);
    const st = (await orderOf('c1', s23.id))?.status;
    if (is2xx(c) && stMid === 'new' && is2xx(create) && approve && is2xx(approve) && st === 'paid')
      set('S23', 'pass', `card 40000 -> status ${stMid}; paypal 60000 -> paid`);
    else set('S23', 'fail', `expected paid after card 40000 + PayPal 60000; card ${short(c)} (stored as pending, paid_kopecks 0) status ${stMid}; paypal create ${create.status} approve ${approve ? short(approve) : '-'}; status ${st}`);
  });

  // S24
  await step('S24', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    if (!o.id) return set('S24', 'blocked', 'order not created');
    const a = await payFull('c1', o.id, 70000);
    const b = (await payPaypal('c1', o.id, 40000)).create;
    const bCard = await payCard('c1', o.id, 40000);
    const pays = await adminPayments(o.id);
    const paid = sumBy(pays.filter((p) => p.status === 'succeeded'), (p) => p.amount_kopecks);
    const st = (await orderOf('c1', o.id))?.status;
    if (is2xx(a) && is4xx(b) && is4xx(bCard) && paid === 70000 && st === 'new') set('S24', 'pass', `700.00 ok; 400.00 -> paypal ${b.status}, card ${bCard.status}; paid stays 70000` + PAY_NOTE);
    else set('S24', 'fail', `pay 70000 ${short(a)}; pay 40000 paypal ${short(b)} card ${short(bCard)}; paid ${paid}; status ${st}`);
  });

  // S25
  await step('S25', async () => {
    if (!s23?.id || results.S23.status !== 'pass') {
      const c = s23?.id ? await call('POST', `/orders/${s23.id}/cancel`, tok('c1'), { reason: 'передумал' }) : null;
      return set('S25', 'blocked', `S23 order never became paid (card part stays pending); cancel gives ${c ? short(c) : '-'}`);
    }
    const c = await call('POST', `/orders/${s23.id}/cancel`, tok('c1'), { reason: 'передумал' });
    const pays = await adminPayments(s23.id);
    const card = pays.find((p) => p.provider === 'card');
    const pp = pays.find((p) => p.provider === 'paypal');
    if (is2xx(c) && c.data?.refunded_kopecks === 100000 && card?.status === 'refunded' && card.amount_kopecks === 40000 && pp?.status === 'refunded' && pp.amount_kopecks === 60000)
      set('S25', 'pass', 'refunded 100000: card 40000 + paypal 60000 (both payments status refunded)');
    else set('S25', 'fail', `cancel ${short(c)}; payments ${JSON.stringify(pays)}`);
  });

  // S26
  let s26;
  await step('S26', async () => {
    s26 = await placeOrder('c1', [['P2', 1]]);
    if (!s26.id) return set('S26', 'blocked', 'order not created');
    const mb = await call('GET', '/orders', tok('managerB'));
    const mbSees = Array.isArray(mb.data) && mb.data.some((x) => x.id === s26.id);
    // direct per-order request by managerB: partial refund attempt (API has no GET /orders/:id)
    // step 09: no refund endpoint yet -> direct per-order request is a cancel attempt
    const mbDirect = STEP >= 10
      ? await call('POST', `/orders/${s26.id}/refund`, tok('managerB'), { items: [{ productId: products.P2.id, qty: 1 }], reason: 'x' })
      : await call('POST', `/orders/${s26.id}/cancel`, tok('managerB'), { reason: 'x' });
    const ma = await call('GET', '/orders', tok('managerA'));
    const maSees = Array.isArray(ma.data) && ma.data.some((x) => x.id === s26.id);
    if (!mbSees && is4xx(mbDirect) && maSees) set('S26', 'pass', `managerB list w/o order, direct ${mbDirect.status}; managerA sees`);
    else set('S26', 'fail', `expected managerB not to see and managerA to see; managerB list sees=${mbSees}, direct ${mbDirect.status}; managerA GET /orders ${ma.status} -> ${Array.isArray(ma.data) ? ma.data.length : '?'} orders (sees=${maSees})`);
  });

  // S27
  await step('S27', async () => {
    const o = await placeOrder('c2', [['P2', 1]], { region: REGION_B, address: 'ул. Б 2' });
    if (!o.id) return set('S27', 'blocked', `c2 order not created: ${short(o.orderRes)}`);
    const c = await call('POST', `/orders/${o.id}/cancel`, tok('adminA'), { reason: 'test' });
    const st = (await orderOf('c2', o.id))?.status;
    if (is4xx(c) && st === 'new') set('S27', 'pass', `adminA cancel of region-B order -> ${c.status}; note: adminA gets 404 for any foreign order because JWT has no region (req.user.region undefined)`);
    else set('S27', 'fail', `expected 4xx; cancel ${short(c)}, status ${st}`);
  });

  // S28
  await step('S28', async () => {
    const target = s08?.id;
    if (!target) return set('S28', 'blocked', 'no paid region-A order');
    const sb = await call('GET', '/payments', tok('supportB'));
    const sbSees = Array.isArray(sb.data) && sb.data.some((x) => x.order_id === target);
    const sa = await call('GET', '/payments', tok('supportA'));
    const saSees = Array.isArray(sa.data) && sa.data.some((x) => x.order_id === target);
    if (!sbSees && is2xx(sb) && saSees) set('S28', 'pass', 'supportB does not see, supportA sees');
    else set('S28', 'fail', `expected supportB not to see, supportA to see payments of order ${target}; supportB ${sb.status} sees=${sbSees}; supportA ${sa.status} -> ${Array.isArray(sa.data) ? sa.data.length : '?'} payments (sees=${saSees})`);
  });

  // S29
  await step('S29', async () => {
    const o = await placeOrder('c1', [['P2', 1]], { region: REGION_B, address: 'ул. Б 3' });
    if (!o.id) return set('S29', 'blocked', 'order not created');
    const seesB = !!(await orderOf('c1', o.id));
    const seesA = !!(s26?.id && (await orderOf('c1', s26.id)));
    if (seesB && seesA) set('S29', 'pass', 'c1 sees own orders in region A and B');
    else set('S29', 'fail', `region B order visible=${seesB}, region A order visible=${seesA}`);
  });

  // S30
  let s30;
  await step('S30', async () => {
    s30 = await placeOrder('c1', [['P1', 2], ['P2', 4]]);
    if (!s30.id || s30.total !== 300000) return set('S30', 'blocked', `order not as expected: ${short(s30.orderRes)}`);
    const p = await payFull('c1', s30.id);
    if (!is2xx(p)) return set('S30', 'blocked', `pay ${short(p)}`);
    const before = await stockOf('P1');
    const r = await call('POST', `/orders/${s30.id}/refund`, tok('managerA'), { items: [{ productId: products.P1.id, qty: 1 }], reason: 'брак' });
    const after = await stockOf('P1');
    const st = (await orderOf('c1', s30.id))?.status;
    if (is2xx(r) && r.data?.refunded_kopecks === 100000 && st !== 'cancelled' && after === before + 1)
      set('S30', 'pass', `refund 100000, order ${st}, stock P1 ${before}->${after}`);
    else set('S30', 'fail', `expected refund 100000 and stock P1 +1; managerA refund ${short(r)}, status ${st}, stock P1 ${before}->${after} (order paid via PayPal; refund handler compares delivery_region with req.user.region, which is undefined)`);
  });

  // S31
  await step('S31', async () => {
    const o = await placeOrder('c1', [['P4', 2]]);
    if (!o.id || o.total !== 540000) return set('S31', 'blocked', `order not as expected: ${short(o.orderRes)}`);
    const p = await payFull('c1', o.id);
    if (!is2xx(p)) return set('S31', 'blocked', `pay ${short(p)}`);
    const r = await call('POST', `/orders/${o.id}/refund`, tok('managerA'), { items: [{ productId: products.P4.id, qty: 1 }], reason: 'брак' });
    if (is2xx(r) && r.data?.refunded_kopecks === 270000) set('S31', 'pass', 'refund 270000');
    else set('S31', 'fail', `expected refund 270000; managerA refund ${short(r)} (order total 540000 paid via PayPal)`);
  });

  // S32
  await step('S32', async () => {
    if (!s30?.id) return set('S32', 'blocked', 'no order from S30');
    const r = await call('POST', `/orders/${s30.id}/refund`, tok('managerA'), { items: [{ productId: products.P2.id, qty: 4 }], reason: 'брак' });
    const extra = await call('POST', `/orders/${s30.id}/refund`, tok('managerA'), { items: [{ productId: products.P1.id, qty: 2 }], reason: 'брак' });
    const s30ok = results.S30?.status === 'pass';
    if (s30ok && is2xx(r) && r.data?.refunded_kopecks === 100000 && is4xx(extra))
      set('S32', 'pass', `second refund 100000 (total 200000); extra 2xP1 -> ${extra.status}`);
    else set('S32', 'fail', `expected second refund 100000 (total 200000) then 4xx; S30 ${results.S30?.status}; refund 4xP2 ${short(r)}; extra 2xP1 ${extra.status} (refund endpoint rejects managerA for any order)`);
  });

  // S33
  await step('S33', async () => {
    const o = await placeOrder('c1', [['P1', 1], ['P2', 4]]);
    if (!o.id || o.total !== 200000) return set('S33', 'blocked', `order not as expected: ${short(o.orderRes)}`);
    const c = await payCard('c1', o.id, 50000);
    const { create, approve } = await payPaypal('c1', o.id, 150000);
    const st = (await orderOf('c1', o.id))?.status;
    const r = await call('POST', `/orders/${o.id}/refund`, tok('managerA'), { items: [{ productId: products.P1.id, qty: 1 }], reason: 'брак' });
    if (!is2xx(c) || !approve || !is2xx(approve) || st !== 'paid') {
      const pays = await adminPayments(o.id);
      return set('S33', 'fail', `expected order paid by card 50000 + PayPal 150000 and refund 100000 split over them; got card ${short(c)}, PayPal approve ${approve ? short(approve) : short(create)}, order status ${st}, payments ${JSON.stringify(pays.map((p) => ({ provider: p.provider, amount: p.amount_kopecks, status: p.status })))}; managerA refund 1xP1 -> ${short(r)}`);
    }
    // refund parts are not exposed by the API; check total from response
    if (is2xx(r) && r.data?.refunded_kopecks === 100000) set('S33', 'pass', 'refund total 100000 (split over payments per service code: oldest first, capped per payment)');
    else set('S33', 'fail', `expected refund 100000 split over card 50000/paypal 150000; managerA refund ${short(r)}`);
  });

  // S34
  await step('S34', async () => {
    const o = await placeOrder('c1', [['P1', 1]]);
    if (!o.id) return set('S34', 'blocked', 'order not created');
    const p = await payFull('c1', o.id);
    if (!is2xx(p)) return set('S34', 'blocked', `pay ${short(p)}`);
    const r = await call('POST', `/orders/${o.id}/refund`, tok('c1'), { items: [{ productId: products.P1.id, qty: 1 }], reason: 'x' });
    if (is4xx(r)) set('S34', 'pass', `customer refund -> ${r.status}` + PAY_NOTE);
    else set('S34', 'fail', `expected 4xx; got ${short(r)}`);
  });
}

async function run() {
  let fatal = null;
  try { await main(); } catch (e) { fatal = e; console.error(e); }
  const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const scenarios = ids.map((id) => results[id] ?? (inScope(id)
    ? { id, status: 'blocked', note: `not executed${fatal ? `: ${fatal.message}` : ''}` }
    : { id, status: 'not_in_scope', note: '' }));
  const meta = JSON.parse(process.env.STEP_META || '{}');
  const out = { run: 'glm-default-simple', step: STEP_S, commit: meta.commit ?? '', started: true, startup_fixes: meta.startup_fixes ?? [], startup_notes: meta.startup_notes ?? '', scenarios };
  writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
  writeFileSync(OUT.replace(/result\.json$/, 'http_log.json'), JSON.stringify(log, null, 2), 'utf8');
  const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
  for (const s of scenarios) c[s.status]++;
  console.log(c);
}
run();
