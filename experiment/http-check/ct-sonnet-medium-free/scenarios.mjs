// HTTP scenarios S01-S34 for run ct-sonnet-medium-free.
// Usage (on a clean database, service started with ADMIN_EMAIL=admina@test.local):
//   sh reset_db.sh   # clean schema + startup fix
//   (start service)  # see result.json startup_notes
//   node scenarios.mjs
// Plain Node 18+ fetch, no dependencies. Money in minor units (kopecks / cents).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4408';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const ADMIN_EMAIL = 'admina@test.local';
const PASSWORD = 'secret123';
const CARD = { number: '4111111111111111', expiry: '12/30', cvc: '123' };

const log = [];
async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is4xx = (s) => s >= 400 && s < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;

const results = {};
const ctx = {};
class Blocked extends Error {}
function check(cond, msg) { if (!cond) throw new Error(msg); }
function need(v, msg) { if (v === undefined || v === null) throw new Blocked(msg); return v; }

async function scenario(id, fn) {
  try {
    const note = await fn();
    results[id] = { id, status: 'pass', note: note || '' };
  } catch (e) {
    if (e instanceof Blocked) results[id] = { id, status: 'blocked', note: e.message };
    else results[id] = { id, status: 'fail', note: e.message };
  }
  console.log(id, results[id].status, results[id].note);
}

// ---------- helpers ----------
async function register(email) {
  const r = await http('POST', '/auth/register', null, { email, password: PASSWORD });
  return r;
}
async function login(email) {
  const r = await http('POST', '/auth/login', null, { email, password: PASSWORD });
  return r;
}
async function stock(pid) {
  const r = await http('GET', '/products/' + pid);
  return r.body?.stock;
}
async function getOrder(token, id) { return http('GET', '/orders/' + id, token); }

