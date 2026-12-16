// HTTP scenarios S01-S34 for run opus-high-free (see ../SCENARIOS.md).
// Plain Node (built-in fetch), no dependencies.
// Preconditions: schema applied (node dist/scripts/migrate.js), service running on BASE.
// The first admins (region A and region B) are created with the service's own CLI
// (node dist/scripts/create-admin.js), which the README prescribes; everything else goes over HTTP.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4105';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/opus-high-free';
const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUN = 'opus-high-free';
const REGION_A = 'RU-MOW';
const REGION_B = 'RU-SPE';
const PASS = 'Passw0rd!123';
const SUFFIX = Date.now().toString(36);
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123', holder: 'TEST USER' };
const ADDR_A = { region: REGION_A, city: 'Москва', line: 'ул. Тверская, 1' };
const ADDR_B = { region: REGION_B, city: 'Санкт-Петербург', line: 'Невский пр., 1' };

const results = {};
const log = [];
function set(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status}${note ? ' - ' + note : ''}`);
}

async function req(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url.startsWith('http') ? url : BASE + url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  log.push({ method, url, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body)?.slice(0, 200)}`;
const is4xx = (s) => s >= 400 && s < 500;

// ---------------------------------------------------------------- helpers
const U = {}; // users: {token, id}

async function register(name, region) {
  const email = `${name}.${SUFFIX}@example.com`;
  const r = await req('POST', '/api/auth/register', { body: { email, password: PASS, ...(region ? { region } : {}) } });
  if (r.status !== 201) throw new Error(`register ${name}: ${brief(r)}`);
  return { email, id: r.body.user.id, token: r.body.token };
}
async function login(email) {
  const r = await req('POST', '/api/auth/login', { body: { email, password: PASS } });
  if (r.status !== 200) throw new Error(`login ${email}: ${brief(r)}`);
  return { email, id: r.body.user.id, token: r.body.token };
}
function createAdminCli(email, region) {
  execFileSync(process.execPath, ['dist/scripts/create-admin.js', email, PASS, region], { cwd: SERVICE_DIR, stdio: 'pipe' });
}
async function stockOf(pid) {
  const r = await req('GET', `/api/products/${pid}`);
  if (r.status !== 200) throw new Error(`product ${pid}: ${brief(r)}`);
  return r.body.stock;
}
async function placeOrder(user, lines, { address = ADDR_A, promoCode } = {}) {
  await req('DELETE', '/api/cart', { token: user.token });
  for (const [pid, qty] of lines) {
    const r = await req('PUT', `/api/cart/items/${pid}`, { token: user.token, body: { quantity: qty } });
    if (r.status !== 200) throw new Error(`cart put ${pid}x${qty}: ${brief(r)}`);
  }
  const body = { deliveryAddress: address };
  if (promoCode) body.promoCode = promoCode;
  return req('POST', '/api/orders', { token: user.token, body });
}
async function mustOrder(user, lines, opts) {
  const r = await placeOrder(user, lines, opts);
  if (r.status !== 201) throw new Error(`checkout: ${brief(r)}`);
  return r.body;
}
const payCard = (user, orderId, amountMinor) =>
  req('POST', `/api/orders/${orderId}/pay`, {
    token: user.token,
    body: { method: 'card', card: CARD, ...(amountMinor !== undefined ? { amountMinor } : {}) },
  });
async function payPaypal(user, orderId, amountMinor) {
  const start = await req('POST', `/api/orders/${orderId}/pay`, {
    token: user.token,
    body: { method: 'paypal', ...(amountMinor !== undefined ? { amountMinor } : {}) },
  });
  if (start.status !== 202) return { step: 'start', ...start };
  const approve = await req('GET', start.body.payment.approveUrl.replace(/^https?:\/\/[^/]+/, BASE) + '&decision=approve');
  if (approve.status >= 400) return { step: 'approve', ...approve };
  const cap = await req('POST', `/api/orders/${orderId}/paypal/capture`, { token: user.token });
  return { step: 'capture', ...cap };
}
const getOrder = (user, id) => req('GET', `/api/orders/${id}`, { token: user.token });
const listOrders = (user) => req('GET', '/api/orders?limit=100', { token: user.token });
const cancel = (user, id, reason) =>
  req('POST', `/api/orders/${id}/cancel`, { token: user.token, body: reason === undefined ? {} : { reason } });
