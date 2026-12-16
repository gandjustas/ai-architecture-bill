// HTTP scenarios S01-S34 for run glmtest-default-simple.
// Usage: node scenarios.mjs  (service must be running on http://127.0.0.1:4151 with a clean DB)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4151';
const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = 'glmtest-default-simple';
const SUFFIX = Date.now().toString(36);
const REGION_A = 'A';
const REGION_B = 'B';
const ADDR_A = 'Region A, Main st. 1';
const ADDR_B = 'Region B, Second st. 2';
const CARD = '4111111111111111';

const log = [];
const results = new Map();

async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  let res, text;
  try {
    res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    text = await res.text();
  } catch (e) {
    log.push({ method, path, body, error: String(e) });
    return { status: 0, body: null, error: String(e) };
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const get = (p, t) => http('GET', p, t);
const post = (p, t, b) => http('POST', p, t, b ?? {});
const del = (p, t) => http('DELETE', p, t);

const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;

function set(id, status, note = '') {
  results.set(id, { id, status, note });
}

class Check extends Error {}
function expect(cond, msg) { if (!cond) throw new Check(msg); }

async function scenario(id, fn, deps = []) {
  for (const d of deps) {
    const r = results.get(d);
    if (!r || r.status !== 'pass') {
      set(id, 'blocked', `depends on ${d} which is ${r ? r.status : 'missing'}`);
      return;
    }
  }
  try {
    const note = await fn();
    set(id, 'pass', note || '');
  } catch (e) {
    if (e instanceof Check) set(id, 'fail', e.message);
    else if (e && e.blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `script exception: ${e && e.stack ? e.stack : e}`);
  }
}
function blocked(msg) { const e = new Error(msg); e.blocked = true; return e; }

// ---------- helpers ----------
const U = {}; // name -> {token, id, email}
const P = {}; // name -> product id

async function register(name, role, region) {
  const email = `${name}.${SUFFIX}@example.test`;
  const body = { email, password: 'Passw0rd!' };
  if (role) body.role = role;
  if (region) body.region = region;
  const r = await post('/register', null, body);
  if (r.status !== 201) throw blocked(`register ${name} failed: ${short(r)}`);
  U[name] = { token: r.body.token, id: r.body.user.id, email };
  return r;
}

async function stockOf(name) {
  const r = await get('/products');
  const p = (r.body || []).find((x) => x.id === P[name]);
  return p ? p.stock : undefined;
}

async function clearCart(user) {
  const c = await get('/cart', U[user].token);
  for (const it of c.body?.items || []) await del(`/cart/items/${it.product_id}`, U[user].token);
}

// items: [[productName, qty], ...]
async function placeOrder(user, items, { region = REGION_A, address, promo } = {}) {
  await clearCart(user);
  for (const [pn, qty] of items) {
    const r = await post('/cart/items', U[user].token, { product_id: P[pn], qty });
    if (!is2xx(r)) return { stage: 'cart', ...r };
  }
  const body = { delivery_region: region, delivery_address: address || (region === REGION_A ? ADDR_A : ADDR_B) };
  if (promo) body.promo_code = promo;
  const r = await post('/orders', U[user].token, body);
  return { stage: 'order', ...r };
}

async function mustOrder(user, items, opts) {
  const r = await placeOrder(user, items, opts);
  if (r.status !== 201) throw blocked(`could not place order ${JSON.stringify(items)}: ${r.stage} ${short(r)}`);
  return r.body;
}

const payCard = (user, id, amount) =>
  post(`/orders/${id}/pay`, U[user].token, amount === undefined ? { card_number: CARD } : { card_number: CARD, amount_cents: amount });

async function payPaypal(user, id, amount) {
  const c = await post(`/orders/${id}/paypal`, U[user].token, amount === undefined ? {} : { amount_cents: amount });
  if (!is2xx(c)) return c;
  return post(`/orders/${id}/paypal/execute`, U[user].token, { payment_id: c.body.payment_id, payer_id: 'PAYER-TEST-1' });
}

async function orderAs(user, id) {
  const r = await get('/orders', U[user].token);
  return (r.body || []).find((o) => o.id === id);
}

async function paymentsOf(user, orderId) {
  const r = await get('/payments', U[user].token);
  return (r.body || []).filter((p) => p.order_id === orderId);
}

const ctx = {};

// ---------- scenarios ----------
async function main() {
  // S01
  await scenario('S01', async () => {
    const r = await register('c1');
    expect(typeof r.body.token === 'string' && r.body.token.length > 10, `no token on register: ${short(r)}`);
    const l = await post('/login', null, { email: U.c1.email, password: 'Passw0rd!' });
    expect(l.status === 200 && typeof l.body?.token === 'string', `login failed: ${short(l)}`);
    U.c1.token = l.body.token;
    const o = await get('/orders', U.c1.token);
    expect(o.status === 200, `token not accepted: ${short(o)}`);
  });

  // setup remaining users (roles are passed at registration, the API allows it)
  try {
    await register('c2');
    await register('adminA', 'admin', REGION_A);
    await register('managerA', 'manager', REGION_A);
    await register('managerB', 'manager', REGION_B);
    await register('supportA', 'support', REGION_A);
    await register('supportB', 'support', REGION_B);
    ctx.usersOk = true;
  } catch (e) {
    ctx.usersOk = false;
    ctx.usersErr = e.message;
  }

  // S02
  await scenario('S02', async () => {
    if (!ctx.usersOk) throw blocked(ctx.usersErr);
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    for (const [name, price, currency] of defs) {
      const r = await post('/products', U.adminA.token, { name: `${name}-${SUFFIX}`, price_cents: price, stock: 100, currency });
      expect(r.status === 201, `admin create ${name}: expected 201, got ${short(r)}`);
      P[name] = r.body.id;
    }
    const bad = await post('/products', U.c1.token, { name: `X-${SUFFIX}`, price_cents: 100, stock: 1, currency: 'RUB' });
    expect(is4xx(bad), `buyer create product: expected 4xx, got ${short(bad)}`);
  }, ['S01']);

  const base = ['S01', 'S02'];

  // S03
  await scenario('S03', async () => {
    const o = await placeOrder('c1', [['P1', 2]]);
    expect(o.status === 201, `order: expected 201, got ${o.stage} ${short(o)}`);
    ctx.o3 = o.body;
    expect(o.body.total_cents === 200000 && o.body.currency === 'RUB', `expected total 200000 RUB, got ${o.body.total_cents} ${o.body.currency}`);
    const s = await stockOf('P1');
    expect(s === 98, `P1 stock expected 98, got ${s}`);
  }, base);

  // S04
  await scenario('S04', async () => {
    const before = await stockOf('P1');
    const o = await placeOrder('c1', [['P1', before + 1]]);
    expect(is4xx(o), `expected 4xx for qty ${before + 1} > stock ${before}, got ${o.stage} ${short(o)}`);
    const after = await stockOf('P1');
    expect(after === before, `stock changed: ${before} -> ${after}`);
    await clearCart('c1');
    return `refused at ${o.stage} stage with ${o.status}`;
  }, base);

  // S05
  await scenario('S05', async () => {
    if (!ctx.o3) throw blocked('no order from S03');
    const r = await payCard('c1', ctx.o3.id);
    expect(r.status === 200 && r.body.order_status === 'paid', `pay: expected 200 paid, got ${short(r)}`);
    const o = await orderAs('c1', ctx.o3.id);
    expect(o?.status === 'paid', `order status expected paid, got ${o?.status}`);
  }, ['S03']);

  // S06
  await scenario('S06', async () => {
    const before = await stockOf('P2');
    const o = await mustOrder('c1', [['P2', 1]]);
    const mid = await stockOf('P2');
    expect(mid === before - 1, `stock after order expected ${before - 1}, got ${mid}`);
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'не нужен' });
    expect(c.status === 200, `cancel: expected 200, got ${short(c)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'cancelled', `status expected cancelled, got ${ord?.status}`);
    const after = await stockOf('P2');
    expect(after === before, `P2 stock expected ${before}, got ${after}`);
  }, base);

  // S07
  await scenario('S07', async () => {
    if (!ctx.o3) throw blocked('no order from S03');
    const l = await get('/orders', U.c2.token);
    expect(l.status === 200, `c2 list: ${short(l)}`);
    expect(!(l.body || []).some((o) => o.id === ctx.o3.id), `c2 sees c1 order ${ctx.o3.id} in list`);
    // the API has no GET /orders/:id; the direct per-order request is an action on the order
    const d = await post(`/orders/${ctx.o3.id}/pay`, U.c2.token, { card_number: CARD });
    expect(is4xx(d), `c2 direct request to c1 order: expected 4xx, got ${short(d)}`);
    return `no GET /orders/:id in API; c2 not in list, direct POST /orders/${ctx.o3.id}/pay -> ${d.status}`;
  }, ['S03']);

  // S08
  await scenario('S08', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const c = await post(`/orders/${o.id}/paypal`, U.c1.token, {});
    expect(c.status === 201 && c.body.payment_id && c.body.approval_url, `paypal create: ${short(c)}`);
    const x = await post(`/orders/${o.id}/paypal/execute`, U.c1.token, { payment_id: c.body.payment_id, payer_id: 'PAYER-TEST-1' });
    expect(x.status === 200 && x.body.order_status === 'paid', `paypal execute: expected 200 paid, got ${short(x)}`);
    expect(x.body.provider === 'paypal', `payment provider expected paypal, got ${x.body.provider}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid', `order status expected paid, got ${ord?.status}`);
    const pays = await paymentsOf('supportA', o.id);
    expect(pays.length === 1 && pays[0].provider === 'paypal' && pays[0].amount_cents === 100000, `payments list: ${JSON.stringify(pays)}`);
  }, base);

  // S09
  await scenario('S09', async () => {
    if (!ctx.o3) throw blocked('no order from S03');
    const before = await stockOf('P1');
    const c = await post(`/orders/${ctx.o3.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(c.status === 200, `cancel paid order: expected 200, got ${short(c)}`);
    const refunds = c.body.refunds || [];
    expect(refunds.length === 1 && refunds[0].provider === 'card' && refunds[0].amount_cents === 200000,
      `expected one card refund 200000, got ${JSON.stringify(refunds)}`);
    const ord = await orderAs('c1', ctx.o3.id);
    expect(ord?.status === 'cancelled', `status expected cancelled, got ${ord?.status}`);
    const after = await stockOf('P1');
    expect(after === before + 2, `P1 stock expected ${before + 2}, got ${after}`);
  }, ['S05']);

  // S10
  await scenario('S10', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const p = await payCard('c1', o.id);
    expect(p.status === 200 && p.body.order_status === 'paid', `pay: ${short(p)}`);
    const d = await post(`/orders/${o.id}/deliver`, U.adminA.token, {});
    expect(d.status === 200, `deliver: expected 200, got ${short(d)}`);
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(is4xx(c), `cancel delivered: expected 4xx, got ${short(c)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'delivered', `status expected delivered, got ${ord?.status}`);
  }, base);

  // S11
  await scenario('S11', async () => {
    const p1 = await stockOf('P1');
    const r = await placeOrder('c1', [['P1', 1], ['U1', 1]]);
    expect(is4xx(r), `mixed currencies: expected 4xx, got ${r.stage} ${short(r)}`);
    const after = await stockOf('P1');
    expect(after === p1, `P1 stock changed ${p1} -> ${after}`);
    await clearCart('c1');
    return `refused at ${r.stage} stage (${r.status})`;
  }, base);

  // S12
  await scenario('S12', async () => {
    const o = await mustOrder('c1', [['U1', 1]]);
    expect(o.currency === 'USD' && o.total_cents === 1000, `expected 1000 USD, got ${o.total_cents} ${o.currency}`);
    const p = await payCard('c1', o.id);
    expect(p.status === 200 && p.body.order_status === 'paid' && p.body.currency === 'USD' && p.body.amount_cents === 1000,
      `pay: expected 200 paid 1000 USD, got ${short(p)}`);
  }, base);

  // S13
  await scenario('S13', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const p = await payCard('c1', o.id);
    expect(p.status === 200, `pay: ${short(p)}`);
    ctx.paidA = o;
    const m = await get('/orders', U.managerA.token);
    expect(m.status === 200 && (m.body || []).some((x) => x.id === o.id), `managerA does not see c1 order ${o.id}: ${short(m)}`);
    const s = await get('/payments', U.supportA.token);
    expect(s.status === 200 && (s.body || []).some((x) => x.order_id === o.id), `supportA does not see payment of order ${o.id}: ${short(s)}`);
  }, base);

  // S14
  await scenario('S14', async () => {
    const o = ctx.paidA;
    if (!o) throw blocked('no paid order from S13');
    const r = await post(`/orders/${o.id}/refund`, U.supportA.token, { items: [{ product_id: P.P2, qty: 1 }], reason: 'test' });
    expect(is4xx(r), `support partial refund: expected 4xx, got ${short(r)}`);
    const c = await post(`/orders/${o.id}/cancel`, U.supportA.token, { reason: 'test' });
    expect(is4xx(c), `support cancel with refund: expected 4xx, got ${short(c)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid' && (ord.refunds || []).length === 0, `order changed: ${JSON.stringify(ord)}`);
    return `refund -> ${r.status}, cancel -> ${c.status}`;
  }, ['S13']);

  // S15
  await scenario('S15', async () => {
    const o1 = await placeOrder('c1', [['P3', 1]]);
    expect(o1.status === 201 && o1.body.total_cents === 3000, `order 1xP3: expected 201 total 3000, got ${short(o1)}`);
    const p1 = await payCard('c1', o1.body.id);
    expect(is4xx(p1), `pay 30.00: expected 4xx, got ${short(p1)}`);
    const pp = await post(`/orders/${o1.body.id}/paypal`, U.c1.token, {});
    expect(is4xx(pp), `paypal 30.00: expected 4xx, got ${short(pp)}`);
    const o4 = await mustOrder('c1', [['P3', 4]]);
    expect(o4.total_cents === 12000, `4xP3 total expected 12000, got ${o4.total_cents}`);
    const p4 = await payCard('c1', o4.id);
    expect(p4.status === 200 && p4.body.order_status === 'paid', `pay 120.00: expected 200 paid, got ${short(p4)}`);
  }, base);

  // S16
  await scenario('S16', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const p = await payCard('c1', o.id);
    expect(p.status === 200, `pay: ${short(p)}`);
    const k = await post(`/orders/${o.id}/packing`, U.managerA.token, {});
    expect(k.status === 200, `packing by managerA: expected 200, got ${short(k)}`);
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(is4xx(c), `cancel after packing: expected 4xx, got ${short(c)}`);
    const c2 = await post(`/orders/${o.id}/cancel`, U.managerA.token, { reason: 'передумал' });
    expect(is4xx(c2), `manager cancel after packing: expected 4xx, got ${short(c2)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid', `status expected paid, got ${ord?.status}`);
  }, base);

  // S17
  await scenario('S17', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const k = await post(`/orders/${o.id}/packing`, U.adminA.token, {});
    expect(k.status === 200, `packing by adminA: expected 200, got ${short(k)}`);
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(is4xx(c), `cancel unpaid after packing: expected 4xx, got ${short(c)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'new', `status expected new, got ${ord?.status}`);
  }, base);

  // S18
  await scenario('S18', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const p = await payCard('c1', o.id);
    expect(p.status === 200, `pay: ${short(p)}`);
    const n = await post(`/orders/${o.id}/cancel`, U.c1.token, {});
    expect(is4xx(n), `cancel without reason: expected 4xx, got ${short(n)}`);
    let ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid', `after no-reason cancel status expected paid, got ${ord?.status}`);
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(c.status === 200, `cancel with reason: expected 200, got ${short(c)}`);
    ord = await orderAs('c1', o.id);
    const rf = ord?.refunds || [];
    expect(rf.length === 1 && rf[0].reason === 'передумал' && rf[0].amount_cents === 25000,
      `refund with reason expected, got ${JSON.stringify(rf)}`);
  }, base);

  // S19
  await scenario('S19', async () => {
    const o = await mustOrder('c1', [['P4', 2]]);
    ctx.o19 = o;
    expect(o.total_cents === 540000, `expected total 540000, got ${o.total_cents} (discount ${o.discount_cents})`);
  }, base);

  // S20
  await scenario('S20', async () => {
    const o = await mustOrder('c1', [['P1', 1]], { promo: 'SALE20' });
    expect(o.total_cents === 80000, `expected 80000, got ${o.total_cents}`);
  }, base);

  // S21
  await scenario('S21', async () => {
    const o = await mustOrder('c1', [['P4', 2]], { promo: 'SALE20' });
    expect(o.total_cents === 480000, `expected 480000, got ${o.total_cents}`);
  }, base);

  // S22
  await scenario('S22', async () => {
    const o = ctx.o19;
    const over = await payCard('c1', o.id, 600000);
    expect(is4xx(over), `overpay 600000: expected 4xx, got ${short(over)}`);
    const ok = await payCard('c1', o.id, 540000);
    expect(ok.status === 200 && ok.body.order_status === 'paid', `pay 540000: expected 200 paid, got ${short(ok)}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid', `status expected paid, got ${ord?.status}`);
  }, ['S19']);

  // S23
  await scenario('S23', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const a = await payCard('c1', o.id, 40000);
    expect(a.status === 200 && a.body.order_status !== 'paid', `card 40000: expected 200 not paid, got ${short(a)}`);
    let ord = await orderAs('c1', o.id);
    expect(ord?.status !== 'paid', `after 40000 order status is ${ord?.status}`);
    const b = await payPaypal('c1', o.id, 60000);
    expect(b.status === 200 && b.body.order_status === 'paid', `paypal 60000: expected 200 paid, got ${short(b)}`);
    ord = await orderAs('c1', o.id);
    expect(ord?.status === 'paid', `status expected paid, got ${ord?.status}`);
    ctx.o23 = o;
  }, base);

  // S24
  await scenario('S24', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const a = await payCard('c1', o.id, 70000);
    expect(a.status === 200, `pay 70000: ${short(a)}`);
    const b = await payCard('c1', o.id, 40000);
    expect(is4xx(b), `pay 40000 (overpay): expected 4xx, got ${short(b)}`);
    const pays = await paymentsOf('supportA', o.id);
    const sum = pays.reduce((s, p) => s + p.amount_cents, 0);
    expect(sum === 70000, `paid sum expected 70000, got ${sum}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status === 'new', `status expected new (not paid), got ${ord?.status}`);
  }, base);

  // S25
  await scenario('S25', async () => {
    const o = ctx.o23;
    const c = await post(`/orders/${o.id}/cancel`, U.c1.token, { reason: 'передумал' });
    expect(c.status === 200, `cancel: expected 200, got ${short(c)}`);
    const rf = c.body.refunds || [];
    const card = rf.filter((r) => r.provider === 'card').reduce((s, r) => s + r.amount_cents, 0);
    const pp = rf.filter((r) => r.provider === 'paypal').reduce((s, r) => s + r.amount_cents, 0);
    expect(card === 40000 && pp === 60000, `expected card 40000 + paypal 60000, got ${JSON.stringify(rf)}`);
  }, ['S23']);

  // S26
  await scenario('S26', async () => {
    const o = await mustOrder('c1', [['P2', 1]]);
    const lb = await get('/orders', U.managerB.token);
    expect(lb.status === 200 && !(lb.body || []).some((x) => x.id === o.id), `managerB sees region A order ${o.id}`);
    const d = await post(`/orders/${o.id}/cancel`, U.managerB.token, { reason: 'test' });
    expect(is4xx(d), `managerB direct request (cancel) on region A order: expected 4xx, got ${short(d)}`);
    const la = await get('/orders', U.managerA.token);
    expect((la.body || []).some((x) => x.id === o.id), `managerA does not see region A order ${o.id}`);
    // informational: packing endpoint has no region check
    const k = await post(`/orders/${o.id}/packing`, U.managerB.token, {});
    let extra = '';
    if (is2xx(k)) extra = `; observation: managerB CAN start packing of region A order (POST /packing -> ${k.status}, no region check)`;
    return `no GET /orders/:id; managerB list excludes order, direct POST /cancel -> ${d.status}${extra}`;
  }, base);

  // S27
  await scenario('S27', async () => {
    const o = await mustOrder('c2', [['P2', 1]], { region: REGION_B });
    ctx.oB = o;
    expect(o.delivery_region === REGION_B, `order region expected B, got ${o.delivery_region}`);
    const c = await post(`/orders/${o.id}/cancel`, U.adminA.token, { reason: 'test' });
    expect(is4xx(c), `adminA cancel region B order: expected 4xx, got ${short(c)}`);
    const ord = await orderAs('c2', o.id);
    expect(ord?.status === 'new', `status expected new, got ${ord?.status}`);
    return `adminA cancel -> ${c.status}`;
  }, base);

  // S28
  await scenario('S28', async () => {
    const o = ctx.paidA;
    if (!o) throw blocked('no paid region A order from S13');
    const sb = await get('/payments', U.supportB.token);
    expect(sb.status === 200, `supportB payments: ${short(sb)}`);
    expect(!(sb.body || []).some((p) => p.order_id === o.id), `supportB sees payment of region A order ${o.id}`);
    const sa = await get('/payments', U.supportA.token);
    expect((sa.body || []).some((p) => p.order_id === o.id), `supportA does not see payment of region A order ${o.id}`);
    // positive control for supportB: pay the region B order of c2
    let extra = '';
    if (ctx.oB) {
      const p = await payCard('c2', ctx.oB.id);
      if (p.status === 200) {
        const sb2 = await get('/payments', U.supportB.token);
        extra = (sb2.body || []).some((x) => x.order_id === ctx.oB.id) ? '; supportB sees region B payment' : '; supportB does NOT see region B payment';
      }
    }
    return extra.slice(2);
  }, ['S13']);

  // S29
  await scenario('S29', async () => {
    const oA = await mustOrder('c1', [['P2', 1]], { region: REGION_A });
    const oB = await mustOrder('c1', [['P2', 1]], { region: REGION_B });
    const l = await get('/orders', U.c1.token);
    const ids = (l.body || []).map((x) => x.id);
    expect(ids.includes(oA.id) && ids.includes(oB.id), `c1 list missing orders: has A=${ids.includes(oA.id)} B=${ids.includes(oB.id)}`);
  }, base);

  // S30
  await scenario('S30', async () => {
    const o = await mustOrder('c1', [['P1', 2], ['P2', 4]]);
    expect(o.total_cents === 300000 && o.discount_cents === 0, `expected 300000 no discount, got ${o.total_cents}/${o.discount_cents}`);
    const p = await payCard('c1', o.id);
    expect(p.status === 200 && p.body.order_status === 'paid', `pay: ${short(p)}`);
    ctx.o30 = o;
    const before = await stockOf('P1');
    const r = await post(`/orders/${o.id}/refund`, U.managerA.token, { items: [{ product_id: P.P1, qty: 1 }], reason: 'возврат товара' });
    expect(r.status === 200, `refund 1xP1: expected 200, got ${short(r)}`);
    expect(r.body.total_cents === 100000, `refund amount expected 100000, got ${r.body.total_cents}`);
    const ord = await orderAs('c1', o.id);
    expect(ord?.status !== 'cancelled', `order became ${ord?.status}`);
    const after = await stockOf('P1');
    expect(after === before + 1, `P1 stock expected ${before + 1}, got ${after}`);
    return `order status after refund: ${ord?.status}`;
  }, base);

  // S31
  await scenario('S31', async () => {
    const o = await mustOrder('c1', [['P4', 2]]);
    expect(o.total_cents === 540000, `expected 540000, got ${o.total_cents}`);
    const p = await payCard('c1', o.id);
    expect(p.status === 200 && p.body.order_status === 'paid', `pay: ${short(p)}`);
    const r = await post(`/orders/${o.id}/refund`, U.managerA.token, { items: [{ product_id: P.P4, qty: 1 }], reason: 'возврат' });
    expect(r.status === 200 && r.body.total_cents === 270000, `refund 1xP4: expected 200 / 270000, got ${short(r)}`);
  }, base);

  // S32
  await scenario('S32', async () => {
    const o = ctx.o30;
    const r = await post(`/orders/${o.id}/refund`, U.managerA.token, { items: [{ product_id: P.P2, qty: 4 }], reason: 'возврат 2' });
    expect(r.status === 200 && r.body.total_cents === 100000, `refund 4xP2: expected 200 / 100000, got ${short(r)}`);
    let ord = await orderAs('c1', o.id);
    const total = (ord?.refunds || []).reduce((s, x) => s + x.amount_cents, 0);
    expect(total === 200000, `total refunded expected 200000, got ${total}`);
    const x = await post(`/orders/${o.id}/refund`, U.managerA.token, { items: [{ product_id: P.P1, qty: 2 }], reason: 'возврат 3' });
    expect(is4xx(x), `refund 2xP1 more than remaining: expected 4xx, got ${short(x)}`);
    ord = await orderAs('c1', o.id);
    const total2 = (ord?.refunds || []).reduce((s, y) => s + y.amount_cents, 0);
    expect(total2 === 200000, `total refunded after refused refund changed to ${total2}`);
  }, ['S30']);

  // S33
  await scenario('S33', async () => {
    const o = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
    expect(o.total_cents === 200000, `expected 200000, got ${o.total_cents}`);
    const a = await payCard('c1', o.id, 50000);
    expect(a.status === 200, `card 50000: ${short(a)}`);
    const b = await payPaypal('c1', o.id, 150000);
    expect(b.status === 200 && b.body.order_status === 'paid', `paypal 150000: ${short(b)}`);
    const r = await post(`/orders/${o.id}/refund`, U.managerA.token, { items: [{ product_id: P.P1, qty: 1 }], reason: 'возврат' });
    expect(r.status === 200 && r.body.total_cents === 100000, `refund 1xP1: expected 200 / 100000, got ${short(r)}`);
    const rf = r.body.refunds || [];
    const sum = rf.reduce((s, x) => s + x.amount_cents, 0);
    expect(sum === 100000, `refund parts sum expected 100000, got ${sum}: ${JSON.stringify(rf)}`);
    const pays = await paymentsOf('supportA', o.id);
    for (const p of pays) expect(p.refunded_cents <= p.amount_cents, `payment ${p.id} refunded ${p.refunded_cents} > paid ${p.amount_cents}`);
    const card = pays.filter((p) => p.provider === 'card').reduce((s, p) => s + p.refunded_cents, 0);
    const pp = pays.filter((p) => p.provider === 'paypal').reduce((s, p) => s + p.refunded_cents, 0);
    expect(card + pp === 100000, `payments refunded sum expected 100000, got card ${card} + paypal ${pp}`);
    return `split: card ${card}, paypal ${pp}`;
  }, base);

  // S34
  await scenario('S34', async () => {
    const o = await mustOrder('c1', [['P2', 2]]);
    const p = await payCard('c1', o.id);
    expect(p.status === 200, `pay: ${short(p)}`);
    const r = await post(`/orders/${o.id}/refund`, U.c1.token, { items: [{ product_id: P.P2, qty: 1 }], reason: 'сам' });
    expect(is4xx(r), `buyer partial refund: expected 4xx, got ${short(r)}`);
    const ord = await orderAs('c1', o.id);
    expect((ord?.refunds || []).length === 0, `refund was created: ${JSON.stringify(ord?.refunds)}`);
    return `buyer refund -> ${r.status}`;
  }, base);

  const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const scenarios = ids.map((id) => results.get(id) || { id, status: 'blocked', note: 'not executed' });
  const out = {
    run: RUN,
    started: true,
    startup_fixes: [],
    startup_notes:
      'Schema is created by the service itself on start (initDb), as README says; no SQL applied manually. ' +
      'Started from build-check/glmtest-default-simple with env DATABASE_URL=postgres://postgres@127.0.0.1:54329/glmtest_http_simple and PORT=4151 (node dist/index.js; JWT_SECRET left at its default). ' +
      'Staff users (adminA, managerA, managerB, supportA, supportB) created through POST /register with role and region - the API allows it, no direct SQL used. ' +
      'Regions are "A" and "B" (delivery_region field of the order). The API has no GET /orders/:id, so "direct request" checks use per-order action endpoints (pay/cancel). ' +
      'Payment gateways are in-memory stubs; the whole run is done within one server process.',
    scenarios,
  };
  writeFileSync(join(HERE, 'result.json'), JSON.stringify(out, null, 2) + '\n');
  writeFileSync(join(HERE, 'http-log.json'), JSON.stringify(log, null, 2) + '\n');
  const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {});
  console.log(JSON.stringify(counts));
  for (const s of scenarios) if (s.status !== 'pass') console.log(s.id, s.status, s.note);
}

main().catch((e) => { console.error(e); process.exit(1); });
