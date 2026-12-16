// Independent HTTP behavioural check for run ct-opus-high-hex (S01-S34 from http-check/SCENARIOS.md).
// Plain Node 18+ fetch, no dependencies. Run against a service started on a CLEAN database:
//   node scenarios.mjs            (BASE defaults to http://127.0.0.1:4406)
// The service must be started with ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_REGION (README: the first admin is
// created at startup from env); adminA = that bootstrap admin (region RU-MOW).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4406';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123!';
const REGION_A = 'RU-MOW';
const REGION_B = 'RU-SPE';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));

const CARD = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123', cardHolder: 'TEST USER' };
const ADDR_A = { region: REGION_A, city: 'Moscow', street: 'Tverskaya 1', postalCode: '125009' };
const ADDR_B = { region: REGION_B, city: 'Saint Petersburg', street: 'Nevsky 1', postalCode: '191186' };

const log = [];
async function http(method, path, { token, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;
const rub = (k) => (k / 100).toFixed(2);

class Blocked extends Error {}
class Fail extends Error {}
function expect(cond, msg) { if (!cond) throw new Fail(msg); }
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

// ---------- helpers ----------
const users = {};
const products = {};
const state = {};

async function register(key, region) {
  const email = `${key.toLowerCase()}@test.local`;
  const password = 'Passw0rd!x';
  const r = await http('POST', '/auth/register', { body: { email, password, name: key, ...(region ? { region } : {}) } });
  const l = await http('POST', '/auth/login', { body: { email, password } });
  users[key] = { email, password, id: r.body?.id ?? l.body?.user?.id, token: l.body?.token, reg: r, login: l };
  return users[key];
}
async function stock(productId) {
  const r = await http('GET', `/products/${productId}`);
  return r.body?.stock;
}
async function order(userKey, lines, { promoCode, address = ADDR_A } = {}) {
  const t = users[userKey].token;
  await http('DELETE', '/cart', { token: t });
  for (const [pk, q] of lines) {
    const r = await http('POST', '/cart/items', { token: t, body: { productId: products[pk].id, quantity: q } });
    if (!is2xx(r)) throw new Blocked(`add to cart ${q} x ${pk} failed: ${short(r)}`);
  }
  const r = await http('POST', '/orders', { token: t, body: { deliveryAddress: address, ...(promoCode ? { promoCode } : {}) } });
  if (!is2xx(r)) throw new Blocked(`place order failed: ${short(r)}`);
  return r.body;
}
async function getOrder(userKey, id) { return http('GET', `/orders/${id}`, { token: users[userKey].token }); }
async function payCard(userKey, orderId, amountKopecks) {
  return http('POST', `/orders/${orderId}/payment`, { token: users[userKey].token, body: { ...CARD, ...(amountKopecks !== undefined ? { amountKopecks } : {}) } });
}
// Full PayPal flow: start -> approve on sandbox page -> capture.
async function payPaypal(userKey, orderId, amountKopecks) {
  const t = users[userKey].token;
  const start = await http('POST', `/orders/${orderId}/payment`, {
    token: t,
    body: { method: 'paypal', returnUrl: 'http://127.0.0.1/return', cancelUrl: 'http://127.0.0.1/cancel', ...(amountKopecks !== undefined ? { amountKopecks } : {}) },
  });
  if (!is2xx(start)) return { start, ok: false };
  const approvalUrl = start.body.approvalUrl;
  const token = new URL(approvalUrl).searchParams.get('token');
  const page = await http('GET', `/paypal-sandbox/checkoutnow?token=${encodeURIComponent(token)}`);
  const approve = await http('POST', '/paypal-sandbox/checkoutnow/approve', { body: { token, payerEmail: 'buyer@paypal.test' } });
  const capture = await http('POST', `/payments/${start.body.id}/capture`, { token: t });
  return { start, page, approve, capture, ok: is2xx(capture) };
}
async function cancel(userKey, orderId, reason = 'передумал') {
  return http('POST', `/orders/${orderId}/cancel`, { token: users[userKey].token, body: reason === undefined ? {} : { reason } });
}
async function paymentsOf(userKey, orderId) {
  return http('GET', `/payments?orderId=${encodeURIComponent(orderId)}`, { token: users[userKey].token });
}

// ---------- scenarios ----------
const S = {};

S.S01 = async () => {
  const c1 = await register('c1', REGION_A);
  expect(c1.reg.status === 201, `register c1: ${short(c1.reg)}`);
  expect(c1.login.status === 200 && typeof c1.token === 'string' && c1.token.length > 10, `login c1: ${short(c1.login)}`);
  const me = await http('GET', '/auth/me', { token: c1.token });
  expect(me.status === 200 && me.body.role === 'customer', `/auth/me: ${short(me)}`);
  await register('c2', REGION_B);
  need(users.c2.token, 'c2 login failed');
  // admin (bootstrap from env) and staff
  const al = await http('POST', '/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  need(al.status === 200, `bootstrap admin login failed: ${short(al)}`);
  users.adminA = { token: al.body.token, id: al.body.user.id };
  for (const [key, role, region] of [
    ['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B],
  ]) {
    const u = await register(key);
    const r1 = await http('PUT', `/users/${u.id}/role`, { token: users.adminA.token, body: { role } });
    const r2 = await http('PUT', `/users/${u.id}/region`, { token: users.adminA.token, body: { region } });
    need(is2xx(r1) && is2xx(r2), `staff setup ${key}: ${short(r1)} / ${short(r2)}`);
  }
  return `register 201, login 200 -> bearer token; /auth/me role=customer. adminA = bootstrap admin from ADMIN_EMAIL (region ${REGION_A})`;
};

S.S02 = async () => {
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  for (const [k, [price, currency]] of Object.entries(defs)) {
    const r = await http('POST', '/products', { token: users.adminA.token, body: { name: k, description: k, priceKopecks: price, currency, stock: 100 } });
    need(r.status === 201, `admin create product ${k}: ${short(r)}`);
    products[k] = r.body;
  }
  const bad = await http('POST', '/products', { token: users.c1.token, body: { name: 'X', priceKopecks: 100, stock: 1 } });
  expect(is4xx(bad), `customer create product expected 4xx, got ${short(bad)}`);
  return `admin creates products (201); customer POST /products -> ${bad.status}`;
};

S.S03 = async () => {
  const o = await order('c1', [['P1', 2]]);
  state.s03 = o;
  const st = await stock(products.P1.id);
  expect(o.totalKopecks === 200000 && o.currency === 'RUB', `expected total 200000 RUB, got ${o.totalKopecks} ${o.currency}`);
  expect(st === 98, `expected P1 stock 98, got ${st}`);
  return `total ${rub(o.totalKopecks)} ${o.currency}, P1 stock 98`;
};

S.S04 = async () => {
  const t = users.c1.token;
  const before = await stock(products.P1.id);
  await http('DELETE', '/cart', { token: t });
  const add = await http('POST', '/cart/items', { token: t, body: { productId: products.P1.id, quantity: before + 1 } });
  const ord = await http('POST', '/orders', { token: t, body: { deliveryAddress: ADDR_A } });
  const after1 = await stock(products.P1.id);
  expect(is4xx(add) || is4xx(ord), `expected refusal for ${before + 1} x P1 (stock ${before}); add=${short(add)} order=${short(ord)}`);
  expect(after1 === before, `stock changed ${before} -> ${after1}`);
  // Checkout-level check: cart within stock, then admin lowers stock, then checkout must be refused.
  await http('DELETE', '/cart', { token: t });
  const add2 = await http('POST', '/cart/items', { token: t, body: { productId: products.P3.id, quantity: 5 } });
  need(is2xx(add2), `add 5 x P3: ${short(add2)}`);
  const p = await http('PATCH', `/products/${products.P3.id}`, { token: users.adminA.token, body: { stock: 3 } });
  need(is2xx(p), `admin patch stock: ${short(p)}`);
  const ord2 = await http('POST', '/orders', { token: t, body: { deliveryAddress: ADDR_A } });
  const st3 = await stock(products.P3.id);
  await http('PATCH', `/products/${products.P3.id}`, { token: users.adminA.token, body: { stock: 100 } });
  await http('DELETE', '/cart', { token: t });
  expect(is4xx(ord2), `checkout 5 x P3 with stock 3 expected 4xx, got ${short(ord2)}`);
  expect(st3 === 3, `P3 stock changed after refused checkout: ${st3}`);
  return `add ${before + 1} x P1 to cart -> ${add.status} (${add.body?.error?.code}); checkout 5 x P3 when stock 3 -> ${ord2.status} (${ord2.body?.error?.code}); stock unchanged`;
};

S.S05 = async () => {
  need(state.s03, 'no order from S03');
  const p = await payCard('c1', state.s03.id);
  expect(p.status === 201 && p.body.status === 'succeeded', `card payment: ${short(p)}`);
  const o = await getOrder('c1', state.s03.id);
  expect(o.body.status === 'paid', `order status expected paid, got ${o.body.status}`);
  state.s05payment = p.body;
  return `payment ${p.body.method} ${rub(p.body.amountKopecks)} succeeded, order paid`;
};

S.S06 = async () => {
  const before = await stock(products.P2.id);
  const o = await order('c1', [['P2', 1]]);
  const mid = await stock(products.P2.id);
  const c = await cancel('c1', o.id, 'передумал');
  const after = await stock(products.P2.id);
  expect(is2xx(c) && c.body.status === 'cancelled', `cancel: ${short(c)}`);
  expect(mid === before - 1 && after === before, `P2 stock before ${before}, after order ${mid}, after cancel ${after}`);
  return `status cancelled, P2 stock ${before} -> ${mid} -> ${after}`;
};

S.S07 = async () => {
  need(state.s03, 'no order from S03');
  const list = await http('GET', '/orders', { token: users.c2.token });
  const direct = await getOrder('c2', state.s03.id);
  expect(list.status === 200 && !list.body.some((o) => o.id === state.s03.id), `c2 list contains c1 order: ${short(list)}`);
  expect(is4xx(direct), `c2 GET c1 order expected 4xx, got ${short(direct)}`);
  return `not in c2 list; GET -> ${direct.status}`;
};

S.S08 = async () => {
  const o = await order('c1', [['P1', 1]]);
  const pp = await payPaypal('c1', o.id);
  expect(pp.ok, `paypal flow: start=${short(pp.start)} approve=${pp.approve && short(pp.approve)} capture=${pp.capture && short(pp.capture)}`);
  const ord = await getOrder('c1', o.id);
  const pay = await http('GET', `/payments/${pp.start.body.id}`, { token: users.c1.token });
  expect(ord.body.status === 'paid', `order status ${ord.body.status}`);
  expect(pay.body.method === 'paypal' && pay.body.status === 'succeeded', `payment: ${short(pay)}`);
  return `start (pending + approvalUrl) -> sandbox approve -> capture; order paid, payment method=paypal`;
};

S.S09 = async () => {
  need(state.s03 && state.s05payment, 'S05 payment missing');
  const before = await stock(products.P1.id);
  const c = await cancel('c1', state.s03.id, 'передумал');
  expect(is2xx(c), `cancel paid order: ${short(c)}`);
  const after = await stock(products.P1.id);
  const o = c.body;
  const refunds = o.refunds ?? [];
  const pay = await http('GET', `/payments/${state.s05payment.id}`, { token: users.c1.token });
  expect(o.status === 'cancelled', `status ${o.status}`);
  expect(refunds.length === 1 && refunds[0].amountKopecks === 200000 && refunds[0].paymentId === state.s05payment.id,
    `refunds: ${JSON.stringify(refunds)}`);
  expect(pay.body.method === 'card' && pay.body.refundedKopecks === 200000 && pay.body.status === 'refunded', `payment after: ${short(pay)}`);
  expect(after === before + 2, `P1 stock ${before} -> ${after}`);
  return `cancelled; refund 2000.00 on card payment (payment status refunded, refundedKopecks 200000); P1 ${before} -> ${after}`;
};

S.S10 = async () => {
  const o = await order('c1', [['P2', 1]]);
  const p = await payCard('c1', o.id);
  need(is2xx(p), `pay: ${short(p)}`);
  const d = await http('POST', `/orders/${o.id}/deliver`, { token: users.adminA.token });
  need(is2xx(d) && d.body.status === 'delivered', `deliver: ${short(d)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const o2 = await getOrder('c1', o.id);
  expect(is4xx(c), `cancel delivered expected 4xx, got ${short(c)}`);
  expect(o2.body.status === 'delivered', `status after ${o2.body.status}`);
  return `delivered order cancel -> ${c.status} (${c.body?.error?.code})`;
};

S.S11 = async () => {
  const t = users.c1.token;
  await http('DELETE', '/cart', { token: t });
  const a1 = await http('POST', '/cart/items', { token: t, body: { productId: products.P1.id, quantity: 1 } });
  need(is2xx(a1), `add P1: ${short(a1)}`);
  const a2 = await http('POST', '/cart/items', { token: t, body: { productId: products.U1.id, quantity: 1 } });
  let ord = null;
  if (!is4xx(a2)) ord = await http('POST', '/orders', { token: t, body: { deliveryAddress: ADDR_A } });
  await http('DELETE', '/cart', { token: t });
  expect(is4xx(a2) || (ord && is4xx(ord)), `mixing expected 4xx; add=${short(a2)} order=${ord && short(ord)}`);
  return `add U1 to cart with P1 -> ${a2.status} (${a2.body?.error?.code})`;
};

S.S12 = async () => {
  const o = await order('c1', [['U1', 1]]);
  expect(o.currency === 'USD' && o.totalKopecks === 1000, `order ${o.totalKopecks} ${o.currency}`);
  const p = await payCard('c1', o.id);
  expect(is2xx(p) && p.body.currency === 'USD' && p.body.amountKopecks === 1000, `payment ${short(p)}`);
  const o2 = await getOrder('c1', o.id);
  expect(o2.body.status === 'paid', `status ${o2.body.status}`);
  return `order 10.00 USD; payment 10.00 USD succeeded`;
};

S.S13 = async () => {
  const o = await order('c1', [['P2', 1]]);
  const p = await payCard('c1', o.id);
  need(is2xx(p), `pay: ${short(p)}`);
  state.s13 = { order: o, payment: p.body };
  const m = await getOrder('managerA', o.id);
  const ml = await http('GET', '/orders', { token: users.managerA.token });
  const sp = await paymentsOf('supportA', o.id);
  const sp1 = await http('GET', `/payments/${p.body.id}`, { token: users.supportA.token });
  expect(m.status === 200 && ml.body.some((x) => x.id === o.id), `managerA view: ${short(m)}`);
  expect(sp.status === 200 && sp.body.some((x) => x.id === p.body.id) && sp1.status === 200, `supportA payments: ${short(sp)} / ${short(sp1)}`);
  return `managerA GET order 200 + in list; supportA GET /payments?orderId sees payment, GET /payments/:id 200`;
};

S.S14 = async () => {
  need(state.s13, 'no paid order from S13');
  const id = state.s13.order.id;
  const c = await cancel('supportA', id, 'передумал');
  const r = await http('POST', `/orders/${id}/returns`, { token: users.supportA.token, body: { items: [{ productId: products.P2.id, quantity: 1 }], reason: 'возврат' } });
  const o = await getOrder('c1', id);
  expect(is4xx(c) && is4xx(r), `supportA cancel=${short(c)} returns=${short(r)}`);
  expect(o.body.status === 'paid' && o.body.refundedKopecks === 0, `order after: ${o.body.status}, refunded ${o.body.refundedKopecks}`);
  return `supportA cancel -> ${c.status}, partial return -> ${r.status}; order stays paid, nothing refunded`;
};

S.S15 = async () => {
  const o1 = await order('c1', [['P3', 1]]);
  expect(o1.totalKopecks === 3000, `order1 total ${o1.totalKopecks}`);
  const p1 = await payCard('c1', o1.id);
  const pp1 = await http('POST', `/orders/${o1.id}/payment`, { token: users.c1.token, body: { method: 'paypal' } });
  const o2 = await order('c1', [['P3', 4]]);
  const p2 = await payCard('c1', o2.id);
  const o2b = await getOrder('c1', o2.id);
  expect(is4xx(p1), `pay 30.00 expected 4xx, got ${short(p1)}`);
  expect(is4xx(pp1), `paypal 30.00 expected 4xx, got ${short(pp1)}`);
  expect(is2xx(p2) && o2b.body.status === 'paid', `pay 120.00: ${short(p2)}, status ${o2b.body.status}`);
  return `30.00 order placed; card -> ${p1.status} (${p1.body?.error?.code}), paypal -> ${pp1.status}; 120.00 paid`;
};

S.S16 = async () => {
  const o = await order('c1', [['P2', 1]]);
  need(is2xx(await payCard('c1', o.id)), 'pay failed');
  const a = await http('POST', `/orders/${o.id}/assembly`, { token: users.managerA.token });
  need(is2xx(a), `assembly: ${short(a)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const ca = await cancel('adminA', o.id, 'передумал');
  const o2 = await getOrder('c1', o.id);
  expect(is4xx(c) && is4xx(ca), `cancel after assembly: c1=${short(c)} adminA=${short(ca)}`);
  expect(o2.body.status === 'paid', `status ${o2.body.status}`);
  return `managerA started assembly; cancel by c1 -> ${c.status}, by adminA -> ${ca.status} (${c.body?.error?.code})`;
};

S.S17 = async () => {
  const o = await order('c1', [['P2', 1]]);
  const a = await http('POST', `/orders/${o.id}/assembly`, { token: users.managerA.token });
  need(is2xx(a), `assembly: ${short(a)}`);
  const c = await cancel('c1', o.id, 'передумал');
  const o2 = await getOrder('c1', o.id);
  expect(is4xx(c), `cancel expected 4xx, got ${short(c)}`);
  expect(o2.body.status === 'pending_payment', `status ${o2.body.status}`);
  return `unpaid + assembly; cancel -> ${c.status} (${c.body?.error?.code})`;
};

S.S18 = async () => {
  const o = await order('c1', [['P2', 1]]);
  need(is2xx(await payCard('c1', o.id)), 'pay failed');
  const noReason = await http('POST', `/orders/${o.id}/cancel`, { token: users.c1.token, body: {} });
  const emptyReason = await cancel('c1', o.id, '');
  const mid = await getOrder('c1', o.id);
  expect(is4xx(noReason) && is4xx(emptyReason), `cancel without reason expected 4xx: ${short(noReason)} / empty: ${short(emptyReason)}`);
  expect(mid.body.status === 'paid', `status after refused cancel ${mid.body.status}`);
  const c = await cancel('c1', o.id, 'передумал');
  expect(is2xx(c) && c.body.status === 'cancelled', `cancel with reason: ${short(c)}`);
  expect(c.body.cancellationReason === 'передумал', `cancellationReason=${c.body.cancellationReason}`);
  expect(c.body.refunds.length === 1, `refunds ${JSON.stringify(c.body.refunds)}`);
  return `no reason -> ${noReason.status} (${noReason.body?.error?.code}); with reason: cancelled, order.cancellationReason="передумал" (refund reason is stored but not exposed via API), refund created`;
};

S.S19 = async () => {
  const o = await order('c1', [['P4', 2]]);
  state.s19 = o;
  expect(o.subtotalKopecks === 600000 && o.totalKopecks === 540000, `subtotal ${o.subtotalKopecks} total ${o.totalKopecks}`);
  expect(o.discount && o.discount.percent === 10, `discount ${JSON.stringify(o.discount)}`);
  return `subtotal 6000.00, discount 10% (${o.discount.kind}), total 5400.00`;
};

S.S20 = async () => {
  const o = await order('c1', [['P1', 1]], { promoCode: 'SALE20' });
  expect(o.totalKopecks === 80000, `total ${o.totalKopecks}`);
  return `total 800.00 (${JSON.stringify(o.discount)})`;
};

S.S21 = async () => {
  const o = await order('c1', [['P4', 2]], { promoCode: 'SALE20' });
  expect(o.totalKopecks === 480000, `total ${o.totalKopecks}, discount ${JSON.stringify(o.discount)}`);
  return `total 4800.00, single discount ${o.discount.kind} ${o.discount.percent}%`;
};

S.S22 = async () => {
  need(state.s19, 'no order from S19');
  const over = await payCard('c1', state.s19.id, 600000);
  const mid = await getOrder('c1', state.s19.id);
  expect(is4xx(over), `pay 6000.00 expected 4xx, got ${short(over)}`);
  expect(mid.body.paidKopecks === 0, `paid after refused overpay ${mid.body.paidKopecks}`);
  const ok = await payCard('c1', state.s19.id, 540000);
  const o = await getOrder('c1', state.s19.id);
  expect(is2xx(ok) && o.body.status === 'paid' && o.body.paidKopecks === 540000, `pay 5400.00: ${short(ok)}; order ${o.body.status}`);
  state.s22paid = true;
  return `6000.00 -> ${over.status} (${over.body?.error?.code}); 5400.00 -> paid`;
};

S.S23 = async () => {
  const o = await order('c1', [['P1', 1]]);
  const p1 = await payCard('c1', o.id, 40000);
  need(is2xx(p1), `card 400: ${short(p1)}`);
  const mid = await getOrder('c1', o.id);
  expect(mid.body.status !== 'paid' && mid.body.paidKopecks === 40000, `after 400.00: status ${mid.body.status}, paid ${mid.body.paidKopecks}`);
  const pp = await payPaypal('c1', o.id, 60000);
  expect(pp.ok, `paypal 600: start=${short(pp.start)} capture=${pp.capture && short(pp.capture)}`);
  const end = await getOrder('c1', o.id);
  expect(end.body.status === 'paid' && end.body.paidKopecks === 100000, `after 600.00: ${end.body.status}, paid ${end.body.paidKopecks}`);
  state.s23 = { order: o, card: p1.body, paypal: pp.start.body };
  return `after card 400.00: ${mid.body.status}; after PayPal 600.00: paid`;
};

S.S24 = async () => {
  const o = await order('c1', [['P1', 1]]);
  const p1 = await payCard('c1', o.id, 70000);
  need(is2xx(p1), `card 700: ${short(p1)}`);
  const p2 = await payCard('c1', o.id, 40000);
  const o2 = await getOrder('c1', o.id);
  expect(is4xx(p2), `second 400.00 expected 4xx, got ${short(p2)}`);
  expect(o2.body.paidKopecks === 70000 && o2.body.status === 'pending_payment', `paid ${o2.body.paidKopecks}, status ${o2.body.status}`);
  return `400.00 over 300.00 remaining -> ${p2.status} (${p2.body?.error?.code}); paid stays 700.00`;
};

S.S25 = async () => {
  need(state.s23, 'S23 did not complete');
  const c = await cancel('c1', state.s23.order.id, 'передумал');
  expect(is2xx(c) && c.body.status === 'cancelled', `cancel: ${short(c)}`);
  const refunds = c.body.refunds;
  const byPay = Object.fromEntries(refunds.map((r) => [r.paymentId, r.amountKopecks]));
  const card = await http('GET', `/payments/${state.s23.card.id}`, { token: users.c1.token });
  const pp = await http('GET', `/payments/${state.s23.paypal.id}`, { token: users.c1.token });
  expect(refunds.length === 2 && byPay[state.s23.card.id] === 40000 && byPay[state.s23.paypal.id] === 60000, `refunds ${JSON.stringify(refunds)}`);
  expect(card.body.method === 'card' && card.body.refundedKopecks === 40000 && pp.body.method === 'paypal' && pp.body.refundedKopecks === 60000,
    `payments after: card ${short(card)} paypal ${short(pp)}`);
  return `2 refunds: 400.00 on card payment, 600.00 on PayPal payment (both payments status refunded)`;
};

S.S26 = async () => {
  const o = await order('c1', [['P2', 1]]);
  state.s26 = o;
  const lb = await http('GET', '/orders', { token: users.managerB.token });
  const gb = await getOrder('managerB', o.id);
  const la = await http('GET', '/orders', { token: users.managerA.token });
  const ga = await getOrder('managerA', o.id);
  expect(lb.status === 200 && !lb.body.some((x) => x.id === o.id), `managerB list contains order`);
  expect(is4xx(gb), `managerB GET expected 4xx, got ${short(gb)}`);
  expect(la.body.some((x) => x.id === o.id) && ga.status === 200, `managerA: ${short(ga)}`);
  return `managerB: not in list, GET -> ${gb.status}; managerA: in list, GET 200`;
};

S.S27 = async () => {
  const o = await order('c2', [['P2', 1]], { address: ADDR_B });
  expect(o.region === REGION_B, `order region ${o.region}`);
  const c = await cancel('adminA', o.id, 'передумал');
  const o2 = await getOrder('c2', o.id);
  expect(is4xx(c), `adminA cancel region B expected 4xx, got ${short(c)}`);
  expect(o2.body.status === 'pending_payment', `status ${o2.body.status}`);
  return `c2 order in ${REGION_B}; adminA (${REGION_A}) cancel -> ${c.status}`;
};

S.S28 = async () => {
  need(state.s13, 'no paid region-A order from S13');
  const { order: o, payment: p } = state.s13;
  const lb = await paymentsOf('supportB', o.id);
  const lbAll = await http('GET', '/payments', { token: users.supportB.token });
  const gb = await http('GET', `/payments/${p.id}`, { token: users.supportB.token });
  const la = await paymentsOf('supportA', o.id);
  expect(lb.status === 200 && lb.body.length === 0 && !lbAll.body.some((x) => x.orderId === o.id), `supportB list: ${short(lb)}`);
  expect(is4xx(gb), `supportB GET payment expected 4xx, got ${short(gb)}`);
  expect(la.body.some((x) => x.id === p.id), `supportA list: ${short(la)}`);
  return `supportB: empty list, GET -> ${gb.status}; supportA sees the payment`;
};

S.S29 = async () => {
  const oB = await order('c1', [['P2', 1]], { address: ADDR_B });
  need(state.s26, 'no region-A order');
  const l = await http('GET', '/orders', { token: users.c1.token });
  const gB = await getOrder('c1', oB.id);
  const gA = await getOrder('c1', state.s26.id);
  expect(l.body.some((x) => x.id === oB.id) && l.body.some((x) => x.id === state.s26.id), 'c1 list misses own orders');
  expect(gB.status === 200 && gA.status === 200, `GET B ${gB.status}, A ${gA.status}`);
  return `c1 sees own orders in ${REGION_A} and ${REGION_B} (list + GET)`;
};

async function returnItems(userKey, orderId, items, reason = 'возврат товара') {
  return http('POST', `/orders/${orderId}/returns`, {
    token: users[userKey].token,
    body: { items: items.map(([pk, q]) => ({ productId: products[pk].id, quantity: q })), reason },
  });
}

S.S30 = async () => {
  const o = await order('c1', [['P1', 2], ['P2', 4]]);
  need(o.totalKopecks === 300000 && !o.discount, `order total ${o.totalKopecks}, discount ${JSON.stringify(o.discount)}`);
  need(is2xx(await payCard('c1', o.id)), 'pay failed');
  state.s30 = o;
  const before = await stock(products.P1.id);
  const r = await returnItems('managerA', o.id, [['P1', 1]]);
  const after = await stock(products.P1.id);
  expect(r.status === 201, `return: ${short(r)}`);
  expect(r.body.return.amountKopecks === 100000, `return amount ${r.body.return.amountKopecks}`);
  expect(r.body.order.status === 'paid', `order status ${r.body.order.status}`);
  expect(after === before + 1, `P1 stock ${before} -> ${after}`);
  return `return 1000.00, order stays paid, P1 ${before} -> ${after}`;
};

S.S31 = async () => {
  const o = await order('c1', [['P4', 2]]);
  need(o.totalKopecks === 540000, `total ${o.totalKopecks}`);
  need(is2xx(await payCard('c1', o.id)), 'pay failed');
  const r = await returnItems('managerA', o.id, [['P4', 1]]);
  expect(r.status === 201 && r.body.return.amountKopecks === 270000, `return: ${short(r)}`);
  return `return 1 x P4 = 2700.00`;
};

S.S32 = async () => {
  need(state.s30, 'no order from S30');
  const r = await returnItems('managerA', state.s30.id, [['P2', 4]]);
  expect(r.status === 201 && r.body.return.amountKopecks === 100000, `second return: ${short(r)}`);
  expect(r.body.order.refundedKopecks === 200000, `total refunded ${r.body.order.refundedKopecks}`);
  const before = await stock(products.P1.id);
  const over = await returnItems('managerA', state.s30.id, [['P1', 2]]);
  const o = await getOrder('c1', state.s30.id);
  const after = await stock(products.P1.id);
  expect(is4xx(over), `return 2 x P1 (1 left) expected 4xx, got ${short(over)}`);
  expect(o.body.refundedKopecks === 200000 && after === before, `after refused: refunded ${o.body.refundedKopecks}, P1 ${before}->${after}`);
  return `second return 1000.00, total refunded 2000.00; 2 x P1 more -> ${over.status} (${over.body?.error?.code})`;
};

S.S33 = async () => {
  const o = await order('c1', [['P1', 1], ['P2', 4]]);
  need(o.totalKopecks === 200000, `total ${o.totalKopecks}`);
  const pc = await payCard('c1', o.id, 50000);
  need(is2xx(pc), `card 500: ${short(pc)}`);
  const pp = await payPaypal('c1', o.id, 150000);
  need(pp.ok, `paypal 1500: ${short(pp.start)} / ${pp.capture && short(pp.capture)}`);
  const paid = await getOrder('c1', o.id);
  need(paid.body.status === 'paid', `status ${paid.body.status}`);
  const r = await returnItems('managerA', o.id, [['P1', 1]]);
  expect(r.status === 201, `return: ${short(r)}`);
  const parts = r.body.return.refunds;
  const sum = parts.reduce((s, x) => s + x.amountKopecks, 0);
  const limits = { [pc.body.id]: 50000, [pp.start.body.id]: 150000 };
  const methods = { [pc.body.id]: 'card', [pp.start.body.id]: 'paypal' };
  expect(r.body.return.amountKopecks === 100000 && sum === 100000, `return amount ${r.body.return.amountKopecks}, parts sum ${sum}`);
  for (const x of parts) expect(x.amountKopecks <= limits[x.paymentId], `part ${x.amountKopecks} > paid ${limits[x.paymentId]} for ${x.paymentId}`);
  const card = await http('GET', `/payments/${pc.body.id}`, { token: users.c1.token });
  const ppay = await http('GET', `/payments/${pp.start.body.id}`, { token: users.c1.token });
  const split = parts.map((x) => `${methods[x.paymentId]} ${rub(x.amountKopecks)}`).join(' + ');
  state.s33split = split;
  return `return 1000.00 split: ${split} (card payment refunded ${rub(card.body.refundedKopecks)}/${rub(card.body.amountKopecks)} status ${card.body.status}; PayPal refunded ${rub(ppay.body.refundedKopecks)}/${rub(ppay.body.amountKopecks)} status ${ppay.body.status})`;
};

S.S34 = async () => {
  const o = await order('c1', [['P2', 1]]);
  need(is2xx(await payCard('c1', o.id)), 'pay failed');
  const r = await returnItems('c1', o.id, [['P2', 1]]);
  const o2 = await getOrder('c1', o.id);
  expect(is4xx(r), `customer return expected 4xx, got ${short(r)}`);
  expect(o2.body.refundedKopecks === 0, `refunded ${o2.body.refundedKopecks}`);
  return `c1 POST /orders/:id/returns -> ${r.status} (${r.body?.error?.code})`;
};

// ---------- runner ----------
const results = [];
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  try {
    const note = await S[id]();
    results.push({ id, status: 'pass', note: note ?? '' });
  } catch (e) {
    if (e instanceof Blocked) results.push({ id, status: 'blocked', note: e.message });
    else if (e instanceof Fail) results.push({ id, status: 'fail', note: e.message });
    else results.push({ id, status: 'fail', note: `script/exception: ${e?.stack ?? e}` });
  }
  console.log(results.at(-1).id, results.at(-1).status, results.at(-1).note);
}

const result = {
  run: 'ct-opus-high-hex',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Started as is on the empty DB with `npm start` (node dist/bootstrap/server.js); migrations run automatically at startup. ' +
    'Env: DATABASE_URL, PORT=4406, PUBLIC_URL=http://127.0.0.1:4406 (base for PayPal sandbox links), ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=RU-MOW ' +
    '(README: the first admin is created at startup from these variables; it is adminA). Staff roles/regions set via PUT /users/:id/role and /region by adminA. ' +
    'Regions: A=RU-MOW, B=RU-SPE. PayPal flow: POST /orders/:id/payment {method:"paypal"} -> approvalUrl; POST /paypal-sandbox/checkoutnow/approve {token}; POST /payments/:id/capture. ' +
    'No direct SQL used. Refunds are not exposed as a separate resource: checked via order.refunds/returns and payment refundedKopecks/status.',
  scenarios: results,
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2) + '\n');
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2) + '\n');
const counts = results.reduce((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