const doReturn = (user, id, items, reason = 'брак') =>
  req('POST', `/api/orders/${id}/returns`, { token: user.token, body: { items, reason } });
const methodOf = (order, paymentId) => order.payments.find((p) => p.id === paymentId)?.method;

async function scenario(id, fn) {
  try {
    await fn();
    if (!results[id]) set(id, 'fail', 'scenario finished without verdict');
  } catch (e) {
    if (!results[id]) set(id, e.blocked ? 'blocked' : 'fail', `exception: ${e.message}`);
  }
}
const blocked = (msg) => Object.assign(new Error(msg), { blocked: true });
function check(id, cond, okNote, failNote) {
  set(id, cond ? 'pass' : 'fail', cond ? okNote || '' : failNote);
}

// ---------------------------------------------------------------- run
const P = {};
const O = {};
let setupNotes = [];

async function setup() {
  // first admins via the service CLI (README: npm run create-admin)
  const adminAEmail = `admina.${SUFFIX}@example.com`;
  const adminBEmail = `adminb.${SUFFIX}@example.com`;
  createAdminCli(adminAEmail, REGION_A);
  createAdminCli(adminBEmail, REGION_B);
  U.adminA = await login(adminAEmail);
  U.adminB = await login(adminBEmail);
  // staff: register, then the admin of the region assigns role (and region)
  for (const [name, role, region, admin] of [
    ['managerA', 'manager', REGION_A, 'adminA'],
    ['supportA', 'support', REGION_A, 'adminA'],
    ['managerB', 'manager', REGION_B, 'adminB'],
    ['supportB', 'support', REGION_B, 'adminB'],
  ]) {
    const u = await register(name.toLowerCase());
    let r = await req('PUT', `/api/users/${u.id}/role`, { token: U[admin].token, body: { role } });
    if (r.status !== 200) throw new Error(`set role ${name}: ${brief(r)}`);
    r = await req('PUT', `/api/users/${u.id}/region`, { token: U[admin].token, body: { region } });
    if (r.status !== 200) throw new Error(`set region ${name}: ${brief(r)}`);
    U[name] = u;
  }
}

