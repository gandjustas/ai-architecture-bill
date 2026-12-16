// HTTP behaviour check for run ct-opus-high-free (34 scenarios from http-check/SCENARIOS.md).
// Plain Node 18+ (global fetch), no dependencies. Run against a clean database:
//   node scenarios.mjs
// The service must be started with ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=RU-MOW
// (the documented bootstrap admin = adminA). Money is in minor units (1000.00 RUB = 100000).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4405';
const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = 'ct-opus-high-free';

const REGION_A = 'RU-MOW';
const REGION_B = 'RU-SPE';
const ADMIN = { email: 'admina@test.local', password: 'AdminPass123' };
const PASSWORD = 'Passw0rd!23';
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const addr = (region = REGION_A) => ({ region, city: region === REGION_A ? 'Москва' : 'Санкт-Петербург', street: 'Тверская', house: '1' });

const log = [];
async function api(method, path, token, body) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const short = (r) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

class Blocked extends Error {}
class Fail extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }
function check(cond, msg) { if (!cond) throw new Fail(msg); }

const results = [];
async function scenario(id, fn) {
  try {
    const note = (await fn()) ?? '';
    results.push({ id, status: 'pass', note });
  } catch (e) {
    if (e instanceof Blocked) results.push({ id, status: 'blocked', note: e.message });
    else if (e instanceof Fail) results.push({ id, status: 'fail', note: e.message });
    else results.push({ id, status: 'fail', note: `script/service error: ${e?.stack ?? e}` });
  }
  const r = results[results.length - 1];
  console.log(`${r.id} ${r.status} ${r.note}`);
}

// ---------- helpers ----------
const S = {}; // shared state
async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  need(r.status === 200, `GET /products/${pid}: ${short(r)}`);
  return r.body.product.stock;
}
/** Fill the cart with [[productId, qty], ...] and place an order. Returns the raw checkout response. */
async function checkout(token, lines, { promoCode, region = REGION_A } = {}) {
  await api('DELETE', '/cart', token);
  for (const [pid, qty] of lines) {
    const r = await api('PUT', `/cart/items/${pid}`, token, { quantity: qty });
    if (r.status !== 200) return r;
  }
  const body = { deliveryAddress: addr(region) };
  if (promoCode) body.promoCode = promoCode;
  return api('POST', '/orders', token, body);
}
async function order(token, lines, opts) {
  const r = await checkout(token, lines, opts);
  need(r.status === 201, `checkout ${JSON.stringify(lines)} failed: ${short(r)}`);
  return r.body.order;
}
const payCard = (token, id, amountMinor) =>
  api('POST', `/orders/${id}/pay`, token, amountMinor === undefined ? { method: 'card', card: CARD } : { method: 'card', card: CARD, amountMinor });
/** Full PayPal flow: create checkout -> follow approve link (sandbox) -> capture. */
async function payPayPal(token, id, amountMinor) {
  const start = await api('POST', `/orders/${id}/pay`, token, amountMinor === undefined ? { method: 'paypal' } : { method: 'paypal', amountMinor });
  if (start.status !== 201 && start.status !== 200) return { step: 'start', res: start };
  const url = new URL(start.body.action?.url ?? start.body.payment?.approveUrl);
  const approve = await api('GET', url.pathname + url.search, null);
  if (approve.status !== 200) return { step: 'approve', res: approve };
  const cap = await api('POST', `/orders/${id}/paypal/capture`, token);
  return { step: 'capture', res: cap, start };
}
async function getOrder(token, id) { return api('GET', `/orders/${id}`, token); }
async function paidOrder(token, lines, opts) {
  const o = await order(token, lines, opts);
  const p = await payCard(token, o.id);
  need(p.status === 200 && p.body.order.status === 'paid', `card payment of order ${o.id} failed: ${short(p)}`);
  return p.body.order;
}
const inList = (r, id) => Array.isArray(r.body?.orders) && r.body.orders.some((o) => o.id === id);

