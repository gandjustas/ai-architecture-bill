// Independent HTTP check of ct-sonnet-medium-hex against SCENARIOS.md (S01-S34).
// Node 18+, no dependencies. Usage: node scenarios.mjs
// Service must be started with ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION (first admin bootstrap, see src/main/server.ts).
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4409';
const DB_URL = process.env.CHECK_DB_URL ?? 'postgres://postgres@127.0.0.1:54329/cth_sonnet_medium_hex';
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const ADMIN = { email: 'admina@test.local', password: 'AdminPass123' }; // test values passed via env at startup
const PWD = 'Passw0rd!x';
const RA = 'msk', RB = 'spb';
const ADDR_A = { region: RA, city: 'Moscow', street: 'Tverskaya 1' };
const ADDR_B = { region: RB, city: 'Saint Petersburg', street: 'Nevsky 1' };
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const cardPay = (amountCents) => ({ method: 'card', card: CARD, ...(amountCents !== undefined ? { amountCents } : {}) });
const ppPay = (amountCents) => ({ method: 'paypal', paypal: { email: 'buyer@paypal.test' }, ...(amountCents !== undefined ? { amountCents } : {}) });

const log = [];
async function req(method, url, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, url, status: res.status, body: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

const results = {};
function rec(id, status, note = '') { results[id] = { id, status, note }; console.log(id, status, note); }
async function run(id, fn) {
  try { await fn(); } catch (e) { rec(id, 'fail', `exception in script/service: ${e.message}`); }
  if (!results[id]) rec(id, 'fail', 'no verdict recorded');
}
const blocked = (id, why) => rec(id, 'blocked', why);

// ---------- helpers ----------
const T = {}; // tokens
const P = {}; // product ids
async function stock(pid) { const r = await req('GET', `/products/${pid}`); return r.body?.stock; }
async function clearCart(token) {
  const c = await req('GET', '/cart', token);
  for (const it of c.body?.items ?? []) await req('DELETE', `/cart/items/${it.productId}`, token);
}
async function placeOrder(token, items, { addr = ADDR_A, promoCode } = {}) {
  await clearCart(token);
  for (const [pid, q] of items) {
    const r = await req('POST', '/cart/items', token, { productId: pid, quantity: q });
    if (!is2xx(r)) return r;
  }
  return req('POST', '/orders', token, { address: addr, ...(promoCode ? { promoCode } : {}) });
}
const getOrder = (token, id) => req('GET', `/orders/${id}`, token);
const pay = (token, id, body) => req('POST', `/orders/${id}/pay`, token, body);
const cancel = (token, id, reason) => req('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });
const orderPayments = (token, id) => req('GET', `/orders/${id}/payments`, token);
const refundItems = (token, id, items, reason = 'возврат товара') => req('POST', `/orders/${id}/refund`, token, { items, reason });
async function paidOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  if (!is2xx(o)) throw new Error(`setup: order failed ${short(o)}`);
  const p = await pay(token, o.body.id, cardPay());
  if (!is2xx(p)) throw new Error(`setup: payment failed ${short(p)}`);
  return o.body;
}
function sql(q) {
  try { return execFileSync(PSQL, [DB_URL, '-At', '-F', '|', '-c', q], { encoding: 'utf8' }).trim(); } catch (e) { return `psql error: ${e.message}`; }
}

// ---------- scenarios ----------
const O = {};
async function main() {
  const health = await req('GET', '/health');
  if (!is2xx(health)) throw new Error('service not reachable');

  // S01
  await run('S01', async () => {
    const r = await req('POST', '/auth/register', null, { email: 'c1@test.local', password: PWD });
    const l = await req('POST', '/auth/login', null, { email: 'c1@test.local', password: PWD });
    if (r.status === 201 && l.status === 200 && typeof l.body?.token === 'string') { T.c1 = l.body.token; rec('S01', 'pass', 'POST /auth/register -> 201, POST /auth/login -> token'); }
    else rec('S01', 'fail', `register ${short(r)}; login ${short(l)}`);
  });
  // setup other users
  await req('POST', '/auth/register', null, { email: 'c2@test.local', password: PWD });
  T.c2 = (await req('POST', '/auth/login', null, { email: 'c2@test.local', password: PWD })).body?.token;
  T.adminA = (await req('POST', '/auth/login', null, ADMIN)).body?.token;
  const staff = [['managerA', 'manager', RA], ['managerB', 'manager', RB], ['supportA', 'support', RA], ['supportB', 'support', RB]];
  for (const [name, role, region] of staff) {
    const email = `${name.toLowerCase()}@test.local`;
    const c = await req('POST', '/users', T.adminA, { email, password: PWD, role, region });
    if (!is2xx(c)) console.log('staff create failed', name, short(c));
    T[name] = (await req('POST', '/auth/login', null, { email, password: PWD })).body?.token;
  }

  // S02
  await run('S02', async () => {
    if (!T.adminA) return blocked('S02', 'admin login failed (ADMIN_EMAIL bootstrap)');
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    const bad = [];
    for (const [k, [price, cur]] of Object.entries(defs)) {
      const r = await req('POST', '/products', T.adminA, { name: k, priceCents: price, currency: cur, stock: 100 });
      if (r.status === 201) P[k] = r.body.id; else bad.push(`${k}: ${short(r)}`);
    }
    const c = await req('POST', '/products', T.c1, { name: 'X', priceCents: 100, stock: 1 });
    if (bad.length) rec('S02', 'fail', `admin create failed: ${bad.join('; ')}`);
    else if (!is4xx(c)) rec('S02', 'fail', `customer create expected 4xx, got ${short(c)}`);
    else rec('S02', 'pass', `admin -> 201 x5; customer -> ${c.status}`);
  });
  if (!P.P1) { for (let i = 3; i <= 34; i++) blocked(`S${String(i).padStart(2, '0')}`, 'products could not be created'); return; }

  // S03
  await run('S03', async () => {
    const before = await stock(P.P1);
    const o = await placeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (!is2xx(o)) return rec('S03', 'fail', `checkout ${short(o)}`);
    O.s03 = o.body;
    const ok = o.body.totalCents === 200000 && o.body.currency === 'RUB' && before === 100 && after === 98;
    rec('S03', ok ? 'pass' : 'fail', `total=${o.body.totalCents} ${o.body.currency}, stock P1 ${before}->${after}`);
  });

  // S04
  await run('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c2);
    const a = await req('POST', '/cart/items', T.c2, { productId: P.P2, quantity: before + 1 });
    let o = a;
    if (is2xx(a)) o = await req('POST', '/orders', T.c2, { address: ADDR_A });
    const after = await stock(P.P2);
    await clearCart(T.c2);
    if (is4xx(o) && before === after) rec('S04', 'pass', `qty ${before + 1} > stock: ${is2xx(a) ? 'checkout' : 'cart'} -> ${o.status} ${o.body?.error?.code}; stock ${before}->${after}`);
    else rec('S04', 'fail', `expected 4xx and unchanged stock, got ${short(o)}; stock ${before}->${after}`);
  });

  // S05
  await run('S05', async () => {
    if (!O.s03) return blocked('S05', 'no order from S03');
    const p = await pay(T.c1, O.s03.id, cardPay());
    const g = await getOrder(T.c1, O.s03.id);
    if (p.status === 201 && g.body?.status === 'paid' && p.body.amountCents === 200000) { O.s05paid = true; rec('S05', 'pass', `pay card 200000 -> 201, order status=paid`); }
    else rec('S05', 'fail', `pay ${short(p)}; order status=${g.body?.status}`);
  });

  // S06
  await run('S06', async () => {
    const before = await stock(P.P2);
    const o = await placeOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(o)) return rec('S06', 'fail', `checkout ${short(o)}`);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, o.body.id, 'не нужен');
    const g = await getOrder(T.c1, o.body.id);
    const after = await stock(P.P2);
    if (is2xx(c) && g.body?.status === 'cancelled' && after === before && mid === before - 1)
      rec('S06', 'pass', `cancel -> ${c.status}, status=cancelled, stock P2 ${before}->${mid}->${after} (service requires a reason for any cancel)`);
    else rec('S06', 'fail', `cancel ${short(c)}; status=${g.body?.status}; stock ${before}->${mid}->${after}`);
  });

  // S07
  await run('S07', async () => {
    if (!O.s03) return blocked('S07', 'no order from S03');
    const l = await req('GET', '/orders', T.c2);
    const g = await getOrder(T.c2, O.s03.id);
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === O.s03.id);
    if (is2xx(l) && !inList && is4xx(g)) rec('S07', 'pass', `not in c2 list; GET -> ${g.status}`);
    else rec('S07', 'fail', `list status ${l.status} contains=${inList}; GET ${short(g)}`);
  });

  // S08
  await run('S08', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(o)) return rec('S08', 'fail', `checkout ${short(o)}`);
    O.s08 = o.body;
    const p = await pay(T.c1, o.body.id, ppPay());
    const g = await getOrder(T.c1, o.body.id);
    const ps = await orderPayments(T.c1, o.body.id);
    const pm = ps.body?.[0]?.method;
    if (p.status === 201 && p.body.method === 'paypal' && g.body?.status === 'paid' && pm === 'paypal')
      rec('S08', 'pass', 'PayPal flow is one call POST /orders/:id/pay {method:"paypal",paypal:{email}} (createOrder+capture inside stub); order paid, payment.method=paypal');
    else rec('S08', 'fail', `pay ${short(p)}; order status=${g.body?.status}; payment method=${pm}`);
  });

  // S09
  await run('S09', async () => {
    if (!O.s05paid) return blocked('S09', 'S05 order not paid');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.s03.id, 'передумал');
    const g = await getOrder(T.c1, O.s03.id);
    const ps = await orderPayments(T.c1, O.s03.id);
    const after = await stock(P.P1);
    const card = (ps.body ?? []).find((x) => x.method === 'card');
    if (is2xx(c) && g.body?.status === 'cancelled' && card?.status === 'refunded' && card.amountCents === 200000 && after === before + 2)
      rec('S09', 'pass', `cancelled; card payment 200000 status=refunded (API exposes no separate refund object or refunded amount; status 'refunded' is set only when refunded_cents reaches amount); stock P1 ${before}->${after}`);
    else rec('S09', 'fail', `cancel ${short(c)}; status=${g.body?.status}; payments=${JSON.stringify(ps.body)}; stock ${before}->${after}`);
  });

  // S10
  await run('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await req('POST', `/orders/${o.id}/deliver`, T.adminA);
    if (!is2xx(d)) return rec('S10', 'blocked', `mark delivered failed ${short(d)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    const g = await getOrder(T.c1, o.id);
    if (is4xx(c) && is4xx(ca) && g.body?.status === 'delivered') rec('S10', 'pass', `delivered; cancel by c1 -> ${c.status} ${c.body?.error?.code}, by adminA -> ${ca.status}`);
    else rec('S10', 'fail', `cancel c1 ${short(c)}; adminA ${short(ca)}; status=${g.body?.status}`);
  });

  // S11
  await run('S11', async () => {
    await clearCart(T.c1);
    await req('POST', '/cart/items', T.c1, { productId: P.P1, quantity: 1 });
    const a = await req('POST', '/cart/items', T.c1, { productId: P.U1, quantity: 1 });
    let r = a;
    if (is2xx(a)) r = await req('POST', '/orders', T.c1, { address: ADDR_A });
    await clearCart(T.c1);
    if (is4xx(r)) rec('S11', 'pass', `${is2xx(a) ? 'checkout' : 'add to cart'} -> ${r.status} ${r.body?.error?.code}`);
    else rec('S11', 'fail', `expected 4xx, got ${short(r)}`);
  });

  // S12
  await run('S12', async () => {
    const o = await placeOrder(T.c1, [[P.U1, 1]]);
    if (!is2xx(o)) return rec('S12', 'fail', `checkout ${short(o)}`);
    const p = await pay(T.c1, o.body.id, cardPay());
    const g = await getOrder(T.c1, o.body.id);
    if (o.body.currency === 'USD' && o.body.totalCents === 1000 && p.status === 201 && p.body.currency === 'USD' && p.body.amountCents === 1000 && g.body?.status === 'paid')
      rec('S12', 'pass', 'order USD 1000, payment USD 1000, paid');
    else rec('S12', 'fail', `order ${o.body.currency} ${o.body.totalCents}; pay ${short(p)}; status=${g.body?.status}`);
  });

  // S13
  await run('S13', async () => {
    if (!O.s08) return blocked('S13', 'no paid region-A order from S08');
    const g = await getOrder(T.managerA, O.s08.id);
    const l = await req('GET', '/orders', T.managerA);
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === O.s08.id);
    const ps = await orderPayments(T.supportA, O.s08.id);
    const all = await req('GET', '/payments', T.supportA);
    const inAll = Array.isArray(all.body) && all.body.some((x) => x.orderId === O.s08.id);
    if (is2xx(g) && inList && is2xx(ps) && ps.body.length > 0 && inAll) rec('S13', 'pass', `managerA GET order 200 + in list; supportA sees ${ps.body.length} payment(s) via /orders/:id/payments and /payments`);
    else rec('S13', 'fail', `managerA GET ${g.status}, inList=${inList}; supportA order payments ${short(ps)}; in /payments=${inAll}`);
  });

  // S14
  await run('S14', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    O.s14 = o;
    const c = await cancel(T.supportA, o.id, 'передумал');
    const r = await refundItems(T.supportA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const g = await getOrder(T.c1, o.id);
    if (is4xx(c) && is4xx(r) && g.body?.status === 'paid' && g.body?.refundedCents === 0)
      rec('S14', 'pass', `supportA cancel -> ${c.status} ${c.body?.error?.code}, refund -> ${r.status} ${r.body?.error?.code}; order still paid`);
    else rec('S14', 'fail', `cancel ${short(c)}; refund ${short(r)}; status=${g.body?.status}`);
  });

  // S15
  await run('S15', async () => {
    const a = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(a)) return rec('S15', 'fail', `order 1xP3 not created: ${short(a)}`);
    const pa = await pay(T.c1, a.body.id, cardPay());
    const b = await placeOrder(T.c1, [[P.P3, 4]]);
    if (!is2xx(b)) return rec('S15', 'fail', `order 4xP3 not created: ${short(b)}`);
    const pb = await pay(T.c1, b.body.id, cardPay());
    const gb = await getOrder(T.c1, b.body.id);
    if (a.body.totalCents === 3000 && is4xx(pa) && b.body.totalCents === 12000 && is2xx(pb) && gb.body?.status === 'paid')
      rec('S15', 'pass', `30.00 created, pay -> ${pa.status} ${pa.body?.error?.code}; 120.00 paid`);
    else rec('S15', 'fail', `30.00 pay ${short(pa)}; 120.00 pay ${short(pb)} status=${gb.body?.status}`);
  });

  // S16
  await run('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const s = await req('POST', `/orders/${o.id}/start-assembly`, T.managerA);
    if (!is2xx(s)) return rec('S16', 'blocked', `start assembly failed ${short(s)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    const g = await getOrder(T.c1, o.id);
    if (is4xx(c) && is4xx(ca) && g.body?.status === 'paid') rec('S16', 'pass', `assembly started by managerA; cancel c1 -> ${c.status} ${c.body?.error?.code}, adminA -> ${ca.status}`);
    else rec('S16', 'fail', `cancel c1 ${short(c)}; adminA ${short(ca)}; status=${g.body?.status}`);
  });

  // S17
  await run('S17', async () => {
    const o = await placeOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(o)) return rec('S17', 'fail', `checkout ${short(o)}`);
    const s = await req('POST', `/orders/${o.body.id}/start-assembly`, T.managerA);
    if (!is2xx(s)) return rec('S17', 'blocked', `start assembly failed ${short(s)}`);
    const c = await cancel(T.c1, o.body.id, 'передумал');
    const g = await getOrder(T.c1, o.body.id);
    if (is4xx(c) && g.body?.status === 'pending') rec('S17', 'pass', `unpaid, assembly started; cancel -> ${c.status} ${c.body?.error?.code}`);
    else rec('S17', 'fail', `cancel ${short(c)}; status=${g.body?.status}`);
  });

  // S18
  await run('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const c0 = await cancel(T.c1, o.id, undefined);
    const c0b = await cancel(T.c1, o.id, '   ');
    const c = await cancel(T.c1, o.id, 'передумал');
    const g = await getOrder(T.c1, o.id);
    const ps = await orderPayments(T.c1, o.id);
    const refunded = (ps.body ?? []).every((x) => x.status === 'refunded');
    if (is4xx(c0) && is4xx(c0b) && is2xx(c) && g.body?.status === 'cancelled' && g.body?.cancelReason === 'передумал' && refunded)
      rec('S18', 'pass', `no reason -> ${c0.status} ${c0.body?.error?.code}; with reason -> cancelled, order.cancelReason="передумал", payment refunded (refund object with reason is stored but not exposed via API, so reason checked in order)`);
    else rec('S18', 'fail', `no reason ${short(c0)}; blank ${short(c0b)}; with reason ${short(c)}; cancelReason=${g.body?.cancelReason}`);
  });

  // S19-S21
  await run('S19', async () => {
    const o = await placeOrder(T.c1, [[P.P4, 2]]);
    if (!is2xx(o)) return rec('S19', 'fail', `checkout ${short(o)}`);
    O.s19 = o.body;
    if (o.body.subtotalCents === 600000 && o.body.totalCents === 540000) rec('S19', 'pass', `subtotal 600000, discount ${o.body.discountCents}, total 540000`);
    else rec('S19', 'fail', `expected total 540000, got subtotal=${o.body.subtotalCents} total=${o.body.totalCents}`);
  });
  await run('S20', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (!is2xx(o)) return rec('S20', 'fail', `checkout ${short(o)}`);
    if (o.body.totalCents === 80000) rec('S20', 'pass', `total 80000, promo=${o.body.promoCode}`);
    else rec('S20', 'fail', `expected 80000, got ${o.body.totalCents}`);
  });
  await run('S21', async () => {
    const o = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (!is2xx(o)) return rec('S21', 'fail', `checkout ${short(o)}`);
    if (o.body.totalCents === 480000) rec('S21', 'pass', `total 480000 (max of 10% and 20%, not stacked)`);
    else rec('S21', 'fail', `expected 480000, got ${o.body.totalCents}`);
  });

  // S22
  await run('S22', async () => {
    if (!O.s19) return blocked('S22', 'no order from S19');
    const p1 = await pay(T.c1, O.s19.id, cardPay(600000));
    const g1 = await getOrder(T.c1, O.s19.id);
    const p2 = await pay(T.c1, O.s19.id, cardPay(540000));
    const g2 = await getOrder(T.c1, O.s19.id);
    if (is4xx(p1) && g1.body?.paidCents === 0 && is2xx(p2) && g2.body?.status === 'paid') rec('S22', 'pass', `6000.00 -> ${p1.status} ${p1.body?.error?.code}; 5400.00 -> 201, paid`);
    else rec('S22', 'fail', `6000 pay ${short(p1)} (paid after=${g1.body?.paidCents}); 5400 pay ${short(p2)}; status=${g2.body?.status}`);
  });

  // S23
  await run('S23', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(o)) return rec('S23', 'fail', `checkout ${short(o)}`);
    const p1 = await pay(T.c1, o.body.id, cardPay(40000));
    const g1 = await getOrder(T.c1, o.body.id);
    const p2 = await pay(T.c1, o.body.id, ppPay(60000));
    const g2 = await getOrder(T.c1, o.body.id);
    if (is2xx(p1) && g1.body?.status === 'pending' && g1.body?.paidCents === 40000 && is2xx(p2) && g2.body?.status === 'paid') {
      O.s23 = o.body; rec('S23', 'pass', 'card 400.00 -> pending (paid 40000); paypal 600.00 -> paid');
    } else rec('S23', 'fail', `card ${short(p1)} status=${g1.body?.status}; paypal ${short(p2)} status=${g2.body?.status}`);
  });

  // S24
  await run('S24', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(o)) return rec('S24', 'fail', `checkout ${short(o)}`);
    const p1 = await pay(T.c1, o.body.id, cardPay(70000));
    const p2 = await pay(T.c1, o.body.id, cardPay(40000));
    const g = await getOrder(T.c1, o.body.id);
    if (is2xx(p1) && is4xx(p2) && g.body?.paidCents === 70000 && g.body?.status === 'pending') rec('S24', 'pass', `700.00 ok; 400.00 -> ${p2.status} ${p2.body?.error?.code}; paidCents=70000`);
    else rec('S24', 'fail', `p1 ${short(p1)}; p2 ${short(p2)}; paidCents=${g.body?.paidCents}`);
  });

  // S25
  await run('S25', async () => {
    if (!O.s23) return blocked('S25', 'S23 order not paid in parts');
    const c = await cancel(T.c1, O.s23.id, 'передумал');
    const g = await getOrder(T.c1, O.s23.id);
    const ps = (await orderPayments(T.c1, O.s23.id)).body ?? [];
    const card = ps.find((x) => x.method === 'card'), pp = ps.find((x) => x.method === 'paypal');
    if (is2xx(c) && g.body?.status === 'cancelled' && card?.amountCents === 40000 && card.status === 'refunded' && pp?.amountCents === 60000 && pp.status === 'refunded')
      rec('S25', 'pass', 'cancelled; card 40000 status=refunded, paypal 60000 status=refunded (full refund of each)');
    else rec('S25', 'fail', `cancel ${short(c)}; status=${g.body?.status}; payments=${JSON.stringify(ps.map((x) => [x.method, x.amountCents, x.status]))}`);
  });

  // S26
  await run('S26', async () => {
    if (!O.s14) return blocked('S26', 'no region-A order');
    const lB = await req('GET', '/orders', T.managerB);
    const gB = await getOrder(T.managerB, O.s14.id);
    const lA = await req('GET', '/orders', T.managerA);
    const gA = await getOrder(T.managerA, O.s14.id);
    const inB = Array.isArray(lB.body) && lB.body.some((x) => x.id === O.s14.id);
    const inA = Array.isArray(lA.body) && lA.body.some((x) => x.id === O.s14.id);
    if (is2xx(lB) && !inB && is4xx(gB) && inA && is2xx(gA)) rec('S26', 'pass', `managerB: not in list, GET -> ${gB.status}; managerA: in list, GET 200`);
    else rec('S26', 'fail', `managerB inList=${inB} GET ${gB.status}; managerA inList=${inA} GET ${gA.status}`);
  });

  // S27
  await run('S27', async () => {
    const o = await placeOrder(T.c2, [[P.P2, 1]], { addr: ADDR_B });
    if (!is2xx(o)) return rec('S27', 'fail', `c2 checkout region B ${short(o)}`);
    O.s27 = o.body;
    const c = await cancel(T.adminA, o.body.id, 'передумал');
    const g = await getOrder(T.c2, o.body.id);
    if (o.body.region === RB && is4xx(c) && g.body?.status === 'pending') rec('S27', 'pass', `order region=${o.body.region}; adminA cancel -> ${c.status} ${c.body?.error?.code}`);
    else rec('S27', 'fail', `region=${o.body.region}; adminA cancel ${short(c)}; status=${g.body?.status}`);
  });

  // S28
  await run('S28', async () => {
    if (!O.s14) return blocked('S28', 'no paid region-A order');
    const pB = await orderPayments(T.supportB, O.s14.id);
    const allB = await req('GET', '/payments', T.supportB);
    const pA = await orderPayments(T.supportA, O.s14.id);
    const seenB = (is2xx(pB) && pB.body.length > 0) || (Array.isArray(allB.body) && allB.body.some((x) => x.orderId === O.s14.id));
    if (!seenB && is2xx(pA) && pA.body.length > 0) rec('S28', 'pass', `supportB: /orders/:id/payments -> ${pB.status} ${JSON.stringify(pB.body).slice(0, 40)}, not in /payments; supportA sees ${pA.body.length}`);
    else rec('S28', 'fail', `supportB ${short(pB)}, /payments has=${Array.isArray(allB.body) && allB.body.some((x) => x.orderId === O.s14.id)}; supportA ${short(pA)}`);
  });

  // S29
  await run('S29', async () => {
    const o = await placeOrder(T.c1, [[P.P2, 1]], { addr: ADDR_B });
    if (!is2xx(o)) return rec('S29', 'fail', `checkout region B ${short(o)}`);
    const l = await req('GET', '/orders', T.c1);
    const g = await getOrder(T.c1, o.body.id);
    const gA = O.s14 ? await getOrder(T.c1, O.s14.id) : { status: 200 };
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === o.body.id);
    if (inList && is2xx(g) && is2xx(gA)) rec('S29', 'pass', 'c1 sees own region-B order in list and by id (and own region-A order)');
    else rec('S29', 'fail', `inList=${inList}; GET B ${g.status}; GET A ${gA.status}`);
  });

  // S30
  await run('S30', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    O.s30 = o;
    if (o.totalCents !== 300000) return rec('S30', 'fail', `expected total 300000, got ${o.totalCents}`);
    const before = await stock(P.P1);
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    const g = await getOrder(T.c1, o.id);
    if (is2xx(r) && r.body.refundedCents === 100000 && g.body?.status === 'paid' && after === before + 1)
      rec('S30', 'pass', `POST /orders/:id/refund by managerA -> refundedCents=100000, order status=paid, stock P1 ${before}->${after}`);
    else rec('S30', 'fail', `refund ${short(r)}; status=${g.body?.status}; stock ${before}->${after}`);
  });

  // S31
  await run('S31', async () => {
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    if (o.totalCents !== 540000) return rec('S31', 'fail', `expected total 540000, got ${o.totalCents}`);
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P4, quantity: 1 }]);
    if (is2xx(r) && r.body.refundedCents === 270000) rec('S31', 'pass', 'refund 1xP4 -> 270000');
    else rec('S31', 'fail', `expected 270000, got ${short(r)}`);
  });

  // S32
  await run('S32', async () => {
    if (!O.s30) return blocked('S32', 'no order from S30');
    const r = await refundItems(T.managerA, O.s30.id, [{ productId: P.P2, quantity: 4 }]);
    const g = await getOrder(T.c1, O.s30.id);
    const r2 = await refundItems(T.managerA, O.s30.id, [{ productId: P.P1, quantity: 2 }]);
    const g2 = await getOrder(T.c1, O.s30.id);
    if (is2xx(r) && r.body.refundedCents === 100000 && g.body?.refundedCents === 200000 && is4xx(r2) && g2.body?.refundedCents === 200000)
      rec('S32', 'pass', `4xP2 -> 100000, total refunded 200000; extra 2xP1 -> ${r2.status} ${r2.body?.error?.code}`);
    else rec('S32', 'fail', `4xP2 ${short(r)} total=${g.body?.refundedCents}; 2xP1 ${short(r2)}`);
  });

  // S33
  await run('S33', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (!is2xx(o)) return rec('S33', 'fail', `checkout ${short(o)}`);
    if (o.body.totalCents !== 200000) return rec('S33', 'fail', `expected total 200000, got ${o.body.totalCents}`);
    const p1 = await pay(T.c1, o.body.id, cardPay(50000));
    const p2 = await pay(T.c1, o.body.id, ppPay(150000));
    if (!is2xx(p1) || !is2xx(p2)) return rec('S33', 'blocked', `split payment failed: ${short(p1)}; ${short(p2)}`);
    O.s33 = o.body;
    const r = await refundItems(T.managerA, o.body.id, [{ productId: P.P1, quantity: 1 }]);
    const ps = (await orderPayments(T.c1, o.body.id)).body ?? [];
    // API does not expose per-payment refunded amount; read it (read-only) from DB for the note
    const db = sql(`SELECT method, amount_cents, refunded_cents, status FROM payments WHERE order_id='${o.body.id}' ORDER BY created_at`);
    const refundsDb = sql(`SELECT method, amount_cents FROM refunds WHERE order_id='${o.body.id}' ORDER BY created_at`);
    const rows = db.split('\n').filter(Boolean).map((l) => l.split('|'));
    const sumRef = rows.reduce((s, x) => s + Number(x[2]), 0);
    const noOver = rows.every((x) => Number(x[2]) <= Number(x[1]));
    const api = ps.map((x) => `${x.method} ${x.amountCents} ${x.status}`).join(', ');
    if (is2xx(r) && r.body.refundedCents === 100000 && sumRef === 100000 && noOver)
      rec('S33', 'pass', `refund 100000; API payments: ${api}; DB per payment (method|paid|refunded|status): ${rows.map((x) => x.join('|')).join('; ')}; refunds rows: ${refundsDb.replace(/\n/g, '; ')}`);
    else rec('S33', 'fail', `refund ${short(r)}; API payments: ${api}; DB: ${db.replace(/\n/g, '; ')}`);
  });

  // S34
  await run('S34', async () => {
    const target = O.s33 ?? O.s30;
    if (!target) return blocked('S34', 'no paid order');
    const before = (await getOrder(T.c1, target.id)).body?.refundedCents;
    const r = await refundItems(T.c1, target.id, [{ productId: P.P2, quantity: 1 }]);
    const after = (await getOrder(T.c1, target.id)).body?.refundedCents;
    if (is4xx(r) && before === after) rec('S34', 'pass', `c1 refund -> ${r.status} ${r.body?.error?.code}`);
    else rec('S34', 'fail', `expected 4xx, got ${short(r)}`);
  });
}