async function main() {
  // S01
  await scenario('S01', async () => {
    U.c1 = await register('c1');
    U.c2 = await register('c2');
    const l = await req('POST', '/api/auth/login', { body: { email: U.c1.email, password: PASS } });
    const me = await req('GET', '/api/auth/me', { token: l.body?.token });
    check('S01', l.status === 200 && !!l.body.token && me.status === 200 && me.body.user.role === 'customer',
      'register 201 + login 200 with JWT', `login ${brief(l)}, me ${brief(me)}`);
  });
  if (!U.c1) throw new Error('no customers, abort');

  await setup();

  // S02
  await scenario('S02', async () => {
    const defs = {
      P1: { name: 'P1', priceMinor: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', priceMinor: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', priceMinor: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', priceMinor: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', priceMinor: 1000, currency: 'USD', stock: 100 },
    };
    let ok = true;
    for (const [k, d] of Object.entries(defs)) {
      const r = await req('POST', '/api/products', { token: U.adminA.token, body: d });
      if (r.status !== 201) { ok = false; set('S02', 'fail', `admin create ${k}: ${brief(r)}`); throw new Error('products'); }
      P[k] = r.body.id;
    }
    const c = await req('POST', '/api/products', { token: U.c1.token, body: { name: 'X', priceMinor: 100, currency: 'RUB', stock: 1 } });
    check('S02', ok && is4xx(c.status), `admin 201; customer ${c.status}`, `customer create product: expected 4xx, got ${brief(c)}`);
  });
  if (!P.P1) throw new Error('no products, abort');

  // S03
  await scenario('S03', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 2]]);
    O.s03 = o;
    const st = await stockOf(P.P1);
    check('S03', o.totalMinor === 200000 && o.currency === 'RUB' && st === 98,
      `total ${o.totalMinor} RUB, stock P1 ${st}`, `expected total 200000 RUB & stock 98, got total ${o.totalMinor} ${o.currency}, stock ${st}`);
  });

  // S04
  await scenario('S04', async () => {
    const before = await stockOf(P.P2);
    await req('DELETE', '/api/cart', { token: U.c1.token });
    const cart = await req('PUT', `/api/cart/items/${P.P2}`, { token: U.c1.token, body: { quantity: before + 1 } });
    let refused = is4xx(cart.status);
    let stage = `cart ${cart.status}`;
    if (!refused) {
      const co = await req('POST', '/api/orders', { token: U.c1.token, body: { deliveryAddress: ADDR_A } });
      refused = is4xx(co.status);
      stage += `, checkout ${co.status}`;
    }
    await req('DELETE', '/api/cart', { token: U.c1.token });
    const after = await stockOf(P.P2);
    check('S04', refused && after === before, `${stage} (${cart.body?.error?.code}); stock ${after} unchanged`,
      `expected 4xx and stock ${before}, got ${stage}, stock ${after}`);
  });

  // S05
  await scenario('S05', async () => {
    if (!O.s03) throw blocked('S03 order missing');
    const r = await payCard(U.c1, O.s03.id);
    check('S05', r.status === 200 && r.body.status === 'paid' && r.body.paidMinor === 200000,
      `status paid, paidMinor ${r.body?.paidMinor}`, `expected 200 paid, got ${brief(r)}`);
  });

  // S06
  await scenario('S06', async () => {
    const before = await stockOf(P.P2);
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    const mid = await stockOf(P.P2);
    const r = await cancel(U.c1, o.id, 'передумал');
    const after = await stockOf(P.P2);
    check('S06', r.status === 200 && r.body.status === 'cancelled' && mid === before - 1 && after === before,
      `cancelled; stock ${before}->${mid}->${after}`, `cancel ${brief(r)}; stock ${before}->${mid}->${after}`);
  });

  // S07
  await scenario('S07', async () => {
    if (!O.s03) throw blocked('S03 order missing');
    const l = await listOrders(U.c2);
    const g = await getOrder(U.c2, O.s03.id);
    const inList = l.body.items.some((x) => x.id === O.s03.id);
    check('S07', l.status === 200 && !inList && is4xx(g.status), `not in list; GET ${g.status}`,
      `list ${l.status} contains=${inList}; GET ${brief(g)}`);
  });

  // S08
  await scenario('S08', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 1]]);
    O.s08 = o;
    const r = await payPaypal(U.c1, o.id);
    const g = await getOrder(U.c1, o.id);
    const succ = g.body.payments?.filter((p) => p.status === 'succeeded') ?? [];
    check('S08', r.step === 'capture' && r.status === 200 && g.body.status === 'paid' && succ.length === 1 && succ[0].method === 'paypal' && succ[0].amountMinor === 100000,
      'pay(paypal)->202, approve, capture->200; order paid, payment method paypal', `step ${r.step} ${brief(r)}; order ${g.body.status}, payments ${JSON.stringify(g.body.payments)}`);
  });

  // S09
  await scenario('S09', async () => {
    if (!O.s03) throw blocked('S03 order missing');
    const before = await stockOf(P.P1);
    const r = await cancel(U.c1, O.s03.id, 'передумал');
    const after = await stockOf(P.P1);
    const g = await getOrder(U.c1, O.s03.id);
    const refunds = (g.body.refunds ?? []).filter((x) => x.status === 'succeeded');
    const ok = r.status === 200 && g.body.status === 'cancelled' && refunds.length === 1 &&
      refunds[0].amountMinor === 200000 && methodOf(g.body, refunds[0].paymentId) === 'card' && after === before + 2;
    check('S09', ok, `cancelled; refund 200000 card; stock ${before}->${after}`,
      `cancel ${brief(r)}; refunds ${JSON.stringify(refunds)}; stock ${before}->${after}`);
  });

  // S10
  await scenario('S10', async () => {
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    const p = await payCard(U.c1, o.id);
    const a = await req('POST', `/api/orders/${o.id}/start-assembly`, { token: U.adminA.token });
    const d = await req('POST', `/api/orders/${o.id}/deliver`, { token: U.adminA.token });
    if (p.status !== 200 || d.status !== 200 || d.body.status !== 'delivered') throw blocked(`setup: pay ${p.status}, assembly ${a.status}, deliver ${brief(d)}`);
    const c = await cancel(U.c1, o.id, 'передумал');
    const g = await getOrder(U.c1, o.id);
    check('S10', is4xx(c.status) && g.body.status === 'delivered', `cancel ${c.status} ${c.body?.error?.code}`,
      `expected 4xx, got ${brief(c)}; status ${g.body.status}`);
  });

  // S11
  await scenario('S11', async () => {
    await req('DELETE', '/api/cart', { token: U.c1.token });
    const a = await req('PUT', `/api/cart/items/${P.P1}`, { token: U.c1.token, body: { quantity: 1 } });
    const b = await req('PUT', `/api/cart/items/${P.U1}`, { token: U.c1.token, body: { quantity: 1 } });
    let refused = is4xx(b.status);
    let note = `cart add U1 -> ${b.status} ${b.body?.error?.code ?? ''}`;
    if (!refused) {
      const co = await req('POST', '/api/orders', { token: U.c1.token, body: { deliveryAddress: ADDR_A } });
      refused = is4xx(co.status);
      note += `; checkout ${co.status}`;
    }
    await req('DELETE', '/api/cart', { token: U.c1.token });
    check('S11', a.status === 200 && refused, note, `expected refusal: add P1 ${a.status}; ${note}`);
  });

  // S12
  await scenario('S12', async () => {
    const o = await mustOrder(U.c1, [[P.U1, 1]]);
    const r = await payCard(U.c1, o.id);
    const pay = r.body?.payments?.find((p) => p.status === 'succeeded');
    check('S12', o.currency === 'USD' && o.totalMinor === 1000 && r.status === 200 && r.body.status === 'paid' && pay?.currency === 'USD' && pay?.amountMinor === 1000,
      'order USD 1000 cents; card payment USD 1000, paid', `order ${o.currency} ${o.totalMinor}; pay ${brief(r)}`);
  });

  // S13
  await scenario('S13', async () => {
    if (!O.s08) throw blocked('S08 order missing');
    const m = await getOrder(U.managerA, O.s08.id);
    const ml = await listOrders(U.managerA);
    const s = await req('GET', `/api/payments?orderId=${O.s08.id}`, { token: U.supportA.token });
    const ok = m.status === 200 && ml.body.items?.some((x) => x.id === O.s08.id) && s.status === 200 && s.body.items.length >= 1 && s.body.items.every((p) => p.orderId === O.s08.id);
    check('S13', ok, `managerA GET ${m.status} + in list; supportA payments ${s.body?.items?.length}`,
      `managerA ${brief(m)}; supportA payments ${brief(s)}`);
  });

  // S14
  await scenario('S14', async () => {
    if (!O.s08) throw blocked('S08 order missing');
    const c = await cancel(U.supportA, O.s08.id, 'передумал');
    const ret = await doReturn(U.supportA, O.s08.id, [{ productId: P.P1, quantity: 1 }]);
    const g = await getOrder(U.c1, O.s08.id);
    check('S14', is4xx(c.status) && is4xx(ret.status) && g.body.status === 'paid' && g.body.refundedMinor === 0,
      `cancel ${c.status}, return ${ret.status}; order still paid`, `cancel ${brief(c)}; return ${brief(ret)}; order ${g.body.status} refunded ${g.body.refundedMinor}`);
  });

  // S15
  await scenario('S15', async () => {
    const o1 = await mustOrder(U.c1, [[P.P3, 1]]);
    const p1 = await payCard(U.c1, o1.id);
    const pp = await req('POST', `/api/orders/${o1.id}/pay`, { token: U.c1.token, body: { method: 'paypal' } });
    const o4 = await mustOrder(U.c1, [[P.P3, 4]]);
    const p4 = await payCard(U.c1, o4.id);
    check('S15', o1.totalMinor === 3000 && is4xx(p1.status) && is4xx(pp.status) && o4.totalMinor === 12000 && p4.status === 200 && p4.body.status === 'paid',
      `30.00: card ${p1.status} ${p1.body?.error?.code}, paypal ${pp.status}; 120.00 paid`, `30.00 order ${o1.totalMinor}: card ${brief(p1)}, paypal ${pp.status}; 120.00 order ${o4.totalMinor}: ${brief(p4)}`);
  });

  // S16
  await scenario('S16', async () => {
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    const p = await payCard(U.c1, o.id);
    const a = await req('POST', `/api/orders/${o.id}/start-assembly`, { token: U.adminA.token });
    if (p.status !== 200 || a.status !== 200) throw blocked(`setup: pay ${p.status}, start-assembly ${brief(a)}`);
    const c = await cancel(U.c1, o.id, 'передумал');
    const cm = await cancel(U.managerA, o.id, 'передумал');
    const g = await getOrder(U.c1, o.id);
    check('S16', is4xx(c.status) && is4xx(cm.status) && g.body.status === 'paid',
      `cancel by c1 ${c.status} ${c.body?.error?.code}, by managerA ${cm.status}`, `c1 cancel ${brief(c)}; managerA ${brief(cm)}; status ${g.body.status}`);
  });

  // S17
  await scenario('S17', async () => {
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    const a = await req('POST', `/api/orders/${o.id}/start-assembly`, { token: U.adminA.token });
    if (a.status !== 200) throw blocked(`start-assembly ${brief(a)}`);
    const c = await cancel(U.c1, o.id, 'передумал');
    const g = await getOrder(U.c1, o.id);
    check('S17', is4xx(c.status) && g.body.status === 'awaiting_payment', `cancel ${c.status} ${c.body?.error?.code}`,
      `expected 4xx, got ${brief(c)}; status ${g.body.status}`);
  });

  // S18
  await scenario('S18', async () => {
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    const p = await payCard(U.c1, o.id);
    if (p.status !== 200) throw blocked(`pay ${brief(p)}`);
    const noReason = await cancel(U.c1, o.id);
    const emptyReason = await cancel(U.c1, o.id, '');
    const st = (await getOrder(U.c1, o.id)).body.status;
    const c = await cancel(U.c1, o.id, 'передумал');
    const g = await getOrder(U.c1, o.id);
    const ref = (g.body.refunds ?? []).find((r) => r.status === 'succeeded');
    check('S18', is4xx(noReason.status) && is4xx(emptyReason.status) && st === 'paid' && c.status === 200 && ref?.reason === 'передумал' && g.body.cancellationReason === 'передумал',
      `no reason ${noReason.status}, empty ${emptyReason.status}; refund.reason "${ref?.reason}"`,
      `no reason ${brief(noReason)}; empty ${emptyReason.status}; after: ${st}; cancel ${brief(c)}; refund ${JSON.stringify(ref)}`);
  });

  // S19
  await scenario('S19', async () => {
    const o = await mustOrder(U.c1, [[P.P4, 2]]);
    O.s19 = o;
    check('S19', o.subtotalMinor === 600000 && o.discountMinor === 60000 && o.totalMinor === 540000,
      `subtotal ${o.subtotalMinor}, discount ${o.discountMinor} (${o.discountType}), total ${o.totalMinor}`,
      `expected total 540000, got subtotal ${o.subtotalMinor} discount ${o.discountMinor} total ${o.totalMinor}`);
  });

  // S20
  await scenario('S20', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    check('S20', o.totalMinor === 80000, `total ${o.totalMinor} (${o.discountType})`, `expected 80000, got ${o.totalMinor}`);
  });

  // S21
  await scenario('S21', async () => {
    const o = await mustOrder(U.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    check('S21', o.totalMinor === 480000 && o.discountMinor === 120000, `total ${o.totalMinor} (${o.discountType} ${o.discountPercent}%)`,
      `expected 480000, got discount ${o.discountMinor} total ${o.totalMinor}`);
  });

  // S22
  await scenario('S22', async () => {
    if (!O.s19) throw blocked('S19 order missing');
    const over = await payCard(U.c1, O.s19.id, 600000);
    const mid = (await getOrder(U.c1, O.s19.id)).body;
    const ok = await payCard(U.c1, O.s19.id, 540000);
    check('S22', is4xx(over.status) && mid.paidMinor === 0 && ok.status === 200 && ok.body.status === 'paid' && ok.body.paidMinor === 540000,
      `6000.00 -> ${over.status} ${over.body?.error?.code}; 5400.00 -> paid`, `overpay ${brief(over)} (paid after ${mid.paidMinor}); pay 540000 ${brief(ok)}`);
  });

  // S23
  await scenario('S23', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 1]]);
    O.s23 = o;
    const c = await payCard(U.c1, o.id, 40000);
    const pp = await payPaypal(U.c1, o.id, 60000);
    const g = (await getOrder(U.c1, o.id)).body;
    check('S23', c.status === 200 && c.body.status !== 'paid' && c.body.paidMinor === 40000 && pp.step === 'capture' && pp.status === 200 && g.status === 'paid' && g.paidMinor === 100000,
      `after card 400.00: ${c.body?.status} paid ${c.body?.paidMinor}; after paypal 600.00: ${g.status}`,
      `card ${brief(c)}; paypal step ${pp.step} ${brief(pp)}; order ${g.status} paid ${g.paidMinor}`);
  });

  // S24
  await scenario('S24', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 1]]);
    const a = await payCard(U.c1, o.id, 70000);
    const b = await payCard(U.c1, o.id, 40000);
    const g = (await getOrder(U.c1, o.id)).body;
    check('S24', a.status === 200 && is4xx(b.status) && g.paidMinor === 70000 && g.status === 'awaiting_payment',
      `700.00 ok; 400.00 -> ${b.status} ${b.body?.error?.code}; paid ${g.paidMinor}`, `first ${brief(a)}; second ${brief(b)}; paid ${g.paidMinor}`);
  });

  // S25
  await scenario('S25', async () => {
    if (!O.s23) throw blocked('S23 order missing');
    const c = await cancel(U.c1, O.s23.id, 'передумал');
    const g = (await getOrder(U.c1, O.s23.id)).body;
    const refs = (g.refunds ?? []).filter((r) => r.status === 'succeeded').map((r) => ({ m: methodOf(g, r.paymentId), a: r.amountMinor }));
    const card = refs.filter((r) => r.m === 'card').reduce((s, r) => s + r.a, 0);
    const pp = refs.filter((r) => r.m === 'paypal').reduce((s, r) => s + r.a, 0);
    check('S25', c.status === 200 && g.status === 'cancelled' && card === 40000 && pp === 60000,
      `cancelled; refunds card ${card}, paypal ${pp}`, `cancel ${brief(c)}; refunds ${JSON.stringify(refs)}`);
  });

  // regional orders
  await scenario('S26', async () => {
    const o = await mustOrder(U.c1, [[P.P2, 1]]);
    O.regA = o;
    const bl = await listOrders(U.managerB);
    const bg = await getOrder(U.managerB, o.id);
    const al = await listOrders(U.managerA);
    const ag = await getOrder(U.managerA, o.id);
    const inB = bl.body.items?.some((x) => x.id === o.id);
    const inA = al.body.items?.some((x) => x.id === o.id);
    check('S26', bl.status === 200 && !inB && is4xx(bg.status) && inA && ag.status === 200,
      `managerB: not in list, GET ${bg.status}; managerA: in list, GET ${ag.status}`,
      `managerB list ${bl.status} contains=${inB}, GET ${bg.status}; managerA contains=${inA}, GET ${ag.status}`);
  });

  await scenario('S27', async () => {
    const o = await mustOrder(U.c2, [[P.P2, 1]], { address: ADDR_B });
    O.regB = o;
    const c = await cancel(U.adminA, o.id, 'передумал');
    const g = (await getOrder(U.c2, o.id)).body;
    check('S27', o.deliveryRegion === REGION_B && is4xx(c.status) && g.status === 'awaiting_payment',
      `adminA cancel ${c.status} ${c.body?.error?.code}; order untouched`, `adminA cancel ${brief(c)}; status ${g.status}`);
  });

  await scenario('S28', async () => {
    if (!O.s08) throw blocked('S08 order missing');
    const paymentId = (await getOrder(U.c1, O.s08.id)).body.payments.find((p) => p.status === 'succeeded')?.id;
    const bl = await req('GET', `/api/payments?orderId=${O.s08.id}`, { token: U.supportB.token });
    const ball = await req('GET', `/api/payments?limit=100`, { token: U.supportB.token });
    const bg = await req('GET', `/api/payments/${paymentId}`, { token: U.supportB.token });
    const al = await req('GET', `/api/payments?orderId=${O.s08.id}`, { token: U.supportA.token });
    const ag = await req('GET', `/api/payments/${paymentId}`, { token: U.supportA.token });
    const bSees = (bl.body.items?.length ?? 0) > 0 || ball.body.items?.some((p) => p.orderId === O.s08.id);
    check('S28', bl.status === 200 && !bSees && is4xx(bg.status) && al.body.items?.length > 0 && ag.status === 200,
      `supportB: list empty, GET ${bg.status}; supportA: list ${al.body.items?.length}, GET ${ag.status}`,
      `supportB list ${brief(bl)}, GET ${bg.status}; supportA list ${al.body.items?.length}, GET ${ag.status}`);
  });

  await scenario('S29', async () => {
    const oB = await mustOrder(U.c1, [[P.P2, 1]], { address: ADDR_B });
    const l = await listOrders(U.c1);
    const gB = await getOrder(U.c1, oB.id);
    const gA = O.regA ? await getOrder(U.c1, O.regA.id) : { status: 0 };
    const inList = l.body.items?.some((x) => x.id === oB.id) && (!O.regA || l.body.items?.some((x) => x.id === O.regA.id));
    check('S29', inList && gB.status === 200 && gA.status === 200, `c1 sees region B and A orders (list + GET 200)`,
      `in list ${inList}; GET B ${gB.status}, GET A ${gA.status}`);
  });

  // partial returns
  await scenario('S30', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 2], [P.P2, 4]]);
    O.s30 = o;
    const p = await payCard(U.c1, o.id);
    if (o.totalMinor !== 300000 || p.status !== 200) throw blocked(`setup: total ${o.totalMinor}, pay ${brief(p)}`);
    const before = await stockOf(P.P1);
    const r = await doReturn(U.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const after = await stockOf(P.P1);
    const g = (await getOrder(U.c1, o.id)).body;
    const ret = g.returns?.find((x) => x.id === r.body?.returnId);
    check('S30', r.status === 201 && ret?.amountMinor === 100000 && ret?.status === 'succeeded' && g.refundedMinor === 100000 && g.status === 'paid' && after === before + 1,
      `return 1000.00 succeeded, order ${g.status}, stock P1 ${before}->${after}`,
      `return ${brief(r)}; ret ${JSON.stringify(ret)}; refunded ${g.refundedMinor}; status ${g.status}; stock ${before}->${after}`);
  });

  await scenario('S31', async () => {
    const o = await mustOrder(U.c1, [[P.P4, 2]]);
    const p = await payCard(U.c1, o.id);
    if (o.totalMinor !== 540000 || p.status !== 200) throw blocked(`setup: total ${o.totalMinor}, pay ${brief(p)}`);
    const r = await doReturn(U.managerA, o.id, [{ productId: P.P4, quantity: 1 }]);
    const g = (await getOrder(U.c1, o.id)).body;
    check('S31', r.status === 201 && g.refundedMinor === 270000, `refund ${g.refundedMinor}`,
      `expected 270000, got return ${brief(r)}, refunded ${g.refundedMinor}`);
  });

  await scenario('S32', async () => {
    if (!O.s30) throw blocked('S30 order missing');
    const r = await doReturn(U.managerA, O.s30.id, [{ productId: P.P2, quantity: 4 }]);
    const g1 = (await getOrder(U.c1, O.s30.id)).body;
    const ret = g1.returns?.find((x) => x.id === r.body?.returnId);
    const over = await doReturn(U.managerA, O.s30.id, [{ productId: P.P1, quantity: 2 }]);
    const g2 = (await getOrder(U.c1, O.s30.id)).body;
    check('S32', r.status === 201 && ret?.amountMinor === 100000 && g1.refundedMinor === 200000 && is4xx(over.status) && g2.refundedMinor === 200000,
      `2nd return 1000.00, total refunded ${g1.refundedMinor}; 2xP1 -> ${over.status} ${over.body?.error?.code}`,
      `2nd return ${brief(r)} amount ${ret?.amountMinor}, refunded ${g1.refundedMinor}; over ${brief(over)}; refunded after ${g2.refundedMinor}`);
  });

  await scenario('S33', async () => {
    const o = await mustOrder(U.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.totalMinor !== 200000) throw blocked(`total ${o.totalMinor}`);
    const c = await payCard(U.c1, o.id, 50000);
    const pp = await payPaypal(U.c1, o.id, 150000);
    const g0 = (await getOrder(U.c1, o.id)).body;
    if (c.status !== 200 || pp.status !== 200 || g0.status !== 'paid') throw blocked(`setup: card ${c.status}, paypal ${pp.step} ${brief(pp)}, status ${g0.status}`);
    const r = await doReturn(U.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const g = (await getOrder(U.c1, o.id)).body;
    const refs = (g.refunds ?? []).filter((x) => x.status === 'succeeded' && x.returnId === r.body?.returnId);
    const sum = refs.reduce((s, x) => s + x.amountMinor, 0);
    const perPayment = {};
    for (const x of refs) perPayment[x.paymentId] = (perPayment[x.paymentId] ?? 0) + x.amountMinor;
    const within = Object.entries(perPayment).every(([pid, a]) => a <= g.payments.find((p) => p.id === Number(pid)).amountMinor);
    const desc = refs.map((x) => `${methodOf(g, x.paymentId)} ${x.amountMinor}`).join(', ');
    check('S33', r.status === 201 && sum === 100000 && within, `refunds: ${desc} (sum ${sum})`,
      `return ${brief(r)}; refunds ${desc}; sum ${sum}; within=${within}`);
  });

  await scenario('S34', async () => {
    if (!O.s08) throw blocked('S08 order missing');
    const r = await doReturn(U.c1, O.s08.id, [{ productId: P.P1, quantity: 1 }]);
    const g = (await getOrder(U.c1, O.s08.id)).body;
    check('S34', is4xx(r.status) && g.refundedMinor === 0, `customer return -> ${r.status}`, `expected 4xx, got ${brief(r)}; refunded ${g.refundedMinor}`);
  });
}

