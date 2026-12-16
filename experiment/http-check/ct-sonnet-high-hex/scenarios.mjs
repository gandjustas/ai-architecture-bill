// Independent HTTP behaviour check for run ct-sonnet-high-hex.
// Usage: start the service on an EMPTY database with
//   DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_sonnet_high_hex PORT=4412
//   ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=region-a
// then: node scenarios.mjs   (writes result.json next to this file)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4412';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const RUN = 'ct-sonnet-high-hex';

const REGION_A = 'region-a';
const REGION_B = 'region-b';
const ADDR_A = { region: REGION_A, city: 'Moscow', street: 'Tverskaya 1' };
const ADDR_B = { region: REGION_B, city: 'Kazan', street: 'Baumana 2' };
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const PAYPAL_EMAIL = 'buyer@example.com';
const PWD = 'Passw0rd!23';

const results = new Map();
const log = [];
function record(id, status, note = '') {
  if (!results.has(id)) results.set(id, { id, status, note });
}

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const ok = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 300)}`;

class Blocked extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

async function scenario(id, fn) {
  try {
    const r = await fn();
    if (r) record(id, r[0], r[1] ?? '');
  } catch (e) {
    if (e instanceof Blocked) record(id, 'blocked', e.message);
    else record(id, 'fail', `exception in scenario: ${e.message}`);
  }
}

// ---------- helpers ----------
const tok = {};
const P = {};

async function login(email, password) {
  const r = await api('POST', '/auth/login', null, { email, password });
  return ok(r) ? r.body.token : null;
}
async function stockOf(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.stock;
}
async function placeOrder(token, lines, { address = ADDR_A, promoCode } = {}) {
  await api('DELETE', '/cart', token);
  for (const [pid, qty] of lines) {
    const r = await api('POST', '/cart/items', token, { productId: pid, quantity: qty });
    if (!ok(r)) return r;
  }
  const body = { deliveryAddress: address };
  if (promoCode !== undefined) body.promoCode = promoCode;
  return api('POST', '/orders', token, body);
}
async function pay(token, orderId, { method = 'card', amount } = {}) {
  const body = method === 'card' ? { method: 'card', card: CARD } : { method: 'paypal', paypal: { email: PAYPAL_EMAIL } };
  if (amount !== undefined) body.amountKopecks = amount;
  return api('POST', `/orders/${orderId}/pay`, token, body);
}
async function getOrder(token, id) { return api('GET', `/orders/${id}`, token); }
async function paymentsOf(token, orderId) { return api('GET', `/payments?orderId=${orderId}`, token); }
async function paidOrder(token, lines, opts) {
  const o = await placeOrder(token, lines, opts);
  need(o.status === 201, `order placement failed: ${short(o)}`);
  const p = await pay(token, o.body.id);
  need(ok(p) && p.body.status === 'paid', `payment failed: ${short(p)}`);
  return o.body;
}

// ---------- run ----------
const ctx = {};

async function main() {
  // staff setup: first admin comes from ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION env at startup
  tok.adminA = await login('admina@test.local', 'AdminPass123');
  const staff = [
    ['managerA', 'manager', REGION_A],
    ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A],
    ['supportB', 'support', REGION_B],
  ];
  if (tok.adminA) {
    for (const [name, role, region] of staff) {
      const email = `${name.toLowerCase()}@test.local`;
      await api('POST', '/users', tok.adminA, { email, password: PWD, role, region });
      tok[name] = await login(email, PWD);
    }
  }

  await scenario('S01', async () => {
    const r1 = await api('POST', '/auth/register', null, { email: 'c1@test.local', password: PWD, region: REGION_A });
    const r2 = await api('POST', '/auth/register', null, { email: 'c2@test.local', password: PWD, region: REGION_B });
    tok.c1 = await login('c1@test.local', PWD);
    tok.c2 = await login('c2@test.local', PWD);
    if (r1.status === 201 && r1.body.role === 'customer' && tok.c1 && tok.c2) return ['pass', 'register 201 role=customer, login returns bearer token'];
    return ['fail', `expected register 201 + login token; got register ${short(r1)}, c2 ${r2.status}, token c1=${!!tok.c1}`];
  });

  await scenario('S02', async () => {
    need(tok.adminA, 'admin login (ADMIN_EMAIL) failed');
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    const bad = [];
    for (const [name, price, currency] of defs) {
      const r = await api('POST', '/products', tok.adminA, { name, priceKopecks: price, currency, stock: 100 });
      if (r.status === 201) P[name] = r.body.id; else bad.push(`${name}: ${short(r)}`);
    }
    need(tok.c1, 'no customer token');
    const c = await api('POST', '/products', tok.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    if (bad.length) return ['fail', `admin product creation failed: ${bad.join('; ')}`];
    if (!is4xx(c)) return ['fail', `customer product creation expected 4xx, got ${short(c)}`];
    return ['pass', `admin creates 201; customer gets ${c.status}`];
  });
  need(P.P1 && P.P2 && P.P3 && P.P4 && P.U1, 'products missing');

  await scenario('S03', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 2]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    ctx.s03 = o.body;
    const st = await stockOf(P.P1);
    if (o.body.totalKopecks === 200000 && o.body.currency === 'RUB' && st === 98) return ['pass', 'totalKopecks=200000 RUB, P1 stock 98'];
    return ['fail', `expected total 200000 RUB and stock 98; got total ${o.body.totalKopecks} ${o.body.currency}, stock ${st}`];
  });

  await scenario('S04', async () => {
    const before = await stockOf(P.P2);
    const o = await placeOrder(tok.c1, [[P.P2, 101]]);
    const after = await stockOf(P.P2);
    await api('DELETE', '/cart', tok.c1);
    if (is4xx(o) && before === after) return ['pass', `checkout of 101 x P2 (stock 100) refused with ${o.status} ${o.body?.error?.code}; stock unchanged ${after}`];
    return ['fail', `expected 4xx and unchanged stock; got ${short(o)}, stock ${before} -> ${after}`];
  });

  await scenario('S05', async () => {
    need(ctx.s03, 'S03 order missing');
    const p = await pay(tok.c1, ctx.s03.id);
    if (ok(p) && p.body.status === 'paid' && p.body.paidKopecks === 200000) { ctx.s05paid = true; return ['pass', 'card payment 200000 -> status paid']; }
    return ['fail', `expected paid; got ${short(p)}`];
  });

  await scenario('S06', async () => {
    const before = await stockOf(P.P2);
    const o = await placeOrder(tok.c1, [[P.P2, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const mid = await stockOf(P.P2);
    const c = await api('POST', `/orders/${o.body.id}/cancel`, tok.c1, { reason: 'changed my mind' });
    const after = await stockOf(P.P2);
    if (ok(c) && c.body.status === 'cancelled' && after === before && mid === before - 1) return ['pass', `cancelled, P2 stock ${before} -> ${mid} -> ${after}`];
    return ['fail', `expected cancelled and stock back to ${before}; got ${short(c)}, stock ${mid} -> ${after}`];
  });

  await scenario('S07', async () => {
    need(ctx.s03 && tok.c2, 'prerequisites missing');
    const list = await api('GET', '/orders', tok.c2);
    const direct = await getOrder(tok.c2, ctx.s03.id);
    const inList = Array.isArray(list.body) && list.body.some((x) => x.id === ctx.s03.id);
    if (ok(list) && !inList && is4xx(direct)) return ['pass', `not in c2 list; direct GET -> ${direct.status}`];
    return ['fail', `expected absent from list and 4xx; got list ${list.status} inList=${inList}, direct ${short(direct)}`];
  });

  await scenario('S08', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const p = await pay(tok.c1, o.body.id, { method: 'paypal' });
    const pays = await paymentsOf(tok.adminA, o.body.id);
    const pm = Array.isArray(pays.body) ? pays.body.find((x) => x.status === 'approved') : null;
    if (ok(p) && p.body.status === 'paid' && p.body.paymentMethod === 'paypal' && pm?.method === 'paypal')
      return ['pass', 'single POST /orders/:id/pay {method:paypal} (service does create order + capture internally); order paid, payment.method=paypal'];
    return ['fail', `expected paid via paypal; got ${short(p)}; payments ${short(pays)}`];
  });

  await scenario('S09', async () => {
    need(ctx.s05paid, 'S05 did not produce a paid order');
    const before = await stockOf(P.P1);
    const c = await api('POST', `/orders/${ctx.s03.id}/cancel`, tok.c1, { reason: 'no longer needed' });
    const after = await stockOf(P.P1);
    const pays = await paymentsOf(tok.adminA, ctx.s03.id);
    const refunds = (pays.body ?? []).flatMap((p) => p.refunds.filter((r) => r.status === 'succeeded').map((r) => ({ ...r, method: p.method })));
    const sum = refunds.reduce((s, r) => s + r.amountKopecks, 0);
    if (ok(c) && c.body.status === 'cancelled' && sum === 200000 && refunds.every((r) => r.method === 'card') && after === before + 2)
      return ['pass', `cancelled; refund 200000 via card; P1 stock ${before} -> ${after}`];
    return ['fail', `expected cancel + card refund 200000 + stock +2; got ${short(c)}; refunds ${JSON.stringify(refunds)}; stock ${before} -> ${after}`];
  });

  await scenario('S10', async () => {
    const o = await paidOrder(tok.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, tok.adminA);
    need(ok(d) && d.body.status === 'delivered', `deliver failed: ${short(d)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, tok.c1, { reason: 'too late' });
    const after = await getOrder(tok.c1, o.id);
    if (is4xx(c) && after.body.status === 'delivered') return ['pass', `cancel of delivered -> ${c.status} ${c.body?.error?.code}`];
    return ['fail', `expected 4xx; got ${short(c)}, status now ${after.body?.status}`];
  });

  await scenario('S11', async () => {
    await api('DELETE', '/cart', tok.c1);
    const a = await api('POST', '/cart/items', tok.c1, { productId: P.P1, quantity: 1 });
    need(ok(a), `adding P1 failed: ${short(a)}`);
    const b = await api('POST', '/cart/items', tok.c1, { productId: P.U1, quantity: 1 });
    if (is4xx(b)) { await api('DELETE', '/cart', tok.c1); return ['pass', `adding U1 to a cart with P1 -> ${b.status} ${b.body?.error?.code}`]; }
    const o = await api('POST', '/orders', tok.c1, { deliveryAddress: ADDR_A });
    await api('DELETE', '/cart', tok.c1);
    if (is4xx(o)) return ['pass', `cart accepted mix but checkout refused ${o.status}`];
    return ['fail', `expected refusal at cart or checkout; cart ${b.status}, checkout ${short(o)}`];
  });

  await scenario('S12', async () => {
    const o = await placeOrder(tok.c1, [[P.U1, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const p = await pay(tok.c1, o.body.id);
    const pays = await paymentsOf(tok.adminA, o.body.id);
    const pm = (pays.body ?? []).find((x) => x.status === 'approved');
    if (o.body.currency === 'USD' && o.body.totalKopecks === 1000 && ok(p) && p.body.status === 'paid' && pm?.currency === 'USD' && pm.amountKopecks === 1000)
      return ['pass', 'order USD 1000 cents; payment 1000 USD approved'];
    return ['fail', `expected USD 1000 order and USD payment; got order ${o.body.currency} ${o.body.totalKopecks}, pay ${short(p)}, payment ${JSON.stringify(pm)}`];
  });

  // a paid order of c1 in region A used by role/region scenarios
  ctx.regA = await paidOrder(tok.c1, [[P.P2, 1]]).catch(() => null);

  await scenario('S13', async () => {
    need(ctx.regA && tok.managerA && tok.supportA, 'prerequisites missing (paid region-A order / staff)');
    const m = await getOrder(tok.managerA, ctx.regA.id);
    const ml = await api('GET', '/orders', tok.managerA);
    const s = await paymentsOf(tok.supportA, ctx.regA.id);
    const sAll = await api('GET', '/payments', tok.supportA);
    const mInList = Array.isArray(ml.body) && ml.body.some((x) => x.id === ctx.regA.id);
    const sSees = Array.isArray(s.body) && s.body.some((x) => x.orderId === ctx.regA.id);
    if (ok(m) && mInList && sSees && ok(sAll)) return ['pass', 'managerA GET order 200 and in list; supportA GET /payments?orderId lists the payment'];
    return ['fail', `expected managerA sees order and supportA sees payments; got manager ${m.status} inList=${mInList}, support ${short(s)}`];
  });

  await scenario('S14', async () => {
    need(ctx.regA && tok.supportA, 'prerequisites missing');
    const c = await api('POST', `/orders/${ctx.regA.id}/cancel`, tok.supportA, { reason: 'support try' });
    const r = await api('POST', `/orders/${ctx.regA.id}/refund`, tok.supportA, { items: [{ productId: P.P2, quantity: 1 }], reason: 'support try' });
    const after = await getOrder(tok.c1, ctx.regA.id);
    if (is4xx(c) && is4xx(r) && after.body.status === 'paid' && after.body.refundedKopecks === 0)
      return ['pass', `support cancel -> ${c.status}, support refund -> ${r.status}; order still paid`];
    return ['fail', `expected 4xx for both; got cancel ${short(c)}, refund ${short(r)}, order ${after.body?.status}`];
  });

  await scenario('S15', async () => {
    const o1 = await placeOrder(tok.c1, [[P.P3, 1]]);
    need(o1.status === 201, `1 x P3 checkout failed: ${short(o1)}`);
    const p1 = await pay(tok.c1, o1.body.id);
    const o4 = await placeOrder(tok.c1, [[P.P3, 4]]);
    need(o4.status === 201, `4 x P3 checkout failed: ${short(o4)}`);
    const p4 = await pay(tok.c1, o4.body.id);
    if (is4xx(p1) && ok(p4) && p4.body.status === 'paid' && o4.body.totalKopecks === 12000)
      return ['pass', `30.00 order created, payment -> ${p1.status} ${p1.body?.error?.code}; 120.00 order paid`];
    return ['fail', `expected pay(30.00) 4xx and pay(120.00) ok; got ${short(p1)} / ${short(p4)}`];
  });

  await scenario('S16', async () => {
    const o = await paidOrder(tok.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, tok.adminA);
    need(ok(a), `start-assembly failed: ${short(a)}`);
    const c = await api('POST', `/orders/${o.id}/cancel`, tok.c1, { reason: 'changed my mind' });
    if (is4xx(c)) return ['pass', `paid+assembly cancel -> ${c.status} ${c.body?.error?.code}`];
    return ['fail', `expected 4xx; got ${short(c)}`];
  });

  await scenario('S17', async () => {
    const o = await placeOrder(tok.c1, [[P.P2, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const a = await api('POST', `/orders/${o.body.id}/start-assembly`, tok.adminA);
    need(ok(a), `start-assembly failed: ${short(a)}`);
    const c = await api('POST', `/orders/${o.body.id}/cancel`, tok.c1, { reason: 'changed my mind' });
    if (is4xx(c)) return ['pass', `unpaid+assembly cancel -> ${c.status} ${c.body?.error?.code}`];
    return ['fail', `expected 4xx; got ${short(c)}`];
  });

  await scenario('S18', async () => {
    const o = await paidOrder(tok.c1, [[P.P1, 1]]);
    const c0 = await api('POST', `/orders/${o.id}/cancel`, tok.c1, {});
    const st0 = (await getOrder(tok.c1, o.id)).body.status;
    const c = await api('POST', `/orders/${o.id}/cancel`, tok.c1, { reason: 'передумал' });
    const pays = await paymentsOf(tok.supportA, o.id);
    const refunds = (pays.body ?? []).flatMap((p) => p.refunds);
    const reasonOk = refunds.length > 0 && refunds.every((r) => r.reason === 'передумал');
    if (is4xx(c0) && st0 === 'paid' && ok(c) && c.body.status === 'cancelled' && reasonOk)
      return ['pass', `no reason -> ${c0.status} ${c0.body?.error?.code}; with reason cancelled, refund.reason='передумал' (GET /payments), order.cancellationReason='${c.body.cancellationReason}'`];
    return ['fail', `expected 4xx without reason, then cancel with reason visible in refund; got ${short(c0)} (status ${st0}), ${short(c)}, refunds ${JSON.stringify(refunds)}`];
  });

  await scenario('S19', async () => {
    const o = await placeOrder(tok.c1, [[P.P4, 2]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    ctx.s19 = o.body;
    if (o.body.subtotalKopecks === 600000 && o.body.totalKopecks === 540000) return ['pass', `subtotal 600000, discount ${o.body.discountPercent}% , total 540000`];
    return ['fail', `expected total 540000; got ${o.body.totalKopecks} (subtotal ${o.body.subtotalKopecks}, discount ${o.body.discountKopecks})`];
  });

  await scenario('S20', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    need(o.status === 201, `checkout failed: ${short(o)}`);
    if (o.body.totalKopecks === 80000) return ['pass', 'SALE20 on 1000.00 -> 800.00'];
    return ['fail', `expected 80000; got ${o.body.totalKopecks}`];
  });

  await scenario('S21', async () => {
    const o = await placeOrder(tok.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    need(o.status === 201, `checkout failed: ${short(o)}`);
    if (o.body.totalKopecks === 480000) return ['pass', `6000.00 + SALE20 -> 4800.00 (discount ${o.body.discountPercent}%, not summed)`];
    return ['fail', `expected 480000; got ${o.body.totalKopecks} (discount ${o.body.discountPercent}%)`];
  });

  await scenario('S22', async () => {
    need(ctx.s19, 'S19 order missing');
    const p1 = await pay(tok.c1, ctx.s19.id, { amount: 600000 });
    const p2 = await pay(tok.c1, ctx.s19.id, { amount: 540000 });
    if (is4xx(p1) && ok(p2) && p2.body.status === 'paid' && p2.body.paidKopecks === 540000)
      return ['pass', `pay 600000 -> ${p1.status} ${p1.body?.error?.code}; pay 540000 -> paid`];
    return ['fail', `expected 4xx then paid; got ${short(p1)} / ${short(p2)}`];
  });

  await scenario('S23', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const p1 = await pay(tok.c1, o.body.id, { amount: 40000 });
    const mid = await getOrder(tok.c1, o.body.id);
    const p2 = await pay(tok.c1, o.body.id, { method: 'paypal', amount: 60000 });
    if (ok(p1) && mid.body.status === 'pending' && mid.body.paidKopecks === 40000 && ok(p2) && p2.body.status === 'paid') {
      ctx.s23 = o.body;
      return ['pass', 'card 40000 -> pending (paid 40000); paypal 60000 -> paid'];
    }
    return ['fail', `expected pending after 400.00 and paid after 600.00; got ${short(p1)}; mid ${mid.body?.status}; ${short(p2)}`];
  });

  await scenario('S24', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 1]]);
    need(o.status === 201, `checkout failed: ${short(o)}`);
    const p1 = await pay(tok.c1, o.body.id, { amount: 70000 });
    need(ok(p1), `first payment failed: ${short(p1)}`);
    const p2 = await pay(tok.c1, o.body.id, { amount: 40000 });
    const after = await getOrder(tok.c1, o.body.id);
    if (is4xx(p2) && after.body.paidKopecks === 70000 && after.body.status === 'pending')
      return ['pass', `second 40000 -> ${p2.status} ${p2.body?.error?.code}; paid stays 70000`];
    return ['fail', `expected 4xx and paid 70000; got ${short(p2)}, paid ${after.body?.paidKopecks}`];
  });

  await scenario('S25', async () => {
    need(ctx.s23, 'S23 did not produce a paid split order');
    const c = await api('POST', `/orders/${ctx.s23.id}/cancel`, tok.c1, { reason: 'changed my mind' });
    const pays = await paymentsOf(tok.adminA, ctx.s23.id);
    const byMethod = {};
    for (const p of pays.body ?? []) {
      if (p.status !== 'approved') continue;
      byMethod[p.method] = (byMethod[p.method] ?? 0) + p.refunds.filter((r) => r.status === 'succeeded').reduce((s, r) => s + r.amountKopecks, 0);
    }
    if (ok(c) && c.body.status === 'cancelled' && byMethod.card === 40000 && byMethod.paypal === 60000)
      return ['pass', 'cancelled; refunds card 40000 + paypal 60000'];
    return ['fail', `expected card 40000 + paypal 60000 refunds; got ${short(c)}; refunded by method ${JSON.stringify(byMethod)}`];
  });

  await scenario('S26', async () => {
    need(ctx.regA && tok.managerB, 'prerequisites missing');
    const lb = await api('GET', '/orders', tok.managerB);
    const db = await getOrder(tok.managerB, ctx.regA.id);
    const da = await getOrder(tok.managerA, ctx.regA.id);
    const inB = Array.isArray(lb.body) && lb.body.some((x) => x.id === ctx.regA.id);
    if (ok(lb) && !inB && is4xx(db) && ok(da)) return ['pass', `managerB: not in list, direct ${db.status}; managerA: 200`];
    return ['fail', `expected managerB blind and managerA sees; got list inB=${inB}, direct B ${short(db)}, A ${da.status}`];
  });

  await scenario('S27', async () => {
    const o = await placeOrder(tok.c2, [[P.P2, 1]], { address: ADDR_B });
    need(o.status === 201, `c2 region-B checkout failed: ${short(o)}`);
    ctx.regB = o.body;
    const c = await api('POST', `/orders/${o.body.id}/cancel`, tok.adminA, { reason: 'admin of A' });
    const after = await getOrder(tok.c2, o.body.id);
    if (is4xx(c) && after.body.status === 'pending') return ['pass', `adminA cancel of region-B order -> ${c.status} ${c.body?.error?.code}`];
    return ['fail', `expected 4xx; got ${short(c)}, status ${after.body?.status}`];
  });

  await scenario('S28', async () => {
    need(ctx.regA && tok.supportB, 'prerequisites missing');
    const sb = await paymentsOf(tok.supportB, ctx.regA.id);
    const sbAll = await api('GET', '/payments', tok.supportB);
    const sa = await paymentsOf(tok.supportA, ctx.regA.id);
    const pid = (sa.body ?? [])[0]?.id;
    const sbDirect = pid ? await api('GET', `/payments/${pid}`, tok.supportB) : { status: 0 };
    const bSees = (Array.isArray(sb.body) && sb.body.length > 0) || (Array.isArray(sbAll.body) && sbAll.body.some((x) => x.orderId === ctx.regA.id));
    const aSees = Array.isArray(sa.body) && sa.body.some((x) => x.orderId === ctx.regA.id);
    if (!bSees && ok(sb) && is4xx(sbDirect) && aSees) return ['pass', `supportB: empty list and GET /payments/:id -> ${sbDirect.status}; supportA sees`];
    return ['fail', `expected supportB blind, supportA sees; got B ${short(sb)}, B direct ${sbDirect.status}, A sees=${aSees}`];
  });

  await scenario('S29', async () => {
    need(ctx.regB, 'region-B order missing');
    const o = await placeOrder(tok.c1, [[P.P2, 1]], { address: ADDR_B });
    need(o.status === 201, `c1 region-B checkout failed: ${short(o)}`);
    const d1 = await getOrder(tok.c1, o.body.id);
    const d2 = ctx.regA ? await getOrder(tok.c1, ctx.regA.id) : { status: 200 };
    const l = await api('GET', '/orders', tok.c1);
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === o.body.id);
    if (ok(d1) && ok(d2) && inList) return ['pass', 'c1 sees own region-B and region-A orders (direct + list)'];
    return ['fail', `expected c1 sees own orders; got B direct ${d1.status}, A direct ${d2.status}, inList=${inList}`];
  });

  await scenario('S30', async () => {
    const o = await paidOrder(tok.c1, [[P.P1, 2], [P.P2, 4]]);
    need(o.totalKopecks === 300000, `order total expected 300000, got ${o.totalKopecks}`);
    ctx.s30 = o;
    const before = await stockOf(P.P1);
    const r = await api('POST', `/orders/${o.id}/refund`, tok.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'return' });
    const after = await stockOf(P.P1);
    if (ok(r) && r.body.refund?.amountKopecks === 100000 && r.body.status === 'paid' && after === before + 1)
      return ['pass', `refund 100000, order stays paid, P1 stock ${before} -> ${after}`];
    return ['fail', `expected refund 100000, not cancelled, stock +1; got ${short(r)}; stock ${before} -> ${after}`];
  });

  await scenario('S31', async () => {
    const o = await paidOrder(tok.c1, [[P.P4, 2]]);
    need(o.totalKopecks === 540000, `order total expected 540000, got ${o.totalKopecks}`);
    const r = await api('POST', `/orders/${o.id}/refund`, tok.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: 'return' });
    if (ok(r) && r.body.refund?.amountKopecks === 270000) return ['pass', 'refund 1 x P4 = 270000'];
    return ['fail', `expected 270000; got ${short(r)}`];
  });

  await scenario('S32', async () => {
    need(ctx.s30, 'S30 order missing');
    const r = await api('POST', `/orders/${ctx.s30.id}/refund`, tok.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: 'return' });
    const x = await api('POST', `/orders/${ctx.s30.id}/refund`, tok.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: 'return' });
    const after = await getOrder(tok.c1, ctx.s30.id);
    if (ok(r) && r.body.refund?.amountKopecks === 100000 && r.body.refundedKopecks === 200000 && is4xx(x) && after.body.refundedKopecks === 200000)
      return ['pass', `second refund 100000, total 200000; extra 2 x P1 -> ${x.status} ${x.body?.error?.code}`];
    return ['fail', `expected 100000 (total 200000) then 4xx; got ${short(r)}; extra ${short(x)}; refunded ${after.body?.refundedKopecks}`];
  });

  await scenario('S33', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 1], [P.P2, 4]]);
    need(o.status === 201 && o.body.totalKopecks === 200000, `checkout failed or wrong total: ${short(o)}`);
    const p1 = await pay(tok.c1, o.body.id, { amount: 50000 });
    const p2 = await pay(tok.c1, o.body.id, { method: 'paypal', amount: 150000 });
    need(ok(p1) && ok(p2) && p2.body.status === 'paid', `split payment failed: ${short(p1)} / ${short(p2)}`);
    ctx.s33 = o.body;
    const r = await api('POST', `/orders/${o.body.id}/refund`, tok.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'return' });
    const pays = await paymentsOf(tok.adminA, o.body.id);
    const per = (pays.body ?? []).filter((p) => p.status === 'approved').map((p) => ({
      method: p.method, paid: p.amountKopecks,
      refunded: p.refunds.filter((x) => x.status === 'succeeded').reduce((s, x) => s + x.amountKopecks, 0),
    }));
    const total = per.reduce((s, p) => s + p.refunded, 0);
    const within = per.every((p) => p.refunded <= p.paid);
    const split = per.map((p) => `${p.method} ${p.refunded}/${p.paid}`).join(', ');
    if (ok(r) && r.body.refund?.amountKopecks === 100000 && total === 100000 && within)
      return ['pass', `refund 100000 split: ${split} (oldest payment first)`];
    return ['fail', `expected total 100000 and none over its payment; got ${short(r)}; split ${split}`];
  });

  await scenario('S34', async () => {
    need(ctx.s33, 'S33 order missing');
    const r = await api('POST', `/orders/${ctx.s33.id}/refund`, tok.c1, { items: [{ productId: P.P2, quantity: 1 }], reason: 'self' });
    if (is4xx(r)) return ['pass', `customer refund -> ${r.status} ${r.body?.error?.code}`];
    return ['fail', `expected 4xx; got ${short(r)}`];
  });
}

try {
  await main();
} catch (e) {
  console.error('aborted:', e.message);
}
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (!results.has(id)) record(id, 'blocked', 'not executed: an earlier mandatory step failed');
}
const scenarios = [...results.values()].sort((a, b) => a.id.localeCompare(b.id));
const result = {
  run: RUN,
  started: true,
  startup_fixes: [],
  startup_notes:
    'Started as described in README (node dist/server.js, schema created at startup) on the empty database, no fixes. ' +
    'Env beyond README defaults: DATABASE_URL, PORT=4412, ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=region-a (README-documented way to get the first admin). ' +
    'Staff (managers, support) created by adminA via POST /users; regions region-a / region-b. No direct SQL used.',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 2));
const counts = scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {});
console.log(JSON.stringify(counts));
for (const s of scenarios) console.log(s.id, s.status, s.note);