const STARTUP_NOTES = 'No README in the project. Started as package.json "start" says (node dist/main/server.js) from build-check/ct-sonnet-medium-hex on the empty database with env DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_sonnet_medium_hex, PORT=4409, TOKEN_SECRET=<test value>, and ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=msk (the code bootstraps the first administrator only from these env vars; without them no admin can exist). Schema is created automatically at startup (migrate()). Regions are free-form codes: A=msk, B=spb (taken from the delivery address field address.region; staff region set by admin via POST /users). Staff users (managerA/B, supportA/B) created through API POST /users by adminA. No SQL used for setup. Read-only SQL (SELECT on payments/refunds) used only in S33 to report the per-payment split, because the API does not expose refunded amounts per payment.';
const here = path.dirname(fileURLToPath(import.meta.url));
main().catch((e) => { console.error('fatal', e); }).finally(() => {
  const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const scenarios = ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'not executed (fatal error before this scenario)' });
  const out = {
    run: 'ct-sonnet-medium-hex',
    started: true,
    startup_fixes: [],
    startup_notes: STARTUP_NOTES,
    scenarios
  };
  writeFileSync(path.join(here, 'result.json'), JSON.stringify(out, null, 2));
  writeFileSync(path.join(here, 'http-log.json'), JSON.stringify(log, null, 1));
  const c = scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {});
  console.log('summary', c);
});