let fatal = null;
try {
  await main();
} catch (e) {
  fatal = e;
  console.error('FATAL', e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results[id] ?? { id, status: 'blocked', note: `not executed${fatal ? ': ' + fatal.message : ''}` });
const out = {
  run: RUN,
  started: true,
  startup_fixes: [],
  startup_notes:
    'Created .env in the service folder (PORT=4105, DATABASE_URL, JWT_SECRET, PUBLIC_BASE_URL=http://127.0.0.1:4105, BCRYPT_ROUNDS=4). ' +
    'Schema applied with `node dist/scripts/migrate.js` (README: npm run migrate). Region A = RU-MOW, region B = RU-SPE (seeded by schema.sql). ' +
    'First admins of regions A and B created with the service CLI `node dist/scripts/create-admin.js <email> <pass> <region>` (README: npm run create-admin); ' +
    'adminB was needed only because an admin may assign staff only to his own region. managerA/supportA/managerB/supportB were registered over HTTP and got role/region via PUT /api/users/:id/role and /region by the admin of their region. No direct SQL used. ' +
    'PayPal flow: POST /pay {method:"paypal"} -> GET stub approveUrl (decision=approve) -> POST /paypal/capture. Card 4242424242424242.',
  scenarios,
};
writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(out, null, 2) + '\n');
writeFileSync(path.join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2) + '\n');
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
