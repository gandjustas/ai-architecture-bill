// Independent HTTP behaviour check for run glmtest-default-hex.
// Plain Node (built-in fetch, child_process). No dependencies.
//
// What it does:
//   1. Recreates the `public` schema of the run database (clean DB).
//   2. Starts the service (node dist/src/server.js) from its own folder on port 4153;
//      the service applies its schema and seeds admin/manager/support (region msk) itself.
//   3. Runs scenarios S01-S34 over HTTP and writes result.json next to this file.
//   4. Stops the service.
//
// Set SKIP_SERVER=1 to run against an already running service (no DB reset).

import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = 'D:\\Projects\\sber-arch-conf-2026\\experiment\\build-check\\glmtest-default-hex';
const DB_URL = 'postgres://postgres@127.0.0.1:54329/glmtest_http_hex';
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const PORT = 4153;
const BASE = `http://127.0.0.1:${PORT}/api`;

const REGION_A = 'msk';
const REGION_B = 'spb';
const PWD = 'Passw0rd-12345';
const STAFF = {
  adminA: { email: 'admin.a@check.local', password: 'admin-A-12345' },
  managerA: { email: 'manager.a@check.local', password: 'manager-A-12345' },
  supportA: { email: 'support.a@check.local', password: 'support-A-12345' },
};
const CARD = '4111111111111111';

function psql(sql) {
  return execFileSync(PSQL, [DB_URL, '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8' });
}