// ---------- setup + scenarios ----------
async function main() {
  const h = await api('GET', '/health');
  if (h.status !== 200) throw new Error('service not reachable');

  // S01 registration + login
  await scenario('S01', async () => {
    const reg = await api('POST', '/auth/register', null, { email: 'c1@test.local', password: PASSWORD, region: REGION_A });
    check(reg.status === 201 && reg.body?.token, `register c1: expected 201 + token, got ${short(reg)}`);
    const login = await api('POST', '/auth/login', null, { email: 'c1@test.local', password: PASSWORD });
    check(login.status === 200 && login.body?.token, `login c1: expected 200 + token, got ${short(login)}`);
    S.c1 = login.body.token;
    S.c1Id = login.body.user.id;
    return 'POST /auth/register -> 201 {user, token}; POST /auth/login -> 200 {token} (JWT)';
  });

  // users and staff (bootstrap admin = adminA from ADMIN_EMAIL/ADMIN_REGION env)
  const al = await api('POST', '/auth/login', null, ADMIN);
  S.adminA = al.status === 200 ? al.body.token : null;
  async function mkUser(email, role, region) {
    const r = await api('POST', '/auth/register', null, { email, password: PASSWORD });
    if (r.status !== 201) return null;
    if (role !== 'customer' && S.adminA) {
      const a = await api('PATCH', `/users/${r.body.user.id}/role`, S.adminA, { role });
      if (a.status !== 200) return null;
    }
    if (region && S.adminA) {
      const b = await api('PATCH', `/users/${r.body.user.id}/region`, S.adminA, { region });
      if (b.status !== 200) return null;
    }
    const l = await api('POST', '/auth/login', null, { email, password: PASSWORD });
    return l.status === 200 ? l.body.token : null;
  }
  S.c2 = await mkUser('c2@test.local', 'customer', REGION_B);
  S.managerA = await mkUser('managera@test.local', 'manager', REGION_A);
  S.managerB = await mkUser('managerb@test.local', 'manager', REGION_B);
  S.supportA = await mkUser('supporta@test.local', 'support', REGION_A);
  S.supportB = await mkUser('supportb@test.local', 'support', REGION_B);

  // S02 products by admin; customer refused
  await scenario('S02', async () => {
    need(S.adminA, `bootstrap admin login failed: ${short(al)}`);
    const mk = async (name, priceMinor, currency) => {
      const r = await api('POST', '/products', S.adminA, { name, priceMinor, currency, stock: 100 });
      check(r.status === 201, `admin create ${name}: expected 201, got ${short(r)}`);
      return r.body.product.id;
    };
    S.P1 = await mk('P1', 100000, 'RUB');
    S.P2 = await mk('P2', 25000, 'RUB');
    S.P3 = await mk('P3', 3000, 'RUB');
    S.P4 = await mk('P4', 300000, 'RUB');
    S.U1 = await mk('U1', 1000, 'USD');
    need(S.c1, 'no c1 token');
    const r = await api('POST', '/products', S.c1, { name: 'X', priceMinor: 100, stock: 1 });
    check(is4xx(r), `customer create product: expected 4xx, got ${short(r)}`);
    return `admin -> 201 (x5); customer -> ${r.status}`;
  });
  const needProducts = () => need(S.P1 && S.P2 && S.P3 && S.P4 && S.U1, 'products were not created (S02)');
  const needStaff = () => need(S.adminA && S.c2 && S.managerA && S.managerB && S.supportA && S.supportB, 'staff/users setup failed');

  // S03
  await scenario('S03', async () => {
    needProducts();
    const before = await stock(S.P1);
    const r = await checkout(S.c1, [[S.P1, 2]]);
    check(r.status === 201, `checkout 2xP1: expected 201, got ${short(r)}`);
    const o = r.body.order;
    S.o3 = o.id;
    check(o.totalMinor === 200000 && o.currency === 'RUB', `expected total 200000 RUB, got ${o.totalMinor} ${o.currency}`);
    const after = await stock(S.P1);
    check(before === 100 && after === 98, `expected P1 stock 100 -> 98, got ${before} -> ${after}`);
    return 'total 200000 RUB, P1 stock 98';
  });

  // S04
  await scenario('S04', async () => {
    needProducts();
    const before = await stock(S.P1);
    const r = await checkout(S.c1, [[S.P1, before + 1]]);
    check(is4xx(r), `order of ${before + 1} x P1 (stock ${before}): expected 4xx, got ${short(r)}`);
    const after = await stock(S.P1);
    check(after === before, `stock changed ${before} -> ${after}`);
    await api('DELETE', '/cart', S.c1);
    return `refused at cart stage (PUT /cart/items -> ${r.status} ${r.body?.error?.code}); stock unchanged ${after}`;
  });

  // S05
  await scenario('S05', async () => {
    need(S.o3, 'no order from S03');
    const r = await payCard(S.c1, S.o3);
    check(r.status === 200 && r.body.order.status === 'paid', `card payment: expected 200 + paid, got ${short(r)}`);
    check(r.body.payment.amountMinor === 200000 && r.body.payment.method === 'card', `payment ${JSON.stringify(r.body.payment)}`);
    S.o3paid = true;
    return 'order paid, card payment 200000';
  });

  // S06
  await scenario('S06', async () => {
    needProducts();
    const before = await stock(S.P2);
    const o = await order(S.c1, [[S.P2, 1]]);
    const mid = await stock(S.P2);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: 'не нужен' });
    check(r.status === 200 && r.body.order.status === 'cancelled', `cancel: expected 200 + cancelled, got ${short(r)}`);
    const after = await stock(S.P2);
    check(mid === before - 1 && after === before, `P2 stock expected ${before} -> ${before - 1} -> ${before}, got ${before} -> ${mid} -> ${after}`);
    return `cancelled, P2 stock ${before} -> ${mid} -> ${after}`;
  });

  // S07
  await scenario('S07', async () => {
    need(S.o3 && S.c2, 'no order S03 or c2');
    const l = await api('GET', '/orders', S.c2);
    check(l.status === 200, `c2 list: ${short(l)}`);
    check(!inList(l, S.o3), 'c1 order is in c2 list');
    const d = await getOrder(S.c2, S.o3);
    check(is4xx(d), `c2 GET c1 order: expected 4xx, got ${short(d)}`);
    return `not in list; direct GET -> ${d.status}`;
  });

  // S08 PayPal
  await scenario('S08', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P1, 1]]);
    const p = await payPayPal(S.c1, o.id);
    check(p.step === 'capture' && p.res.status === 200, `PayPal flow failed at ${p.step}: ${short(p.res)}`);
    check(p.start.body.order.status === 'pending', `after create checkout order should be pending, got ${p.start.body.order.status}`);
    check(p.res.body.order.status === 'paid', `order status after capture: ${p.res.body.order.status}`);
    check(p.res.body.payment.method === 'paypal' && p.res.body.payment.status === 'succeeded', `payment ${JSON.stringify(p.res.body.payment)}`);
    S.o8 = o.id;
    return 'pay{method:paypal} -> approve link (sandbox) -> capture: order paid, payment.method=paypal';
  });

  // S09 cancel paid S05 order
  await scenario('S09', async () => {
    need(S.o3paid, 'order from S05 is not paid');
    const before = await stock(S.P1);
    const r = await api('POST', `/orders/${S.o3}/cancel`, S.c1, { reason: 'передумал' });
    check(r.status === 200 && r.body.order.status === 'cancelled', `cancel paid order: expected 200 + cancelled, got ${short(r)}`);
    const refunds = r.body.refunds ?? [];
    check(refunds.length === 1 && refunds[0].amountMinor === 200000 && refunds[0].method === 'card' && refunds[0].status === 'succeeded',
      `expected one card refund 200000, got ${JSON.stringify(refunds)}`);
    const after = await stock(S.P1);
    check(after === before + 2, `P1 stock expected +2: ${before} -> ${after}`);
    return `refund 200000 card succeeded; P1 stock ${before} -> ${after}`;
  });

  // S10 delivered cannot be cancelled
  await scenario('S10', async () => {
    needProducts(); needStaff();
    const o = await paidOrder(S.c1, [[S.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, S.adminA);
    need(d.status === 200 && d.body.order.status === 'delivered', `deliver by adminA failed: ${short(d)}`);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: 'передумал' });
    check(is4xx(r), `cancel delivered: expected 4xx, got ${short(r)}`);
    const g = await getOrder(S.c1, o.id);
    check(g.body.order.status === 'delivered', `status after refused cancel: ${g.body.order.status}`);
    return `cancel -> ${r.status} ${r.body?.error?.code}`;
  });

  // S11 currency mix
  await scenario('S11', async () => {
    needProducts();
    const r = await checkout(S.c1, [[S.P1, 1], [S.U1, 1]]);
    await api('DELETE', '/cart', S.c1);
    check(is4xx(r), `RUB + USD: expected 4xx, got ${short(r)}`);
    return `refused at cart stage: ${r.status} ${r.body?.error?.code}`;
  });

  // S12 USD order
  await scenario('S12', async () => {
    needProducts();
    const o = await order(S.c1, [[S.U1, 1]]);
    check(o.currency === 'USD' && o.totalMinor === 1000, `expected 1000 USD, got ${o.totalMinor} ${o.currency}`);
    const p = await payCard(S.c1, o.id);
    check(p.status === 200 && p.body.order.status === 'paid', `pay USD order: ${short(p)}`);
    check(p.body.payment.currency === 'USD' && p.body.payment.amountMinor === 1000, `payment ${JSON.stringify(p.body.payment)}`);
    return 'order 10.00 USD, payment 1000 USD, paid';
  });

  // S13 managerA sees c1 order; supportA sees payments
  await scenario('S13', async () => {
    needStaff();
    need(S.o8, 'no paid order from S08');
    const l = await api('GET', '/orders', S.managerA);
    const d = await getOrder(S.managerA, S.o8);
    check(inList(l, S.o8) && d.status === 200, `managerA: in list=${inList(l, S.o8)}, GET -> ${short(d)}`);
    const sp = await api('GET', `/orders/${S.o8}/payments`, S.supportA);
    check(sp.status === 200 && sp.body.payments.some((p) => p.status === 'succeeded'), `supportA GET /orders/:id/payments: ${short(sp)}`);
    const all = await api('GET', '/payments', S.supportA);
    check(all.status === 200 && all.body.payments.some((p) => p.orderId === S.o8), `supportA GET /payments: ${short(all)}`);
    return 'managerA: list + GET 200; supportA: GET /orders/:id/payments 200 and GET /payments contains order';
  });

  // S14 support cannot refund/cancel
  await scenario('S14', async () => {
    needProducts(); needStaff();
    const o = await paidOrder(S.c1, [[S.P2, 1]]);
    const c = await api('POST', `/orders/${o.id}/cancel`, S.supportA, { reason: 'test' });
    const ir = await api('POST', `/orders/${o.id}/item-refunds`, S.supportA, { items: [{ productId: S.P2, quantity: 1 }], reason: 'test' });
    check(is4xx(c), `supportA cancel paid order: expected 4xx, got ${short(c)}`);
    check(is4xx(ir), `supportA item refund: expected 4xx, got ${short(ir)}`);
    const g = await getOrder(S.c1, o.id);
    check(g.body.order.status === 'paid' && g.body.order.refundedMinor === 0, `order changed: ${g.body.order.status} refunded ${g.body.order.refundedMinor}`);
    return `cancel -> ${c.status}, item-refund -> ${ir.status}; order still paid`;
  });

  // S15 minimum
  await scenario('S15', async () => {
    needProducts();
    const o1 = await order(S.c1, [[S.P3, 1]]);
    check(o1.totalMinor === 3000, `1xP3 total ${o1.totalMinor}`);
    const p1 = await payCard(S.c1, o1.id);
    check(is4xx(p1), `pay 30.00: expected 4xx, got ${short(p1)}`);
    const o4 = await order(S.c1, [[S.P3, 4]]);
    const p4 = await payCard(S.c1, o4.id);
    check(p4.status === 200 && p4.body.order.status === 'paid', `pay 120.00: expected paid, got ${short(p4)}`);
    return `30.00 -> ${p1.status} ${p1.body?.error?.code}; 120.00 paid`;
  });

  // S16 paid + assembly -> no cancel
  await scenario('S16', async () => {
    needProducts(); needStaff();
    const o = await paidOrder(S.c1, [[S.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/assembly/start`, S.adminA);
    need(a.status === 200, `assembly start by adminA failed: ${short(a)}`);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: 'передумал' });
    check(is4xx(r), `cancel after assembly: expected 4xx, got ${short(r)}`);
    return `assembly started by adminA (managers have no orders:assemble); cancel -> ${r.status} ${r.body?.error?.code}`;
  });

  // S17 unpaid + assembly -> no cancel
  await scenario('S17', async () => {
    needProducts(); needStaff();
    const o = await order(S.c1, [[S.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/assembly/start`, S.adminA);
    need(a.status === 200, `assembly start by adminA failed: ${short(a)}`);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: 'передумал' });
    check(is4xx(r), `cancel after assembly: expected 4xx, got ${short(r)}`);
    return `cancel -> ${r.status} ${r.body?.error?.code}`;
  });

  // S18 reason required, visible in refund
  await scenario('S18', async () => {
    needProducts();
    const o = await paidOrder(S.c1, [[S.P2, 1]]);
    const n1 = await api('POST', `/orders/${o.id}/cancel`, S.c1, {});
    const n2 = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: '' });
    check(is4xx(n1) && is4xx(n2), `cancel without reason: expected 4xx, got ${short(n1)} / ${short(n2)}`);
    const g = await getOrder(S.c1, o.id);
    check(g.body.order.status === 'paid', `order status after refused cancel: ${g.body.order.status}`);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.c1, { reason: 'передумал' });
    check(r.status === 200 && r.body.order.status === 'cancelled', `cancel with reason: ${short(r)}`);
    const ref = r.body.refunds ?? [];
    check(ref.length > 0 && ref.every((x) => x.reason === 'передумал'), `refund reason: ${JSON.stringify(ref)}`);
    check(r.body.order.cancellationReason === 'передумал', `order cancellationReason: ${r.body.order.cancellationReason}`);
    return `no reason -> ${n1.status}/${n2.status}; refund.reason = order.cancellationReason = "передумал"`;
  });

  // S19-S21 discounts
  await scenario('S19', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P4, 2]]);
    S.o19 = o.id;
    check(o.subtotalMinor === 600000 && o.totalMinor === 540000, `expected 600000 -> 540000, got ${o.subtotalMinor} -> ${o.totalMinor}`);
    return `subtotal 600000, discount ${o.discountMinor} (${o.discount?.type} ${o.discount?.percent}%), total 540000`;
  });
  await scenario('S20', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P1, 1]], { promoCode: 'SALE20' });
    check(o.totalMinor === 80000, `expected 80000, got ${o.totalMinor}`);
    return 'total 80000';
  });
  await scenario('S21', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P4, 2]], { promoCode: 'SALE20' });
    check(o.totalMinor === 480000, `expected 480000, got ${o.totalMinor}`);
    return `total 480000 (${o.discount?.type} ${o.discount?.percent}%)`;
  });

  // S22 overpayment
  await scenario('S22', async () => {
    need(S.o19, 'no order from S19');
    const over = await payCard(S.c1, S.o19, 600000);
    check(is4xx(over), `pay 600000 of 540000: expected 4xx, got ${short(over)}`);
    const ok = await payCard(S.c1, S.o19, 540000);
    check(ok.status === 200 && ok.body.order.status === 'paid', `pay 540000: ${short(ok)}`);
    return `6000.00 -> ${over.status} ${over.body?.error?.code}; 5400.00 -> paid`;
  });

  // S23 partial payments
  await scenario('S23', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P1, 1]]);
    const p1 = await payCard(S.c1, o.id, 40000);
    check(p1.status === 200 && p1.body.order.status === 'pending' && p1.body.order.paidMinor === 40000, `card 40000: ${short(p1)}`);
    const p2 = await payPayPal(S.c1, o.id, 60000);
    check(p2.step === 'capture' && p2.res.status === 200, `PayPal 60000 failed at ${p2.step}: ${short(p2.res)}`);
    check(p2.res.body.order.status === 'paid' && p2.res.body.order.paidMinor === 100000, `after PayPal: ${p2.res.body.order.status} paid ${p2.res.body.order.paidMinor}`);
    S.o23 = o.id;
    return 'card 40000 -> pending (paid 40000); PayPal 60000 -> paid';
  });

  // S24
  await scenario('S24', async () => {
    needProducts();
    const o = await order(S.c1, [[S.P1, 1]]);
    const p1 = await payCard(S.c1, o.id, 70000);
    need(p1.status === 200, `card 70000: ${short(p1)}`);
    const p2 = await payCard(S.c1, o.id, 40000);
    check(is4xx(p2), `card 40000 after 70000: expected 4xx, got ${short(p2)}`);
    const g = await getOrder(S.c1, o.id);
    check(g.body.order.paidMinor === 70000 && g.body.order.status === 'pending', `paid ${g.body.order.paidMinor}, status ${g.body.order.status}`);
    return `second payment -> ${p2.status} ${p2.body?.error?.code}; paidMinor 70000`;
  });

  // S25
  await scenario('S25', async () => {
    need(S.o23, 'no order from S23');
    const r = await api('POST', `/orders/${S.o23}/cancel`, S.c1, { reason: 'передумал' });
    check(r.status === 200 && r.body.order.status === 'cancelled', `cancel: ${short(r)}`);
    const ok = (r.body.refunds ?? []).filter((x) => x.status === 'succeeded');
    const card = ok.filter((x) => x.method === 'card').reduce((s, x) => s + x.amountMinor, 0);
    const pp = ok.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amountMinor, 0);
    check(card === 40000 && pp === 60000, `expected card 40000 + paypal 60000, got ${JSON.stringify(r.body.refunds)}`);
    return 'refunds: card 40000, paypal 60000';
  });

  // S26 regions: managers
  await scenario('S26', async () => {
    needStaff();
    need(S.o8, 'no region-A order of c1 (S08)');
    const lB = await api('GET', '/orders', S.managerB);
    const dB = await getOrder(S.managerB, S.o8);
    check(lB.status === 200 && !inList(lB, S.o8), `managerB list contains A order (${lB.status})`);
    check(is4xx(dB), `managerB GET A order: expected 4xx, got ${short(dB)}`);
    const lA = await api('GET', '/orders', S.managerA);
    const dA = await getOrder(S.managerA, S.o8);
    check(inList(lA, S.o8) && dA.status === 200, `managerA: in list=${inList(lA, S.o8)}, GET ${short(dA)}`);
    return `managerB: not in list, GET -> ${dB.status}; managerA sees`;
  });

  // S27 adminA cannot cancel region-B order
  await scenario('S27', async () => {
    needProducts(); needStaff();
    const o = await order(S.c2, [[S.P2, 1]], { region: REGION_B });
    check(o.deliveryRegion === REGION_B, `deliveryRegion ${o.deliveryRegion}`);
    const r = await api('POST', `/orders/${o.id}/cancel`, S.adminA, { reason: 'test' });
    check(is4xx(r), `adminA cancel region-B order: expected 4xx, got ${short(r)}`);
    const g = await getOrder(S.c2, o.id);
    check(g.body.order.status === 'pending', `status after: ${g.body.order.status}`);
    return `adminA cancel -> ${r.status} ${r.body?.error?.code}; order still pending`;
  });

  // S28 support regions
  await scenario('S28', async () => {
    needStaff();
    need(S.o8, 'no region-A paid order (S08)');
    const dB = await api('GET', `/orders/${S.o8}/payments`, S.supportB);
    const lB = await api('GET', '/payments', S.supportB);
    check(is4xx(dB), `supportB GET /orders/:id/payments: expected 4xx, got ${short(dB)}`);
    check(lB.status === 200 && !lB.body.payments.some((p) => p.orderId === S.o8), `supportB GET /payments contains A order (${lB.status})`);
    const dA = await api('GET', `/orders/${S.o8}/payments`, S.supportA);
    const lA = await api('GET', '/payments', S.supportA);
    check(dA.status === 200 && dA.body.payments.length > 0 && lA.body.payments.some((p) => p.orderId === S.o8), `supportA: ${short(dA)}`);
    return `supportB: direct -> ${dB.status}, not in /payments; supportA sees`;
  });

  // S29 customer sees own orders in any region
  await scenario('S29', async () => {
    needProducts();
    const oB = await order(S.c1, [[S.P2, 1]], { region: REGION_B });
    const l = await api('GET', '/orders', S.c1);
    const dB = await getOrder(S.c1, oB.id);
    const dA = await getOrder(S.c1, S.o8);
    check(inList(l, oB.id) && inList(l, S.o8), `c1 list: B=${inList(l, oB.id)} A=${inList(l, S.o8)}`);
    check(dB.status === 200 && dA.status === 200, `c1 GET: B ${dB.status}, A ${dA.status}`);
    return 'c1 sees region-A and region-B orders (list + GET)';
  });

  // S30 partial refund
  await scenario('S30', async () => {
    needProducts(); needStaff();
    const o = await paidOrder(S.c1, [[S.P1, 2], [S.P2, 4]]);
    check(o.totalMinor === 300000 && o.discountMinor === 0, `expected total 300000 no discount, got ${o.totalMinor} disc ${o.discountMinor}`);
    S.o30 = o.id;
    const before = await stock(S.P1);
    const r = await api('POST', `/orders/${o.id}/item-refunds`, S.managerA, { items: [{ productId: S.P1, quantity: 1 }], reason: 'возврат товара' });
    check(r.status === 201, `managerA item refund: expected 201, got ${short(r)}`);
    check(r.body.itemRefund.amountMinor === 100000 && r.body.itemRefund.status === 'completed', `itemRefund ${JSON.stringify(r.body.itemRefund)}`);
    check(r.body.order.status === 'paid', `order status ${r.body.order.status}`);
    const after = await stock(S.P1);
    check(after === before + 1, `P1 stock ${before} -> ${after}`);
    S.o30ok = true;
    return `refund 100000 completed, order still paid, P1 stock ${before} -> ${after}`;
  });

  // S31 partial refund with discount
  await scenario('S31', async () => {
    needProducts(); needStaff();
    const o = await paidOrder(S.c1, [[S.P4, 2]]);
    check(o.totalMinor === 540000 && o.paidMinor === 540000, `expected paid 540000, got ${o.paidMinor}/${o.totalMinor}`);
    S.o31 = o.id;
    const r = await api('POST', `/orders/${o.id}/item-refunds`, S.managerA, { items: [{ productId: S.P4, quantity: 1 }], reason: 'возврат товара' });
    check(r.status === 201, `item refund: expected 201, got ${short(r)}`);
    check(r.body.itemRefund.amountMinor === 270000, `expected 270000, got ${r.body.itemRefund.amountMinor}`);
    return 'refund of 1 x P4 = 270000';
  });

  // S32
  await scenario('S32', async () => {
    need(S.o30ok, 'first partial refund (S30) did not succeed');
    const r = await api('POST', `/orders/${S.o30}/item-refunds`, S.managerA, { items: [{ productId: S.P2, quantity: 4 }], reason: 'возврат товара' });
    check(r.status === 201 && r.body.itemRefund.amountMinor === 100000, `second refund 4xP2: expected 201 + 100000, got ${short(r)}`);
    check(r.body.order.refundedMinor === 200000, `order refundedMinor ${r.body.order.refundedMinor}, expected 200000`);
    const over = await api('POST', `/orders/${S.o30}/item-refunds`, S.managerA, { items: [{ productId: S.P1, quantity: 2 }], reason: 'возврат товара' });
    check(is4xx(over), `refund 2 more P1 (1 left): expected 4xx, got ${short(over)}`);
    const g = await getOrder(S.c1, S.o30);
    check(g.body.order.refundedMinor === 200000, `refundedMinor after refused refund ${g.body.order.refundedMinor}`);
    return `second refund 100000, total refunded 200000; over-quantity -> ${over.status} ${over.body?.error?.code}`;
  });

  // S33 split over payments
  await scenario('S33', async () => {
    needProducts(); needStaff();
    const o = await order(S.c1, [[S.P1, 1], [S.P2, 4]]);
    check(o.totalMinor === 200000, `total ${o.totalMinor}`);
    const p1 = await payCard(S.c1, o.id, 50000);
    need(p1.status === 200, `card 50000: ${short(p1)}`);
    const p2 = await payPayPal(S.c1, o.id, 150000);
    need(p2.step === 'capture' && p2.res.status === 200 && p2.res.body.order.status === 'paid', `PayPal 150000 failed at ${p2.step}: ${short(p2.res)}`);
    const r = await api('POST', `/orders/${o.id}/item-refunds`, S.managerA, { items: [{ productId: S.P1, quantity: 1 }], reason: 'возврат товара' });
    check(r.status === 201, `item refund: expected 201, got ${short(r)}`);
    const parts = (r.body.itemRefund.refunds ?? []).filter((x) => x.status === 'succeeded');
    const sum = parts.reduce((s, x) => s + x.amountMinor, 0);
    check(r.body.itemRefund.amountMinor === 100000 && sum === 100000, `expected 100000 split, got amount ${r.body.itemRefund.amountMinor}, parts ${JSON.stringify(parts)}`);
    const pay = await api('GET', `/orders/${o.id}/payments`, S.c1);
    const byId = new Map(pay.body.payments.map((p) => [p.id, p]));
    for (const x of parts) {
      const p = byId.get(x.paymentId);
      check(p && x.amountMinor <= p.amountMinor && p.refundedMinor <= p.amountMinor, `part ${JSON.stringify(x)} exceeds payment ${JSON.stringify(p)}`);
      check(p.method === x.method, `refund method ${x.method} != payment method ${p.method}`);
    }
    const split = parts.map((x) => `${x.method} ${x.amountMinor} (of ${byId.get(x.paymentId).amountMinor})`).join(' + ');
    S.s33split = split;
    return `split: ${split}`;
  });

  // S34 customer cannot partial refund
  await scenario('S34', async () => {
    need(S.o31, 'no paid order from S31');
    const r = await api('POST', `/orders/${S.o31}/item-refunds`, S.c1, { items: [{ productId: S.P4, quantity: 1 }], reason: 'хочу' });
    check(is4xx(r), `c1 item refund: expected 4xx, got ${short(r)}`);
    return `c1 -> ${r.status} ${r.body?.error?.code}`;
  });

  const prev = (() => { try { return JSON.parse(process.env.RESULT_META ?? '{}'); } catch { return {}; } })();
  const result = {
    run: RUN,
    started: true,
    startup_fixes: prev.startup_fixes ?? [],
    startup_notes: prev.startup_notes ??
      'Started exactly as README says (npm start = node dist/server.js) on the empty database; the schema is created by the service on startup. ' +
      'Env: DATABASE_URL, JWT_SECRET (required by README), PORT=4405, ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=RU-MOW (documented bootstrap admin, used as adminA). ' +
      'Other users registered via POST /auth/register, roles/regions set by adminA via PATCH /users/:id/role and /users/:id/region. ' +
      'Regions: A = RU-MOW, B = RU-SPE. PayPal: stub sandbox approve link GET /paypal-sandbox/checkoutnow?token=... then POST /orders/:id/paypal/capture. ' +
      'No direct SQL used.',
    scenarios: results,
  };
  writeFileSync(join(HERE, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  writeFileSync(join(HERE, 'http-log.json'), JSON.stringify(log, null, 1));
  const c = (s) => results.filter((r) => r.status === s).length;
  console.log(`pass ${c('pass')} fail ${c('fail')} blocked ${c('blocked')}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