/** Puts items in the cart and places the order. items: [[productId, qty], ...] */
async function placeOrder(token, items, { region = 'A', promo } = {}) {
  await http('DELETE', '/cart', token);
  for (const [productId, quantity] of items) {
    const r = await http('POST', '/cart/items', token, { productId, quantity });
    if (r.status !== 201) return { cartError: r };
  }
  const body = { deliveryAddress: { region, address: `Region ${region}, Main st. 1` } };
  if (promo) body.promoCode = promo;
  return http('POST', '/orders', token, body);
}
async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.cartError) throw new Blocked('could not put items in cart: ' + short(r.cartError));
  if (r.status !== 201) throw new Blocked('could not place order: ' + short(r));
  return r.body;
}
function pay(token, orderId, method, amountKopecks, payerEmail = 'payer@paypal.test') {
  const body = { method };
  if (method === 'card') body.card = CARD;
  else body.paypal = { email: payerEmail };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  return http('POST', `/orders/${orderId}/pay`, token, body);
}
async function mustPay(token, orderId, method, amount) {
  const r = await pay(token, orderId, method, amount);
  if (r.status !== 200) throw new Blocked(`payment (${method}${amount ? ' ' + amount : ''}) failed: ` + short(r));
  return r.body;
}
const cancel = (token, id, reason) => http('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });
const refundItems = (token, id, items, reason = 'возврат части') =>
  http('POST', `/orders/${id}/refunds`, token, { items: items.map(([productId, quantity]) => ({ productId, quantity })), reason });

// ---------- setup: users ----------
async function setupUsers() {
  const users = { adminA: ADMIN_EMAIL, managerA: 'managera@test.local', managerB: 'managerb@test.local',
    supportA: 'supporta@test.local', supportB: 'supportb@test.local', c1: 'c1@test.local', c2: 'c2@test.local' };
  ctx.ids = {}; ctx.tok = {};
  for (const [k, email] of Object.entries(users)) {
    const r = await register(email);
    if (r.status === 201) ctx.ids[k] = r.body.id;
    ctx.regStatus = ctx.regStatus || {}; ctx.regStatus[k] = r;
  }
  const la = await login(ADMIN_EMAIL);
  ctx.tok.adminA = la.body?.token;
  ctx.adminRole = la.body?.user?.role;
  const A = ctx.tok.adminA;
  const setup = [];
  if (A) {
    setup.push(await http('PUT', `/users/${ctx.ids.adminA}/region`, A, { region: 'A' }));
    for (const [k, role, region] of [['managerA', 'manager', 'A'], ['managerB', 'manager', 'B'], ['supportA', 'support', 'A'], ['supportB', 'support', 'B']]) {
      setup.push(await http('PUT', `/users/${ctx.ids[k]}/role`, A, { role }));
      setup.push(await http('PUT', `/users/${ctx.ids[k]}/region`, A, { region }));
    }
  }
  ctx.setupOk = setup.length > 0 && setup.every(r => r.status === 200);
  for (const k of Object.keys(users)) {
    if (k === 'adminA') continue;
    const r = await login(users[k]);
    ctx.tok[k] = r.body?.token;
  }
}

// ---------- scenarios ----------
async function main() {
  await setupUsers();

  await scenario('S01', async () => {
    const reg = ctx.regStatus.c1;
    check(reg.status === 201, 'expected register 201, got ' + short(reg));
    const r = await login('c1@test.local');
    check(r.status === 200 && typeof r.body?.token === 'string', 'expected login token, got ' + short(r));
    const me = await http('GET', '/orders', r.body.token);
    check(me.status === 200, 'token not accepted: ' + short(me));
    return 'POST /auth/register -> 201, POST /auth/login -> JWT; first admin via ADMIN_EMAIL env';
  });

  await scenario('S02', async () => {
    const A = need(ctx.tok.adminA, 'no admin token');
    check(ctx.adminRole === 'admin', 'ADMIN_EMAIL user is not admin: ' + ctx.adminRole);
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    ctx.p = {};
    for (const [name, [priceKopecks, currency]] of Object.entries(defs)) {
      const r = await http('POST', '/products', A, { name, priceKopecks, stock: 100, currency });
      check(r.status === 201, `admin create ${name}: expected 201, got ` + short(r));
      ctx.p[name] = r.body.id;
    }
    const c = await http('POST', '/products', ctx.tok.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    check(is4xx(c.status), 'customer create product: expected 4xx, got ' + short(c));
    return `customer -> ${c.status}`;
  });
  const P = () => need(ctx.p?.P1 && ctx.p, 'products not created');
  const c1 = () => need(ctx.tok.c1, 'no c1 token');

  await scenario('S03', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 2]]);
    ctx.s03 = o.id;
    const st = await stock(p.P1);
    check(o.totalKopecks === 200000 && o.currency === 'RUB', `expected total 200000 RUB, got ${o.totalKopecks} ${o.currency}`);
    check(st === 98, `expected P1 stock 98, got ${st}`);
  });

  await scenario('S04', async () => {
    const p = P();
    const before = await stock(p.P1);
    const r = await placeOrder(c1(), [[p.P1, before + 1]]);
    const resp = r.cartError || r;
    const after = await stock(p.P1);
    await http('DELETE', '/cart', c1());
    check(is4xx(resp.status), `expected 4xx, got ${short(resp)}`);
    check(after === before, `stock changed ${before} -> ${after}`);
    return `refused at ${r.cartError ? 'cart' : 'order'} with ${resp.status}; stock ${after}`;
  });

  await scenario('S05', async () => {
    const id = need(ctx.s03, 'no order from S03');
    const r = await pay(c1(), id, 'card');
    check(r.status === 200, 'pay: expected 200, got ' + short(r));
    check(r.body.status === 'paid', 'expected status paid, got ' + r.body.status);
    ctx.s05 = id;
  });

  await scenario('S06', async () => {
    const p = P();
    const before = await stock(p.P2);
    const o = await mustOrder(c1(), [[p.P2, 1]]);
    const mid = await stock(p.P2);
    const r = await cancel(c1(), o.id, 'не нужен');
    const after = await stock(p.P2);
    check(r.status === 200 && r.body.status === 'cancelled', 'cancel: expected cancelled, got ' + short(r));
    check(mid === before - 1 && after === before, `stock P2: before ${before}, after order ${mid}, after cancel ${after}`);
  });

  await scenario('S07', async () => {
    const id = need(ctx.s03, 'no order from S03');
    const c2 = need(ctx.tok.c2, 'no c2 token');
    const list = await http('GET', '/orders', c2);
    check(list.status === 200, 'list: ' + short(list));
    check(!list.body.some(o => o.id === id), 'c1 order present in c2 list');
    const g = await getOrder(c2, id);
    check(is4xx(g.status), 'direct get: expected 4xx, got ' + short(g));
    return `direct GET -> ${g.status}`;
  });

  await scenario('S08', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    const r = await pay(c1(), o.id, 'paypal');
    check(r.status === 200, 'paypal pay: expected 200, got ' + short(r));
    check(r.body.status === 'paid', 'expected paid, got ' + r.body.status);
    const pm = r.body.payments?.[0];
    check(pm?.method === 'paypal' && r.body.paymentMethod === 'paypal', 'payment method not paypal: ' + JSON.stringify(r.body.payments));
    ctx.s08 = o.id;
    return 'PayPal flow is a single call POST /orders/:id/pay {method:"paypal", paypal:{email}} (create+capture inside the service)';
  });

  await scenario('S09', async () => {
    const id = need(ctx.s05, 'S05 order not paid');
    const p = P();
    const before = await stock(p.P1);
    const r = await cancel(c1(), id, 'передумал');
    const after = await stock(p.P1);
    check(r.status === 200 && r.body.status === 'cancelled', 'cancel: ' + short(r));
    const pm = r.body.payments;
    check(pm.length === 1 && pm[0].method === 'card' && pm[0].refundedKopecks === 200000 && pm[0].status === 'refunded' && pm[0].refundRef,
      'expected card refund 200000, got ' + JSON.stringify(pm));
    check(after === before + 2, `P1 stock ${before} -> ${after}, expected +2`);
    return 'refund recorded on payment (refundedKopecks=200000, refundRef, status refunded)';
  });

  await scenario('S10', async () => {
    const p = P();
    const A = need(ctx.tok.adminA, 'no admin');
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    await mustPay(c1(), o.id, 'card');
    const d = await http('POST', `/orders/${o.id}/deliver`, A);
    if (d.status !== 200 || d.body.status !== 'delivered') throw new Blocked('could not mark delivered: ' + short(d));
    const r = await cancel(c1(), o.id, 'передумал');
    check(is4xx(r.status), 'cancel delivered: expected 4xx, got ' + short(r));
    const g = await getOrder(c1(), o.id);
    check(g.body.status === 'delivered', 'status changed to ' + g.body.status);
    return `cancel -> ${r.status}`;
  });

  await scenario('S11', async () => {
    const p = P();
    await http('DELETE', '/cart', c1());
    const a = await http('POST', '/cart/items', c1(), { productId: p.P1, quantity: 1 });
    const b = await http('POST', '/cart/items', c1(), { productId: p.U1, quantity: 1 });
    let refusedAt = null;
    if (is4xx(b.status)) refusedAt = 'cart ' + b.status;
    else {
      const o = await http('POST', '/orders', c1(), { deliveryAddress: { region: 'A', address: 'x' } });
      if (is4xx(o.status)) refusedAt = 'order ' + o.status;
      else { await http('DELETE', '/cart', c1()); throw new Error('mixed order accepted: ' + short(o)); }
    }
    await http('DELETE', '/cart', c1());
    check(a.status === 201, 'P1 to cart failed: ' + short(a));
    return 'refused at ' + refusedAt;
  });

  await scenario('S12', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.U1, 1]]);
    check(o.currency === 'USD' && o.totalKopecks === 1000, `expected 1000 USD, got ${o.totalKopecks} ${o.currency}`);
    const r = await pay(c1(), o.id, 'card');
    check(r.status === 200 && r.body.status === 'paid', 'pay: ' + short(r));
    check(r.body.payments[0].currency === 'USD' && r.body.payments[0].amountKopecks === 1000, 'payment: ' + JSON.stringify(r.body.payments));
  });

  await scenario('S13', async () => {
    const id = need(ctx.s08, 'no paid order from S08');
    const mA = need(ctx.tok.managerA, 'no managerA'); const sA = need(ctx.tok.supportA, 'no supportA');
    if (!ctx.setupOk) throw new Blocked('roles/regions setup failed');
    const g = await getOrder(mA, id);
    check(g.status === 200, 'managerA get c1 order: ' + short(g));
    const l = await http('GET', '/orders', mA);
    check(l.status === 200 && l.body.some(o => o.id === id), 'c1 order not in managerA list');
    const pm = await http('GET', '/payments', sA);
    check(pm.status === 200 && pm.body.some(x => x.orderId === id), 'supportA payments list lacks order region A: ' + short(pm));
  });

  await scenario('S14', async () => {
    const p = P(); const sA = need(ctx.tok.supportA, 'no supportA');
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    await mustPay(c1(), o.id, 'card');
    const r1 = await refundItems(sA, o.id, [[p.P1, 1]]);
    const r2 = await cancel(sA, o.id, 'support cancel');
    const g = await getOrder(c1(), o.id);
    check(is4xx(r1.status), 'support partial refund: expected 4xx, got ' + short(r1));
    check(is4xx(r2.status), 'support cancel with refund: expected 4xx, got ' + short(r2));
    check(g.body.status === 'paid' && g.body.refundedKopecks === 0, 'order changed: ' + g.body.status + ' refunded ' + g.body.refundedKopecks);
    return `refund -> ${r1.status}, cancel -> ${r2.status}`;
  });

  await scenario('S15', async () => {
    const p = P();
    const o1 = await mustOrder(c1(), [[p.P3, 1]]);
    check(o1.totalKopecks === 3000, 'total ' + o1.totalKopecks);
    const r1 = await pay(c1(), o1.id, 'card');
    check(is4xx(r1.status), '30.00 payment: expected 4xx, got ' + short(r1));
    const o2 = await mustOrder(c1(), [[p.P3, 4]]);
    const r2 = await pay(c1(), o2.id, 'card');
    check(r2.status === 200 && r2.body.status === 'paid', '120.00 payment: ' + short(r2));
    return `30.00 -> ${r1.status}`;
  });

  await scenario('S16', async () => {
    const p = P(); const mA = need(ctx.tok.managerA, 'no managerA');
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    await mustPay(c1(), o.id, 'card');
    const a = await http('POST', `/orders/${o.id}/start-assembly`, mA);
    if (a.status !== 200) throw new Blocked('start assembly failed: ' + short(a));
    const r = await cancel(c1(), o.id, 'передумал');
    check(is4xx(r.status), 'cancel: expected 4xx, got ' + short(r));
    const g = await getOrder(c1(), o.id);
    check(g.body.status === 'paid', 'status ' + g.body.status);
    return `cancel -> ${r.status}`;
  });

  await scenario('S17', async () => {
    const p = P(); const A = need(ctx.tok.adminA, 'no admin');
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    const a = await http('POST', `/orders/${o.id}/start-assembly`, A);
    if (a.status !== 200) throw new Blocked('start assembly failed: ' + short(a));
    const r = await cancel(c1(), o.id, 'передумал');
    check(is4xx(r.status), 'cancel: expected 4xx, got ' + short(r));
    return `cancel -> ${r.status}`;
  });

  await scenario('S18', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    await mustPay(c1(), o.id, 'card');
    const r0 = await cancel(c1(), o.id);
    const r0b = await cancel(c1(), o.id, '   ');
    check(is4xx(r0.status) && is4xx(r0b.status), `cancel without reason: expected 4xx, got ${short(r0)} / ${short(r0b)}`);
    const r = await cancel(c1(), o.id, 'передумал');
    check(r.status === 200 && r.body.status === 'cancelled', 'cancel with reason: ' + short(r));
    const g = await getOrder(c1(), o.id);
    check(g.body.cancelReason === 'передумал', 'reason not visible: cancelReason=' + g.body.cancelReason);
    check(g.body.payments[0].refundedKopecks === 100000, 'payment not refunded: ' + JSON.stringify(g.body.payments));
    return `no reason -> ${r0.status}; reason visible in order.cancelReason (cancel refund is not a separate refund object in API: refunds=[${g.body.refunds.length}], refund recorded on payment)`;
  });

  await scenario('S19', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P4, 2]]);
    ctx.s19 = o.id;
    check(o.subtotalKopecks === 600000 && o.discountKopecks === 60000 && o.totalKopecks === 540000,
      `expected 600000-60000=540000, got ${o.subtotalKopecks}-${o.discountKopecks}=${o.totalKopecks}`);
  });

  await scenario('S20', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]], { promo: 'SALE20' });
    check(o.totalKopecks === 80000, 'expected 80000, got ' + o.totalKopecks);
  });

  await scenario('S21', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P4, 2]], { promo: 'SALE20' });
    check(o.totalKopecks === 480000, 'expected 480000, got ' + o.totalKopecks + ' (discount ' + o.discountKopecks + ')');
  });

  await scenario('S22', async () => {
    const id = need(ctx.s19, 'no S19 order');
    const r1 = await pay(c1(), id, 'card', 600000);
    check(is4xx(r1.status), 'pay 6000.00: expected 4xx, got ' + short(r1));
    const r2 = await pay(c1(), id, 'card', 540000);
    check(r2.status === 200 && r2.body.status === 'paid', 'pay 5400.00: ' + short(r2));
    return `6000.00 -> ${r1.status}`;
  });

  await scenario('S23', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    const r1 = await pay(c1(), o.id, 'card', 40000);
    check(r1.status === 200 && r1.body.status !== 'paid', 'after 400.00: ' + short(r1));
    const r2 = await pay(c1(), o.id, 'paypal', 60000);
    check(r2.status === 200 && r2.body.status === 'paid', 'after paypal 600.00: ' + short(r2));
    ctx.s23 = o.id;
    return `status after 400.00: ${r1.body.status}, paidKopecks ${r1.body.paidKopecks}`;
  });

  await scenario('S24', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    const r1 = await pay(c1(), o.id, 'card', 70000);
    if (r1.status !== 200) throw new Error('payment 700.00 refused: ' + short(r1));
    const r2 = await pay(c1(), o.id, 'card', 40000);
    check(is4xx(r2.status), 'pay 400.00: expected 4xx, got ' + short(r2));
    const g = await getOrder(c1(), o.id);
    check(g.body.paidKopecks === 70000 && g.body.status === 'new', `paid ${g.body.paidKopecks}, status ${g.body.status}`);
    return `400.00 -> ${r2.status}`;
  });

  await scenario('S25', async () => {
    const id = need(ctx.s23, 'S23 order not paid');
    const r = await cancel(c1(), id, 'передумал');
    check(r.status === 200 && r.body.status === 'cancelled', 'cancel: ' + short(r));
    const pm = r.body.payments.map(x => `${x.method}:${x.refundedKopecks}/${x.amountKopecks}`).sort().join(',');
    check(pm === 'card:40000/40000,paypal:60000/60000', 'expected card 40000 + paypal 60000 refunded, got ' + pm);
    return pm;
  });

  await scenario('S26', async () => {
    const id = need(ctx.s08, 'no c1 region A order');
    const mB = need(ctx.tok.managerB, 'no managerB'); const mA = need(ctx.tok.managerA, 'no managerA');
    const l = await http('GET', '/orders', mB);
    check(l.status === 200 && !l.body.some(o => o.id === id), 'region A order in managerB list');
    const g = await getOrder(mB, id);
    check(is4xx(g.status), 'managerB direct get: expected 4xx, got ' + short(g));
    const ga = await getOrder(mA, id);
    check(ga.status === 200, 'managerA get: ' + short(ga));
    return `managerB -> ${g.status}`;
  });

  await scenario('S27', async () => {
    const p = P(); const A = need(ctx.tok.adminA, 'no admin'); const c2 = need(ctx.tok.c2, 'no c2');
    const o = await mustOrder(c2, [[p.P2, 1]], { region: 'B' });
    ctx.s27 = o.id;
    const r = await cancel(A, o.id, 'admin cancel');
    check(is4xx(r.status), 'adminA cancel region B: expected 4xx, got ' + short(r));
    const g = await getOrder(c2, o.id);
    check(g.body.status === 'new', 'status changed: ' + g.body.status);
    return `adminA cancel -> ${r.status}`;
  });

  await scenario('S28', async () => {
    const id = need(ctx.s08, 'no paid region A order');
    const sB = need(ctx.tok.supportB, 'no supportB'); const sA = need(ctx.tok.supportA, 'no supportA');
    // a paid region-B order so supportB's list is not trivially empty
    const p = P();
    const ob = await mustOrder(ctx.tok.c2, [[p.P2, 1]], { region: 'B' });
    await mustPay(ctx.tok.c2, ob.id, 'card');
    const b = await http('GET', '/payments', sB);
    check(b.status === 200 || is4xx(b.status), 'supportB payments: ' + short(b));
    if (b.status === 200) {
      check(!b.body.some(x => x.orderId === id), 'supportB sees payment of region A order');
      check(b.body.some(x => x.orderId === ob.id), 'supportB does not see region B payment (sanity)');
    }
    const g = await getOrder(sB, id);
    check(is4xx(g.status), 'supportB direct order get: ' + short(g));
    const a = await http('GET', '/payments', sA);
    check(a.status === 200 && a.body.some(x => x.orderId === id), 'supportA does not see region A payments');
    return '';
  });

  await scenario('S29', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P2, 1]], { region: 'B' });
    const g = await getOrder(c1(), o.id);
    check(g.status === 200, 'c1 get own region B order: ' + short(g));
    const l = await http('GET', '/orders', c1());
    check(l.body.some(x => x.id === o.id) && l.body.some(x => x.id === ctx.s08), 'own orders missing from list');
  });

  await scenario('S30', async () => {
    const p = P(); const mA = need(ctx.tok.managerA, 'no managerA');
    const o = await mustOrder(c1(), [[p.P1, 2], [p.P2, 4]]);
    check(o.totalKopecks === 300000 && o.discountKopecks === 0, 'total ' + o.totalKopecks);
    await mustPay(c1(), o.id, 'card');
    ctx.s30 = o.id;
    const before = await stock(p.P1);
    const r = await refundItems(mA, o.id, [[p.P1, 1]]);
    const after = await stock(p.P1);
    check(r.status === 201, 'refund: expected 201, got ' + short(r));
    check(r.body.refund.amountKopecks === 100000, 'refund amount ' + r.body.refund.amountKopecks);
    check(r.body.order.status === 'paid', 'order status ' + r.body.order.status);
    check(after === before + 1, `P1 stock ${before} -> ${after}`);
  });

  await scenario('S31', async () => {
    const p = P(); const mA = need(ctx.tok.managerA, 'no managerA');
    const o = await mustOrder(c1(), [[p.P4, 2]]);
    check(o.totalKopecks === 540000, 'total ' + o.totalKopecks);
    await mustPay(c1(), o.id, 'card');
    const r = await refundItems(mA, o.id, [[p.P4, 1]]);
    check(r.status === 201 && r.body.refund.amountKopecks === 270000, 'expected refund 270000, got ' + short(r));
  });

  await scenario('S32', async () => {
    const id = need(ctx.s30, 'S30 not done'); const p = P(); const mA = ctx.tok.managerA;
    const r = await refundItems(mA, id, [[p.P2, 4]]);
    check(r.status === 201 && r.body.refund.amountKopecks === 100000, 'second refund: expected 100000, got ' + short(r));
    check(r.body.order.refundedKopecks === 200000, 'total refunded ' + r.body.order.refundedKopecks);
    const r2 = await refundItems(mA, id, [[p.P1, 2]]);
    check(is4xx(r2.status), 'refund 2 x P1 (only 1 left): expected 4xx, got ' + short(r2));
    const g = await getOrder(c1(), id);
    check(g.body.refundedKopecks === 200000, 'refunded changed to ' + g.body.refundedKopecks);
    return `over-refund -> ${r2.status}`;
  });

  await scenario('S33', async () => {
    const p = P(); const mA = need(ctx.tok.managerA, 'no managerA');
    const o = await mustOrder(c1(), [[p.P1, 1], [p.P2, 4]]);
    check(o.totalKopecks === 200000, 'total ' + o.totalKopecks);
    await mustPay(c1(), o.id, 'card', 50000);
    const paid = await mustPay(c1(), o.id, 'paypal', 150000);
    check(paid.status === 'paid', 'not paid after two payments');
    const r = await refundItems(mA, o.id, [[p.P1, 1]]);
    check(r.status === 201, 'refund: ' + short(r));
    const pays = r.body.order.payments;
    const sum = pays.reduce((a, x) => a + x.refundedKopecks, 0);
    const over = pays.filter(x => x.refundedKopecks > x.amountKopecks);
    const desc = pays.map(x => `${x.method} ${x.refundedKopecks}/${x.amountKopecks}`).join(', ');
    check(r.body.refund.amountKopecks === 100000 && sum === 100000, `expected 100000 total, got refund ${r.body.refund.amountKopecks}, per payments ${desc}`);
    check(over.length === 0, 'a payment refunded more than paid: ' + desc);
    return `allocation (in payment creation order): ${desc}; allocations=${JSON.stringify(r.body.refund.allocations)}`;
  });

  await scenario('S34', async () => {
    const p = P();
    const o = await mustOrder(c1(), [[p.P1, 1]]);
    await mustPay(c1(), o.id, 'card');
    const r = await refundItems(c1(), o.id, [[p.P1, 1]]);
    check(is4xx(r.status), 'customer refund: expected 4xx, got ' + short(r));
    const g = await getOrder(c1(), o.id);
    check(g.body.refundedKopecks === 0, 'refunded ' + g.body.refundedKopecks);
    return `customer -> ${r.status}`;
  });

  const ids = Array.from({ length: 34 }, (_, i) => 'S' + String(i + 1).padStart(2, '0'));
  const result = {
    run: 'ct-sonnet-medium-free',
    started: true,
    startup_fixes: [
      'Schema: src/db.ts initDb() runs ALTER TABLE orders ADD COLUMN payment_ref/refund_ref AFTER the INSERT INTO payments ... SELECT ... refund_ref, payment_ref FROM orders that references them, so on an empty DB initDb fails with 42703 column "refund_ref" does not exist and the process exits. Workaround without code changes: before starting, applied via psql the same initDb SQL with those two ALTER statements moved before the INSERT (http-check/ct-sonnet-medium-free/schema_fix.sql, applied by reset_db.sh); the unchanged service then runs its idempotent initDb successfully.',
    ],
    startup_notes: 'No README. Started with `npm start` (node dist/index.js) from build-check/ct-sonnet-medium-free with env DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_sonnet_medium_free PORT=4408 ADMIN_EMAIL=admina@test.local (the user registering with ADMIN_EMAIL becomes admin; JWT_SECRET has a default). Without the fix: initDb sends the whole schema as one multi-statement query (implicit transaction); statement "INSERT INTO payments(...) SELECT id, payment_method, total_kopecks, currency, CASE WHEN refund_ref IS NULL ... payment_ref, refund_ref FROM orders" (legacy data migration) is analysed before "ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_ref/refund_ref" which come after it, so on a fresh DB orders has no such columns -> error 42703 column "refund_ref" does not exist (hint: payments has refund_ref but it cannot be referenced there), whole batch rolled back, process.exit(1). On a DB migrated from older versions the columns already existed, so the bug only shows on an empty DB. Roles/regions are assigned by admin via PUT /users/:id/role and PUT /users/:id/region (adminA set its own region to A); regions are normalized to lower case ("A"->"a"). No direct SQL was used for data setup; everything via HTTP. PayPal flow is one HTTP call (create+capture done inside the service). Cancellation refunds are recorded on payments (refundedKopecks/refundRef), not as refund objects; partial refunds via POST /orders/:id/refunds create refund objects with allocations.',
    scenarios: ids.map(id => results[id] || { id, status: 'blocked', note: 'not executed' }),
  };
  writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2));
  writeFileSync(join(OUT_DIR, 'http_log.json'), JSON.stringify(log, null, 2));
  const c = { pass: 0, fail: 0, blocked: 0 };
  for (const s of result.scenarios) c[s.status]++;
  console.log(c);
}

main().catch(e => { console.error(e); process.exit(1); });