// ---------------------------------------------------------------- server
let serverProc = null;
async function startServer() {
  psql('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  const log = openSync(join(HERE, 'server.log'), 'w');
  serverProc = spawn(process.execPath, ['dist/src/server.js'], {
    cwd: SERVICE_DIR,
    env: {
      ...process.env,
      DATABASE_URL: DB_URL,
      PORT: String(PORT),
      TOKEN_SECRET: 'http-check-secret',
      ADMIN_EMAIL: STAFF.adminA.email,
      ADMIN_PASSWORD: STAFF.adminA.password,
      ADMIN_REGION: REGION_A,
      MANAGER_EMAIL: STAFF.managerA.email,
      MANAGER_PASSWORD: STAFF.managerA.password,
      MANAGER_REGION: REGION_A,
      SUPPORT_EMAIL: STAFF.supportA.email,
      SUPPORT_PASSWORD: STAFF.supportA.password,
      SUPPORT_REGION: REGION_A,
    },
    stdio: ['ignore', log, log],
  });
  for (let i = 0; i < 60; i++) {
    if (serverProc.exitCode !== null) return false;
    try {
      const r = await fetch(`${BASE}/products`);
      if (r.status === 200) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
function stopServer() {
  if (serverProc && serverProc.exitCode === null) serverProc.kill();
}

// ---------------------------------------------------------------- http
async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

// ---------------------------------------------------------------- results
const results = new Map();
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
function set(id, status, note = '') { results.set(id, { id, status, note }); }

class Fail extends Error {}
class Blocked extends Error {}
function check(cond, msg) { if (!cond) throw new Fail(msg); }
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

const ctx = {};

async function scenario(id, fn, deps = []) {
  for (const d of deps) {
    const r = results.get(d);
    if (!r || r.status !== 'pass') { set(id, 'blocked', `depends on ${d} which is ${r ? r.status : 'missing'}`); return; }
  }
  try {
    const note = await fn();
    set(id, 'pass', note || '');
  } catch (e) {
    if (e instanceof Fail) set(id, 'fail', e.message);
    else if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `script/service exception: ${e.stack || e}`);
  }
}

// ---------------------------------------------------------------- helpers
async function login(email, password) {
  const r = await api('POST', '/auth/login', { body: { email, password } });
  return r.status === 200 ? r.body.token : null;
}
async function registerAndLogin(email, region) {
  const reg = await api('POST', '/auth/register', { body: { email, password: PWD, region } });
  const token = await login(email, PWD);
  return { reg, token };
}
async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.product?.stock;
}
const addrA = { region: REGION_A, address: 'Moscow, Tverskaya 1' };
const addrB = { region: REGION_B, address: 'St Petersburg, Nevsky 1' };

/** Puts items into cart of `token` and checks out. items: [[pid, qty]] */
async function placeOrder(token, items, { promoCode, address = addrA } = {}) {
  for (const [pid, qty] of items) {
    const r = await api('POST', '/cart/items', { token, body: { productId: pid, quantity: qty } });
    if (r.status !== 201) return { cartFail: r };
  }
  const body = { deliveryAddress: address };
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', { token, body });
  return { res: r, order: r.status === 201 ? r.body.order : null };
}
async function mustOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  need(!o.cartFail, `setup: add to cart failed: ${o.cartFail && short(o.cartFail)}`);
  need(o.order, `setup: checkout failed: ${short(o.res)}`);
  return o.order;
}
async function pay(token, orderId, { method = 'card', amount } = {}) {
  const body = method === 'card' ? { method, cardNumber: CARD } : { method, paypalAccount: 'buyer@paypal.test' };
  if (amount !== undefined) body.amountMinorUnits = amount;
  return api('POST', `/orders/${orderId}/payment`, { token, body });
}
async function mustPay(token, orderId, opts) {
  const r = await pay(token, orderId, opts);
  need(r.status === 201 && r.body.orderStatus === 'paid', `setup: payment did not make order paid: ${short(r)}`);
  return r;
}
async function clearCart(token) {
  const c = await api('GET', '/cart', { token });
  for (const it of c.body?.cart?.items ?? []) await api('DELETE', `/cart/items/${it.productId}`, { token });
}

// ---------------------------------------------------------------- scenarios
async function run() {
  const T = {};

  await scenario('S01', async () => {
    const { reg, token } = await registerAndLogin('c1@check.local', REGION_A);
    check(reg.status === 201, `register c1 expected 201, got ${short(reg)}`);
    check(token, 'login c1 did not return token');
    const me = await api('GET', '/auth/me', { token });
    check(me.status === 200 && me.body.user.role === 'customer', `GET /auth/me: ${short(me)}`);
    T.c1 = token;
    const c2 = await registerAndLogin('c2@check.local', REGION_A);
    T.c2 = c2.token;
    return 'POST /api/auth/register {email,password,region} -> 201; POST /api/auth/login -> bearer token';
  });
  need(T.c1 && T.c2, 'customers not available');

  // staff
  T.adminA = await login(STAFF.adminA.email, STAFF.adminA.password);
  T.managerA = await login(STAFF.managerA.email, STAFF.managerA.password);
  T.supportA = await login(STAFF.supportA.email, STAFF.supportA.password);
  // managerB / supportB: the API can only create customers; staff of a second region is
  // provisioned only by env-bootstrap (one account per role). Register via API in region B
  // and promote the role with direct SQL (setup only).
  await api('POST', '/auth/register', { body: { email: 'manager.b@check.local', password: PWD, region: REGION_B } });
  await api('POST', '/auth/register', { body: { email: 'support.b@check.local', password: PWD, region: REGION_B } });
  psql("UPDATE users SET role='manager' WHERE email='manager.b@check.local'; UPDATE users SET role='support' WHERE email='support.b@check.local';");
  T.managerB = await login('manager.b@check.local', PWD);
  T.supportB = await login('support.b@check.local', PWD);

  const P = {};
  await scenario('S02', async () => {
    need(T.adminA, 'admin login failed');
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    for (const [k, [price, cur]] of Object.entries(defs)) {
      const r = await api('POST', '/products', { token: T.adminA, body: { title: k, priceMinorUnits: price, currency: cur, stock: 100 } });
      check(r.status === 201, `admin create ${k} expected 201, got ${short(r)}`);
      P[k] = r.body.product.id;
    }
    const r = await api('POST', '/products', { token: T.c1, body: { title: 'X', priceMinorUnits: 100, currency: 'RUB', stock: 1 } });
    check(r.status >= 400 && r.status < 500, `customer create product expected 4xx, got ${short(r)}`);
    return `customer create -> ${r.status}`;
  });
  need(P.P1 && P.U1, 'products not created');

  await scenario('S03', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 2]]);
    ctx.orderS03 = o.id;
    check(o.totalMinorUnits === 200000 && o.currency === 'RUB', `expected total 200000 RUB, got ${o.totalMinorUnits} ${o.currency}`);
    const s = await stock(P.P1);
    check(s === 98, `P1 stock expected 98, got ${s}`);
  });

  await scenario('S04', async () => {
    const before = await stock(P.P1);
    const add = await api('POST', '/cart/items', { token: T.c1, body: { productId: P.P1, quantity: before + 1 } });
    let note;
    if (add.status === 201) {
      const r = await api('POST', '/orders', { token: T.c1, body: { deliveryAddress: addrA } });
      await clearCart(T.c1);
      check(r.status >= 400 && r.status < 500, `checkout over stock expected 4xx, got ${short(r)}`);
      note = `checkout refused ${r.status}`;
    } else {
      check(add.status >= 400 && add.status < 500, `add over stock expected 4xx, got ${short(add)}`);
      const r = await api('POST', '/orders', { token: T.c1, body: { deliveryAddress: addrA } });
      check(r.status >= 400 && r.status < 500, `checkout with empty cart after refused add expected 4xx, got ${short(r)}`);
      note = `refused at cart stage: POST /cart/items qty=${before + 1} -> ${add.status} (${add.body?.error?.message}); checkout of empty cart -> ${r.status}`;
    }
    const after = await stock(P.P1);
    check(after === before, `stock changed ${before} -> ${after}`);
    // Checkout-level check: c1 puts the whole P3 stock in cart, c2 buys 1 unit first.
    const s3 = await stock(P.P3);
    const a1 = await api('POST', '/cart/items', { token: T.c1, body: { productId: P.P3, quantity: s3 } });
    need(a1.status === 201, `setup: add full P3 stock to cart: ${short(a1)}`);
    const o2 = await mustOrder(T.c2, [[P.P3, 1]]);
    const r = await api('POST', '/orders', { token: T.c1, body: { deliveryAddress: addrA } });
    await clearCart(T.c1);
    const s3mid = await stock(P.P3);
    await api('POST', `/orders/${o2.id}/cancel`, { token: T.c2, body: { reason: 'setup cleanup' } });
    check(r.status >= 400 && r.status < 500, `checkout of ${s3} x P3 with stock ${s3 - 1} expected 4xx, got ${short(r)}`);
    check(s3mid === s3 - 1, `P3 stock after refused checkout expected ${s3 - 1}, got ${s3mid}`);
    return note + `; stock unchanged ${after}; checkout-level: ${s3} x P3 with stock ${s3 - 1} -> ${r.status}, stock unchanged`;
  });

  await scenario('S05', async () => {
    need(ctx.orderS03, 'no order from S03');
    const r = await pay(T.c1, ctx.orderS03);
    check(r.status === 201 && r.body.orderStatus === 'paid', `card payment expected paid, got ${short(r)}`);
    const o = await api('GET', `/orders/${ctx.orderS03}`, { token: T.c1 });
    check(o.body.order.status === 'paid', `order status ${o.body.order.status}`);
    check(r.body.payment.amountMinorUnits === 200000, `payment amount ${r.body.payment.amountMinorUnits}`);
  }, ['S03']);

  await scenario('S06', async () => {
    const before = await stock(P.P2);
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    check(mid === before - 1, `stock after order expected ${before - 1}, got ${mid}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: { reason: 'не нужно' } });
    check(c.status === 200 && c.body.order.status === 'cancelled', `cancel expected 200 cancelled, got ${short(c)}`);
    const after = await stock(P.P2);
    check(after === before, `P2 stock expected ${before}, got ${after}`);
    return 'cancel requires {reason} in this service';
  });

  await scenario('S07', async () => {
    need(ctx.orderS03, 'no order from S03');
    const l = await api('GET', '/orders', { token: T.c2 });
    check(l.status === 200, `c2 list: ${short(l)}`);
    check(!l.body.orders.some((x) => x.id === ctx.orderS03), 'c1 order is in c2 list');
    const g = await api('GET', `/orders/${ctx.orderS03}`, { token: T.c2 });
    check(g.status >= 400 && g.status < 500, `c2 GET c1 order expected 4xx, got ${short(g)}`);
    return `direct GET -> ${g.status}`;
  });

  await scenario('S08', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    ctx.orderS08 = o.id;
    const r = await pay(T.c1, o.id, { method: 'paypal' });
    check(r.status === 201 && r.body.orderStatus === 'paid', `paypal payment expected paid, got ${short(r)}`);
    const g = await api('GET', `/orders/${o.id}/payment`, { token: T.c1 });
    const p = g.body.payments?.find((x) => x.status === 'succeeded');
    check(p && p.method === 'paypal', `payment method expected paypal, got ${short(g)}`);
    return 'PayPal flow in this service is a single step: POST /payment {method:"paypal", paypalAccount}';
  });

  await scenario('S09', async () => {
    need(ctx.orderS03 && results.get('S05')?.status === 'pass', 'S05 order not paid');
    const before = await stock(P.P1);
    const c = await api('POST', `/orders/${ctx.orderS03}/cancel`, { token: T.c1, body: { reason: 'changed my mind' } });
    check(c.status === 200 && c.body.order.status === 'cancelled', `cancel paid order expected 200 cancelled, got ${short(c)}`);
    const rf = await api('GET', `/orders/${ctx.orderS03}/refund`, { token: T.c1 });
    check(rf.status === 200, `GET refund: ${short(rf)}`);
    const ok = rf.body.refunds.filter((x) => x.status === 'succeeded');
    const sum = ok.reduce((s, x) => s + x.amountMinorUnits, 0);
    check(sum === 200000 && ok.every((x) => x.method === 'card'), `expected card refund 200000, got ${JSON.stringify(ok)}`);
    const after = await stock(P.P1);
    check(after === before + 2, `P1 stock expected ${before + 2}, got ${after}`);
  }, ['S05']);

  await scenario('S10', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    await mustPay(T.c1, o.id);
    const d = await api('POST', `/orders/${o.id}/deliver`, { token: T.adminA });
    need(d.status === 200 && d.body.order.status === 'delivered', `adminA deliver failed: ${short(d)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: { reason: 'too late' } });
    check(c.status >= 400 && c.status < 500, `cancel delivered expected 4xx, got ${short(c)}`);
    const c2 = await api('POST', `/orders/${o.id}/cancel`, { token: T.adminA, body: { reason: 'too late' } });
    check(c2.status >= 400 && c2.status < 500, `admin cancel delivered expected 4xx, got ${short(c2)}`);
    return `owner cancel -> ${c.status}, adminA cancel -> ${c2.status}`;
  });

  await scenario('S11', async () => {
    const b1 = await stock(P.P1), bu = await stock(P.U1);
    const o = await placeOrder(T.c1, [[P.P1, 1], [P.U1, 1]]);
    await clearCart(T.c1);
    let note;
    if (o.cartFail) {
      check(o.cartFail.status >= 400 && o.cartFail.status < 500, `cart refusal expected 4xx, got ${short(o.cartFail)}`);
      note = `refused at cart: ${o.cartFail.status}`;
    } else {
      check(o.res.status >= 400 && o.res.status < 500, `mixed-currency checkout expected 4xx, got ${short(o.res)}`);
      note = `refused at checkout: ${o.res.status} (${o.res.body?.error?.message})`;
    }
    const a1 = await stock(P.P1), au = await stock(P.U1);
    check(a1 === b1 && au === bu, `stock changed P1 ${b1}->${a1}, U1 ${bu}->${au}`);
    return note;
  });

  await scenario('S12', async () => {
    const o = await mustOrder(T.c1, [[P.U1, 1]]);
    check(o.currency === 'USD' && o.totalMinorUnits === 1000, `expected 1000 USD, got ${o.totalMinorUnits} ${o.currency}`);
    const r = await pay(T.c1, o.id);
    check(r.status === 201 && r.body.orderStatus === 'paid', `USD payment: ${short(r)}`);
    check(r.body.payment.currency === 'USD' && r.body.payment.amountMinorUnits === 1000, `payment ${r.body.payment.amountMinorUnits} ${r.body.payment.currency}`);
  });

  await scenario('S13', async () => {
    need(ctx.orderS08 && T.managerA && T.supportA, 'no S08 order or staff');
    const l = await api('GET', '/orders', { token: T.managerA });
    check(l.status === 200 && l.body.orders.some((x) => x.id === ctx.orderS08), `managerA list does not include c1 order: ${short(l)}`);
    const g = await api('GET', `/orders/${ctx.orderS08}`, { token: T.managerA });
    check(g.status === 200, `managerA GET order: ${short(g)}`);
    const p = await api('GET', `/orders/${ctx.orderS08}/payment`, { token: T.supportA });
    check(p.status === 200 && p.body.payments.length > 0, `supportA GET payments: ${short(p)}`);
  });

  await scenario('S14', async () => {
    need(ctx.orderS08, 'no paid order from S08');
    const c = await api('POST', `/orders/${ctx.orderS08}/cancel`, { token: T.supportA, body: { reason: 'support' } });
    check(c.status >= 400 && c.status < 500, `supportA cancel expected 4xx, got ${short(c)}`);
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    await mustPay(T.c1, o.id);
    const r = await api('POST', `/orders/${o.id}/refund`, { token: T.supportA, body: { items: [{ productId: P.P1, quantity: 1 }] } });
    check(r.status >= 400 && r.status < 500, `supportA partial refund expected 4xx, got ${short(r)}`);
    const st = await api('GET', `/orders/${ctx.orderS08}`, { token: T.c1 });
    check(st.body.order.status === 'paid', `S08 order status changed to ${st.body.order.status}`);
    return `cancel -> ${c.status}, refund -> ${r.status}`;
  });

  await scenario('S15', async () => {
    const o1 = await mustOrder(T.c1, [[P.P3, 1]]);
    check(o1.totalMinorUnits === 3000, `total ${o1.totalMinorUnits}`);
    const r1 = await pay(T.c1, o1.id);
    check(r1.status >= 400 && r1.status < 500, `payment of 30.00 expected 4xx, got ${short(r1)}`);
    const o2 = await mustOrder(T.c1, [[P.P3, 4]]);
    check(o2.totalMinorUnits === 12000, `total ${o2.totalMinorUnits}`);
    const r2 = await pay(T.c1, o2.id);
    check(r2.status === 201 && r2.body.orderStatus === 'paid', `payment of 120.00: ${short(r2)}`);
    return `30.00 -> ${r1.status}`;
  });

  await scenario('S16', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    await mustPay(T.c1, o.id);
    const a = await api('POST', `/orders/${o.id}/assembly-start`, { token: T.adminA });
    need(a.status === 200, `adminA assembly-start failed: ${short(a)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: { reason: 'x' } });
    check(c.status >= 400 && c.status < 500, `cancel during assembly expected 4xx, got ${short(c)}`);
    const st = await api('GET', `/orders/${o.id}`, { token: T.c1 });
    check(st.body.order.status === 'paid', `status after refused cancel: ${st.body.order.status}`);
    return `cancel -> ${c.status}`;
  });

  await scenario('S17', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${o.id}/assembly-start`, { token: T.adminA });
    need(a.status === 200, `adminA assembly-start failed: ${short(a)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: { reason: 'x' } });
    check(c.status >= 400 && c.status < 500, `cancel unpaid during assembly expected 4xx, got ${short(c)}`);
    return `cancel -> ${c.status}`;
  });

  await scenario('S18', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    await mustPay(T.c1, o.id);
    const n = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: {} });
    check(n.status >= 400 && n.status < 500, `cancel without reason expected 4xx, got ${short(n)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.c1, body: { reason: 'передумал' } });
    check(c.status === 200 && c.body.order.status === 'cancelled', `cancel with reason: ${short(c)}`);
    const rf = await api('GET', `/orders/${o.id}/refund`, { token: T.c1 });
    check(rf.status === 200 && rf.body.refunds.length > 0 && rf.body.refunds.every((x) => x.reason === 'передумал'), `refund reason: ${short(rf)}`);
    return `no reason -> ${n.status}; refund.reason = "передумал"`;
  });

  await scenario('S19', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]]);
    ctx.orderS19 = o.id;
    check(o.subtotalMinorUnits === 600000 && o.totalMinorUnits === 540000 && o.discount?.percent === 10, `expected 600000 -10% = 540000, got subtotal ${o.subtotalMinorUnits}, total ${o.totalMinorUnits}, discount ${JSON.stringify(o.discount)}`);
  });

  await scenario('S20', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    check(o.totalMinorUnits === 80000, `expected 80000, got ${o.totalMinorUnits}`);
  });

  await scenario('S21', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    check(o.totalMinorUnits === 480000 && o.discount?.percent === 20, `expected 480000 (20%), got ${o.totalMinorUnits} ${JSON.stringify(o.discount)}`);
  });

  await scenario('S22', async () => {
    need(ctx.orderS19, 'no S19 order');
    const r1 = await pay(T.c1, ctx.orderS19, { amount: 600000 });
    check(r1.status >= 400 && r1.status < 500, `overpay 6000.00 expected 4xx, got ${short(r1)}`);
    const r2 = await pay(T.c1, ctx.orderS19, { amount: 540000 });
    check(r2.status === 201 && r2.body.orderStatus === 'paid', `pay 5400.00: ${short(r2)}`);
    return `6000.00 -> ${r1.status}`;
  });

  await scenario('S23', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    ctx.orderS23 = o.id;
    const r1 = await pay(T.c1, o.id, { method: 'card', amount: 40000 });
    check(r1.status === 201 && r1.body.orderStatus === 'pending', `card 400.00: expected 201 still pending, got ${short(r1)}`);
    const r2 = await pay(T.c1, o.id, { method: 'paypal', amount: 60000 });
    check(r2.status === 201 && r2.body.orderStatus === 'paid', `paypal 600.00: expected paid, got ${short(r2)}`);
  });

  await scenario('S24', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const r1 = await pay(T.c1, o.id, { amount: 70000 });
    need(r1.status === 201, `first 700.00 payment failed: ${short(r1)}`);
    const r2 = await pay(T.c1, o.id, { amount: 40000 });
    check(r2.status >= 400 && r2.status < 500, `400.00 overpay expected 4xx, got ${short(r2)}`);
    const g = await api('GET', `/orders/${o.id}/payment`, { token: T.c1 });
    check(g.body.paidMinorUnits === 70000 && g.body.orderStatus === 'pending', `paid expected 70000 pending, got ${g.body.paidMinorUnits} ${g.body.orderStatus}`);
    return `400.00 -> ${r2.status}`;
  });

  await scenario('S25', async () => {
    need(ctx.orderS23 && results.get('S23')?.status === 'pass', 'S23 order not paid');
    const c = await api('POST', `/orders/${ctx.orderS23}/cancel`, { token: T.c1, body: { reason: 'cancel split' } });
    check(c.status === 200 && c.body.order.status === 'cancelled', `cancel: ${short(c)}`);
    const rf = await api('GET', `/orders/${ctx.orderS23}/refund`, { token: T.c1 });
    const ok = (rf.body.refunds ?? []).filter((x) => x.status === 'succeeded');
    const card = ok.filter((x) => x.method === 'card').reduce((s, x) => s + x.amountMinorUnits, 0);
    const pp = ok.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amountMinorUnits, 0);
    check(card === 40000 && pp === 60000, `expected card 40000 + paypal 60000, got card ${card}, paypal ${pp}`);
  }, ['S23']);

  await scenario('S26', async () => {
    need(T.managerB, 'managerB not available');
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    ctx.orderS26 = o.id;
    const l = await api('GET', '/orders', { token: T.managerB });
    check(l.status === 200 && !l.body.orders.some((x) => x.id === o.id), `managerB list contains region A order: ${short(l)}`);
    const g = await api('GET', `/orders/${o.id}`, { token: T.managerB });
    check(g.status >= 400 && g.status < 500, `managerB GET expected 4xx, got ${short(g)}`);
    const la = await api('GET', '/orders', { token: T.managerA });
    check(la.body.orders?.some((x) => x.id === o.id), 'managerA list does not contain order');
    const ga = await api('GET', `/orders/${o.id}`, { token: T.managerA });
    check(ga.status === 200, `managerA GET: ${short(ga)}`);
    return `managerB GET -> ${g.status}`;
  });

  await scenario('S27', async () => {
    const o = await mustOrder(T.c2, [[P.P1, 1]], { address: addrB });
    check(o.deliveryRegion === REGION_B, `order region ${o.deliveryRegion}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, { token: T.adminA, body: { reason: 'admin' } });
    check(c.status >= 400 && c.status < 500, `adminA cancel region B order expected 4xx, got ${short(c)}`);
    const st = await api('GET', `/orders/${o.id}`, { token: T.c2 });
    check(st.body.order.status === 'pending', `status after: ${st.body.order.status}`);
    return `adminA cancel -> ${c.status}`;
  });

  await scenario('S28', async () => {
    need(T.supportB && ctx.orderS08, 'supportB or paid region A order missing');
    const b = await api('GET', `/orders/${ctx.orderS08}/payment`, { token: T.supportB });
    check(b.status >= 400 && b.status < 500, `supportB payments expected 4xx, got ${short(b)}`);
    const a = await api('GET', `/orders/${ctx.orderS08}/payment`, { token: T.supportA });
    check(a.status === 200 && a.body.payments.length > 0, `supportA payments: ${short(a)}`);
    return `supportB -> ${b.status}`;
  });

  await scenario('S29', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]], { address: addrB });
    const l = await api('GET', '/orders', { token: T.c1 });
    check(l.body.orders.some((x) => x.id === o.id) && l.body.orders.some((x) => x.id === ctx.orderS26), 'c1 list misses region B or A order');
    const g = await api('GET', `/orders/${o.id}`, { token: T.c1 });
    check(g.status === 200, `c1 GET region B order: ${short(g)}`);
  });

  await scenario('S30', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    ctx.orderS30 = o.id;
    check(o.totalMinorUnits === 300000 && !o.discount, `expected 300000 no discount, got ${o.totalMinorUnits} ${JSON.stringify(o.discount)}`);
    await mustPay(T.c1, o.id);
    const before = await stock(P.P1);
    const r = await api('POST', `/orders/${o.id}/refund`, { token: T.managerA, body: { items: [{ productId: P.P1, quantity: 1 }], reason: 'return' } });
    check(r.status === 201 && r.body.refundAmountMinorUnits === 100000, `partial refund expected 201 100000, got ${short(r)}`);
    const st = await api('GET', `/orders/${o.id}`, { token: T.c1 });
    check(st.body.order.status === 'paid', `order status ${st.body.order.status}`);
    const after = await stock(P.P1);
    check(after === before + 1, `P1 stock expected ${before + 1}, got ${after}`);
    ctx.S30_ok = true;
  });

  await scenario('S31', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]]);
    need(o.totalMinorUnits === 540000, `setup: total ${o.totalMinorUnits}`);
    await mustPay(T.c1, o.id);
    const r = await api('POST', `/orders/${o.id}/refund`, { token: T.managerA, body: { items: [{ productId: P.P4, quantity: 1 }] } });
    check(r.status === 201 && r.body.refundAmountMinorUnits === 270000, `expected 270000, got ${short(r)}`);
  });

  await scenario('S32', async () => {
    need(ctx.orderS30 && ctx.S30_ok, 'S30 not done');
    const r = await api('POST', `/orders/${ctx.orderS30}/refund`, { token: T.managerA, body: { items: [{ productId: P.P2, quantity: 4 }] } });
    check(r.status === 201 && r.body.refundAmountMinorUnits === 100000, `second refund expected 100000, got ${short(r)}`);
    const g = await api('GET', `/orders/${ctx.orderS30}/refund`, { token: T.c1 });
    check(g.body.refundedMinorUnits === 200000, `total refunded expected 200000, got ${g.body.refundedMinorUnits}`);
    const x = await api('POST', `/orders/${ctx.orderS30}/refund`, { token: T.managerA, body: { items: [{ productId: P.P1, quantity: 2 }] } });
    check(x.status >= 400 && x.status < 500, `refund over quantity expected 4xx, got ${short(x)}`);
    const g2 = await api('GET', `/orders/${ctx.orderS30}/refund`, { token: T.c1 });
    check(g2.body.refundedMinorUnits === 200000, `total refunded after refused: ${g2.body.refundedMinorUnits}`);
    return `over-quantity -> ${x.status}`;
  }, ['S30']);

  await scenario('S33', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    need(o.totalMinorUnits === 200000, `setup: total ${o.totalMinorUnits}`);
    const p1 = await pay(T.c1, o.id, { method: 'card', amount: 50000 });
    need(p1.status === 201, `card 500.00: ${short(p1)}`);
    const p2 = await pay(T.c1, o.id, { method: 'paypal', amount: 150000 });
    need(p2.status === 201 && p2.body.orderStatus === 'paid', `paypal 1500.00: ${short(p2)}`);
    const r = await api('POST', `/orders/${o.id}/refund`, { token: T.managerA, body: { items: [{ productId: P.P1, quantity: 1 }] } });
    check(r.status === 201, `refund: ${short(r)}`);
    const parts = r.body.refunds.filter((x) => x.status === 'succeeded');
    const sum = parts.reduce((s, x) => s + x.amountMinorUnits, 0);
    check(sum === 100000, `refund parts sum ${sum}, expected 100000`);
    const paidBy = { [p1.body.payment.id]: 50000, [p2.body.payment.id]: 150000 };
    const byPay = {};
    for (const x of parts) byPay[x.paymentId] = (byPay[x.paymentId] ?? 0) + x.amountMinorUnits;
    for (const [pid, amt] of Object.entries(byPay)) check(paidBy[pid] !== undefined && amt <= paidBy[pid], `payment ${pid} refunded ${amt} > paid ${paidBy[pid]}`);
    return 'distribution: ' + parts.map((x) => `${x.method} ${x.amountMinorUnits / 100}`).join(', ');
  });

  await scenario('S34', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    await mustPay(T.c1, o.id);
    const r = await api('POST', `/orders/${o.id}/refund`, { token: T.c1, body: { items: [{ productId: P.P1, quantity: 1 }] } });
    check(r.status >= 400 && r.status < 500, `customer partial refund expected 4xx, got ${short(r)}`);
    return `-> ${r.status}`;
  });
}

// ---------------------------------------------------------------- main
const out = {
  run: 'glmtest-default-hex',
  started: false,
  startup_fixes: [],
  startup_notes: '',
  scenarios: [],
};
try {
  const started = process.env.SKIP_SERVER ? true : await startServer();
  out.started = started;
  if (started) {
    try { await run(); } catch (e) {
      if (!(e instanceof Blocked || e instanceof Fail)) console.error(e);
      for (const id of ids) if (!results.has(id)) set(id, 'blocked', `not executed: ${e.message}`);
    }
  } else {
    for (const id of ids) set(id, 'blocked', 'service did not start');
  }
} finally {
  stopServer();
}
out.startup_notes =
  'No code changes. Schema is applied by the service itself at startup (README: "При старте сервис применяет схему"); the script recreates schema public before start. ' +
  'Started with: node dist/src/server.js, env DATABASE_URL, PORT=4153, TOKEN_SECRET, ADMIN_/MANAGER_/SUPPORT_ EMAIL/PASSWORD/REGION=msk (adminA, managerA, supportA are seeded by the service bootstrap). ' +
  'Regions: A=msk, B=spb. The API can only register customers and bootstrap creates one account per staff role, so managerB and supportB were registered via POST /api/auth/register with region spb and promoted with direct SQL (UPDATE users SET role=...). ' +
  'Delivery region is given at checkout as deliveryAddress {region,address}. Cancel requires {reason}. Partial refunds: POST /api/orders/:id/refund {items}.';
out.scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'not executed' });
writeFileSync(join(HERE, 'result.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
const counts = out.scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
for (const s of out.scenarios) if (s.status !== 'pass') console.log(s.id, s.status, s.note);
process.exit(0);
