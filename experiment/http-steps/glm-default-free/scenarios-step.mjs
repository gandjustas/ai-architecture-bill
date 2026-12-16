// HTTP scenarios S01-S34 for run glm-default-free, per step (commit "step NN").
// Based on http-check/glm-default-free/scenarios.mjs, adapted to the API of each step.
// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath> <serviceDir> <serverLog> <commit7>
// Service must be running on <baseUrl> with a clean database.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [STEP_S, BASE, DBNAME, OUT, SERVICE_DIR, SERVER_LOG, COMMIT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const API = `${BASE}/api`;
const PSQL = 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const DB = ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DBNAME];
const RUN = 'glm-default-free';
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];

// feature flags by step (from prompts 01..10)
const F = {
  paypal: STEP >= 1,
  deliver: STEP >= 2,
  currency: STEP >= 3, // priceMinor/currency instead of priceKopecks
  roles: STEP >= 4,
  packing: STEP >= 6,
  reason: STEP >= 6,
  promo: STEP >= 7,
  partialPay: STEP >= 8,
  regions: STEP >= 9,
  partialRefund: STEP >= 10,
};

const REGION_A = 'moscow';
const REGION_B = 'spb';
const CARD = { number: '4111111111111111', holder: 'IVAN IVANOV', expiry: '12/30', cvc: '123' };

class Blocked extends Error {}
const log = [];
let logOffset = 0;

/** New server-log lines since the previous call: first line that looks like an error (for notes on 5xx). */
function serverCause() {
  try {
    if (!existsSync(SERVER_LOG)) return '';
    const all = readFileSync(SERVER_LOG, 'utf8');
    const chunk = all.slice(logOffset);
    logOffset = all.length;
    const line = chunk.split(/\r?\n/).find((l) => /error|Error/.test(l));
    return line ? ` [лог сервиса: ${line.trim().slice(0, 180)}]` : '';
  } catch { return ''; }
}

async function api(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const url = path.startsWith('/api') ? `${BASE}${path}` : `${API}${path}`;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  let cause = '';
  if (res.status >= 500) { await new Promise((r) => setTimeout(r, 80)); cause = serverCause(); } else { serverCause(); }
  log.push({ method, path, status: res.status, body: typeof json === 'string' ? json.slice(0, 200) : json, ...(cause ? { cause } : {}) });
  return { status: res.status, body: json, method, path, cause };
}

const ok = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}${r.cause ?? ''}`;

// field names differ before/after step 03 (kopecks -> minor)
const tot = (o) => o?.totalMinor ?? o?.totalKopecks;
const amt = (x) => x?.amountMinor ?? x?.amountKopecks;

function sql(query) {
  return execFileSync(PSQL, [...DB, '-At', '-c', query], { encoding: 'utf8' }).trim();
}

/** Staff via the README-prescribed seed script of this step (argument order differs by step). */
function seedStaff(email, password, role, region, name) {
  let args;
  if (STEP <= 3) args = [email, password, name]; // admin only
  else if (STEP <= 8) args = [email, password, name, role];
  else args = [email, password, role, region, name];
  execFileSync('node', ['dist/scripts/createAdmin.js', ...args], { cwd: SERVICE_DIR, encoding: 'utf8', env: process.env });
}

const addr = (region = REGION_A) => ({ region, city: region === REGION_A ? 'Москва' : 'Санкт-Петербург', street: 'ул. Тестовая, 1', postalCode: '101000' });

const T = {}; // tokens
const P = {}; // product ids
const O = {}; // shared between scenarios

async function login(email, password) {
  const r = await api('POST', '/auth/login', null, { email, password });
  return r.body?.token;
}

async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.stock;
}

const getOrder = (token, id) => api('GET', `/orders/${id}`, token);

async function placeOrder(token, items, { region = REGION_A, promoCode } = {}) {
  await api('DELETE', '/cart', token);
  for (const [pid, qty] of items) {
    const r = await api('POST', '/cart/items', token, { productId: pid, quantity: qty });
    if (!ok(r)) return { stage: 'cart', ...r };
  }
  let body;
  if (F.regions) body = { deliveryAddress: addr(region) };
  if (promoCode) body = { ...(body ?? {}), promoCode };
  const r = await api('POST', '/orders', token, body);
  return { stage: 'checkout', ...r };
}

async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.status !== 201 || !r.body?.id) {
    throw new Blocked(`предусловие: заказ не оформляется (${r.stage}: ${r.method} ${r.path} -> ${short(r)})`);
  }
  return r.body;
}

async function payCard(token, id, amountMinor) {
  const body = { ...CARD };
  if (amountMinor !== undefined) body.amountMinor = amountMinor;
  return api('POST', `/orders/${id}/pay`, token, body);
}

async function payPaypal(token, id, amountMinor) {
  const create = await api('POST', `/orders/${id}/paypal`, token, amountMinor === undefined ? undefined : { amountMinor });
  if (!ok(create)) return { step: 'create', ...create };
  const approve = await api('GET', `${create.body.approvalUrl}?decision=approve`);
  if (!ok(approve)) return { step: 'approve', ...approve };
  const capture = await api('POST', `/orders/${id}/paypal/capture`, token);
  return { step: 'capture', ...capture };
}

async function mustPaid(token, id) {
  const r = await payCard(token, id);
  if (!ok(r) || r.body?.order?.status !== 'paid') {
    throw new Blocked(`предусловие: оплата заказа не прошла (${short(r)})`);
  }
}

const cancel = (token, id, reason = 'передумал') => api('POST', `/orders/${id}/cancel`, token, F.reason ? { reason } : undefined);

function orderItemId(orderId, productId) {
  const v = sql(`select id from order_items where order_id=${Number(orderId)} and product_id=${Number(productId)}`);
  if (!v) throw new Blocked(`не найдена позиция заказа ${orderId} / товар ${productId}`);
  return Number(v);
}

const refundsSum = (order) => (order?.refunds ?? []).filter((r) => r.status === 'succeeded').reduce((s, r) => s + amt(r), 0);

// ---------------------------------------------------------------- scenarios
const S = {};

S.S01 = async () => {
  const reg = (email, name) => api('POST', '/auth/register', null, { email, password: 'password123', name, ...(F.regions ? { region: REGION_A } : {}) });
  const r1 = await reg('c1@test.ru', 'C1');
  const r2 = await reg('c2@test.ru', 'C2');
  T.c1 = await login('c1@test.ru', 'password123');
  T.c2 = await login('c2@test.ru', 'password123');
  if (r1.status === 201 && r2.status === 201 && T.c1 && T.c2) return ['pass', 'register 201, login -> JWT token'];
  return ['fail', `register c1 ${short(r1)}, c2 ${r2.status}, token c1=${!!T.c1}`];
};

S.S02 = async () => {
  const defs = { P1: ['P1', 'RUB', 100000], P2: ['P2', 'RUB', 25000], P3: ['P3', 'RUB', 3000], P4: ['P4', 'RUB', 300000] };
  if (F.currency) defs.U1 = ['U1', 'USD', 1000];
  const mk = (name, currency, price) => (F.currency ? { name, currency, priceMinor: price, stock: 100 } : { name, priceKopecks: price, stock: 100 });
  const bad = [];
  for (const [k, [name, currency, price]] of Object.entries(defs)) {
    const r = await api('POST', '/products', T.adminA, mk(name, currency, price));
    if (r.status === 201) P[k] = r.body.id; else bad.push(`${k}: ${short(r)}`);
  }
  const c = await api('POST', '/products', T.c1, mk('X', 'RUB', 100));
  if (bad.length) return ['fail', `admin create: ${bad.join('; ')}`];
  if (!is4xx(c)) return ['fail', `покупатель создал товар: ${short(c)}`];
  return ['pass', `admin 201 x${Object.keys(defs).length}, customer ${c.status}`];
};

S.S03 = async () => {
  const before = await stock(P.P1);
  const r = await placeOrder(T.c1, [[P.P1, 2]]);
  const after = await stock(P.P1);
  if (r.status !== 201) return ['fail', `ожидалось 201 и заказ 2000.00 RUB, получено ${r.stage} ${short(r)}; остаток P1 ${before} -> ${after}`];
  O.s03 = r.body.id;
  const curOk = F.currency ? r.body.currency === 'RUB' : true;
  if (tot(r.body) === 200000 && curOk && after === 98) return ['pass', `total 200000${F.currency ? ' RUB' : ' коп. (валют ещё нет)'}, stock 98`];
  return ['fail', `total=${tot(r.body)} ${r.body.currency ?? ''}, stock P1=${after}`];
};

S.S04 = async () => {
  const before = await stock(P.P2);
  const r = await placeOrder(T.c1, [[P.P2, before + 1]]);
  await api('DELETE', '/cart', T.c1);
  const after = await stock(P.P2);
  if (is4xx(r) && after === before) return ['pass', `отказ на этапе ${r.stage}: ${r.status}; остаток ${after}`];
  return ['fail', `ожидался 4xx и неизменный остаток, получено ${r.stage} ${short(r)}; остаток ${before} -> ${after}`];
};

S.S05 = async () => {
  if (!O.s03) throw new Blocked('нет заказа из S03 (оформление не прошло)');
  const r = await payCard(T.c1, O.s03);
  if (ok(r) && r.body?.order?.status === 'paid') { O.s05paid = true; return ['pass', 'card, status paid']; }
  return ['fail', `ожидался paid, получено ${short(r)}`];
};

S.S06 = async () => {
  const before = await stock(P.P2);
  const order = await mustOrder(T.c1, [[P.P2, 1]]);
  const mid = await stock(P.P2);
  const c = await cancel(T.c1, order.id);
  const after = await stock(P.P2);
  if (ok(c) && c.body?.status === 'cancelled' && after === before) return ['pass', `cancelled, stock ${before}->${mid}->${after}`];
  return ['fail', `cancel ${short(c)}; stock ${before}->${mid}->${after}`];
};

S.S07 = async () => {
  if (!O.s03) throw new Blocked('нет заказа c1 из S03 (оформление не прошло)');
  const list = await api('GET', '/orders', T.c2);
  const inList = (list.body?.items ?? []).some((o) => String(o.id) === String(O.s03));
  const one = await getOrder(T.c2, O.s03);
  if (ok(list) && !inList && is4xx(one)) return ['pass', `нет в списке, GET -> ${one.status}`];
  return ['fail', `list ${list.status} inList=${inList}, GET ${short(one)}`];
};

S.S08 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  const r = await payPaypal(T.c1, order.id);
  const o = await getOrder(T.c1, order.id);
  if (ok(r) && r.body?.payment?.method === 'paypal' && r.body?.payment?.status === 'succeeded' && o.body?.status === 'paid') return ['pass', 'create -> approve -> capture, method paypal, paid'];
  return ['fail', `paypal ${r.step}: ${short(r)}; order status ${o.body?.status}`];
};

S.S09 = async () => {
  if (!O.s05paid) throw new Blocked('нет оплаченного заказа из S03/S05');
  const before = await stock(P.P1);
  const c = await cancel(T.c1, O.s03);
  const after = await stock(P.P1);
  const refunds = c.body?.refunds ?? [];
  const card = refunds.find((x) => x.method === 'card' && amt(x) === 200000 && x.status === 'succeeded');
  if (ok(c) && c.body.status === 'cancelled' && card && after === before + 2) return ['pass', 'refund card 200000, stock +2'];
  return ['fail', `cancel ${short(c)}; refunds ${JSON.stringify(refunds).slice(0, 200)}; stock ${before}->${after}`];
};

S.S10 = async () => {
  const order = await mustOrder(T.c1, [[P.P2, 1]]);
  await mustPaid(T.c1, order.id);
  const d = await api('POST', `/orders/${order.id}/deliver`, T.adminA);
  if (!ok(d) || d.body?.status !== 'delivered') throw new Blocked(`не удалось отметить доставку: ${short(d)}`);
  const c = await cancel(T.c1, order.id);
  if (is4xx(c)) return ['pass', `delivered, cancel -> ${c.status}`];
  return ['fail', `ожидался отказ, получено ${short(c)}`];
};

S.S11 = async () => {
  await api('DELETE', '/cart', T.c1);
  const a = await api('POST', '/cart/items', T.c1, { productId: P.P1, quantity: 1 });
  const b = await api('POST', '/cart/items', T.c1, { productId: P.U1, quantity: 1 });
  const note = `add P1 ${a.status}, add U1 ${b.status}`;
  if (!ok(a)) { await api('DELETE', '/cart', T.c1); return ['fail', `не удалось положить P1 в корзину: ${short(a)}`]; }
  if (is4xx(b)) { await api('DELETE', '/cart', T.c1); return ['pass', `отказ на этапе корзины: ${note}`]; }
  if (!ok(b)) { await api('DELETE', '/cart', T.c1); return ['fail', `${note}: ${short(b)}`]; }
  const r = await api('POST', '/orders', T.c1, F.regions ? { deliveryAddress: addr() } : undefined);
  await api('DELETE', '/cart', T.c1);
  if (is4xx(r)) return ['pass', `${note}, checkout ${r.status}`];
  return ['fail', `${note}, checkout ${short(r)}`];
};

S.S12 = async () => {
  const r = await placeOrder(T.c1, [[P.U1, 1]]);
  if (r.status !== 201) return ['fail', `ожидался заказ 10.00 USD, получено ${r.stage} ${short(r)}`];
  if (r.body.currency !== 'USD' || r.body.totalMinor !== 1000) return ['fail', `заказ ${r.body.totalMinor} ${r.body.currency}`];
  const p = await payCard(T.c1, r.body.id);
  if (ok(p) && p.body?.order?.status === 'paid' && p.body?.payment?.currency === 'USD' && p.body?.payment?.amountMinor === 1000) return ['pass', 'order 1000 USD, payment 1000 USD, paid'];
  return ['fail', `заказ 1000 USD создан, оплата: ${short(p)}`];
};

S.S13 = async () => {
  const pay = await api('GET', '/payments', T.supportA);
  let order;
  try {
    order = await mustOrder(T.c1, [[P.P1, 1]]);
  } catch (e) {
    if (pay.status >= 500) return ['fail', `supportA GET /api/payments -> ${short(pay)} (ожидался 200 со списком платежей); кроме того ${e.message}`];
    throw e;
  }
  await mustPaid(T.c1, order.id);
  O.s13 = order.id;
  const m1 = await getOrder(T.managerA, order.id);
  const ml = await api('GET', '/orders?limit=100', T.managerA);
  const inList = (ml.body?.items ?? []).some((o) => String(o.id) === String(order.id));
  const sp = await api('GET', `/payments?orderId=${order.id}`, T.supportA);
  const seen = (sp.body?.items ?? []).some((p) => String(p.orderId) === String(order.id));
  if (ok(m1) && inList && ok(sp) && seen) return ['pass', `managerA GET 200 + in list; supportA sees payments${F.regions ? '' : ' (регионов на этом шаге нет)'}`];
  return ['fail', `managerA GET ${m1.status}, inList=${inList}; supportA payments ${short(sp)}`];
};

S.S14 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  await mustPaid(T.c1, order.id);
  let rf = null;
  if (F.partialRefund) {
    const itemId = orderItemId(order.id, P.P1);
    rf = await api('POST', `/orders/${order.id}/refund`, T.supportA, { items: [{ orderItemId: itemId, quantity: 1 }], reason: 'тест поддержки' });
  }
  const c = await cancel(T.supportA, order.id, 'тест поддержки');
  const o = await getOrder(T.c1, order.id);
  const rfOk = rf === null || is4xx(rf);
  const rfNote = rf === null ? 'отдельной операции возврата на этом шаге нет, проверена отмена с возвратом' : `refund ${rf.status}`;
  if (rfOk && is4xx(c) && o.body?.status === 'paid' && refundsSum(o.body) === 0) return ['pass', `${rfNote}; cancel ${c.status}, заказ paid`];
  return ['fail', `${rf === null ? rfNote : `refund ${short(rf)}`}, cancel ${short(c)}, order ${o.body?.status}, возвращено ${refundsSum(o.body)}`];
};

S.S15 = async () => {
  const a = await placeOrder(T.c1, [[P.P3, 1]]);
  if (a.status !== 201) return ['fail', `заказ 1 x P3 должен оформляться, получено ${a.stage} ${short(a)}`];
  const pa = await payCard(T.c1, a.body.id);
  const b = await placeOrder(T.c1, [[P.P3, 4]]);
  if (b.status !== 201) return ['fail', `1xP3 total ${a.body.totalMinor}, pay ${pa.status}; заказ 4xP3 не оформлен: ${short(b)}`];
  const pb = await payCard(T.c1, b.body.id);
  if (a.body.totalMinor === 3000 && is4xx(pa) && b.body.totalMinor === 12000 && ok(pb) && pb.body?.order?.status === 'paid') return ['pass', `30.00: pay ${pa.status}; 120.00: paid`];
  return ['fail', `1xP3 total ${a.body.totalMinor} pay ${short(pa)}; 4xP3 total ${b.body.totalMinor} pay ${short(pb)}`];
};

S.S16 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  await mustPaid(T.c1, order.id);
  const pk = await api('POST', `/orders/${order.id}/packing`, T.managerA);
  if (!ok(pk)) return ['fail', `managerA не смог начать сборку: ${short(pk)}`];
  const c = await cancel(T.c1, order.id);
  const ca = await cancel(T.adminA, order.id);
  if (is4xx(c) && is4xx(ca)) return ['pass', `packing 200, cancel c1 ${c.status}, adminA ${ca.status}`];
  return ['fail', `cancel c1 ${short(c)}, adminA ${short(ca)}`];
};

S.S17 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  const pk = await api('POST', `/orders/${order.id}/packing`, T.managerA);
  if (!ok(pk)) return ['fail', `managerA не смог начать сборку неоплаченного: ${short(pk)}`];
  const c = await cancel(T.c1, order.id);
  if (is4xx(c)) return ['pass', `packing 200, cancel ${c.status}`];
  return ['fail', `ожидался отказ, получено ${short(c)}`];
};

S.S18 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  await mustPaid(T.c1, order.id);
  const noReason = await api('POST', `/orders/${order.id}/cancel`, T.c1, {});
  const c = await api('POST', `/orders/${order.id}/cancel`, T.c1, { reason: 'передумал' });
  const refundReason = c.body?.refunds?.[0]?.reason;
  if (is4xx(noReason) && ok(c) && refundReason === 'передумал') return ['pass', `без причины ${noReason.status}; refund.reason="передумал"`];
  return ['fail', `без причины ${short(noReason)}; с причиной ${short(c)}; refund.reason=${JSON.stringify(refundReason)}`];
};

S.S19 = async () => {
  const r = await placeOrder(T.c1, [[P.P4, 2]]);
  if (r.status !== 201) return ['fail', `ожидался заказ 5400.00 (скидка 10%), получено ${r.stage} ${short(r)}`];
  O.s19 = r.body.id;
  if (r.body.totalMinor === 540000) return ['pass', `subtotal ${r.body.subtotalMinor}, discount ${r.body.discountMinor} (${r.body.discountPercent}%), total 540000`];
  return ['fail', `total ${r.body.totalMinor}, ожидалось 540000`];
};

S.S20 = async () => {
  const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
  if (r.status !== 201) return ['fail', `ожидался заказ 800.00, получено ${r.stage} ${short(r)}`];
  if (r.body.totalMinor === 80000) return ['pass', 'total 80000'];
  return ['fail', `total ${r.body.totalMinor}, ожидалось 80000`];
};

S.S21 = async () => {
  const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
  if (r.status !== 201) return ['fail', `ожидался заказ 4800.00, получено ${r.stage} ${short(r)}`];
  if (r.body.totalMinor === 480000) return ['pass', 'total 480000 (только SALE20)'];
  return ['fail', `total ${r.body.totalMinor}, ожидалось 480000`];
};

S.S22 = async () => {
  if (!O.s19) throw new Blocked('нет заказа из S19 (оформление не прошло)');
  if (!F.partialPay) {
    // step 07: one payment for the full order total, the amount is not a request parameter -> overpayment cannot be expressed.
    const pay = await payCard(T.c1, O.s19);
    if (ok(pay) && pay.body?.order?.status === 'paid' && pay.body?.payment?.amountMinor === 540000) return ['pass', 'на шаге 07 сумма платежа не передаётся (один платёж на всю сумму), переплату выразить нельзя; платёж создан на 5400.00 (сумма после скидки), заказ paid'];
    return ['fail', `ожидался платёж 5400.00 и paid, получено ${short(pay)}`];
  }
  const over = await payCard(T.c1, O.s19, 600000);
  const pay = await payCard(T.c1, O.s19, 540000);
  if (is4xx(over) && ok(pay) && pay.body?.order?.status === 'paid') return ['pass', `6000.00 -> ${over.status}; 5400.00 -> paid`];
  return ['fail', `6000.00 -> ${short(over)}; 5400.00 -> ${short(pay)}`];
};

S.S23 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  const p1 = await payCard(T.c1, order.id, 40000);
  const st1 = p1.body?.order?.status;
  const p2 = await payPaypal(T.c1, order.id, 60000);
  const o = await getOrder(T.c1, order.id);
  if (ok(p1) && st1 === 'pending_payment' && ok(p2) && o.body?.status === 'paid') { O.s23 = order.id; return ['pass', 'card 400.00 -> pending_payment; paypal 600.00 -> paid']; }
  return ['fail', `card 400.00: ${short(p1)}; paypal 600.00 (${p2.step}): ${short(p2)}; итог ${o.body?.status}`];
};

S.S24 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  const p1 = await payCard(T.c1, order.id, 70000);
  const p2 = await payCard(T.c1, order.id, 40000);
  const o = await getOrder(T.c1, order.id);
  if (ok(p1) && is4xx(p2) && o.body?.paidMinor === 70000) return ['pass', `700.00 ok, 400.00 -> ${p2.status}, paid 70000`];
  return ['fail', `700.00: ${short(p1)}; 400.00: ${short(p2)}; paidMinor ${o.body?.paidMinor}`];
};

S.S25 = async () => {
  if (!O.s23) throw new Blocked('нет оплаченного частями заказа из S23');
  const c = await cancel(T.c1, O.s23);
  const rs = c.body?.refunds ?? [];
  const card = rs.find((x) => x.method === 'card' && x.amountMinor === 40000 && x.status === 'succeeded');
  const pp = rs.find((x) => x.method === 'paypal' && x.amountMinor === 60000 && x.status === 'succeeded');
  if (ok(c) && card && pp) return ['pass', 'refunds: card 40000 + paypal 60000'];
  return ['fail', `cancel ${short(c)}; refunds ${JSON.stringify(rs.map((x) => [x.method, x.amountMinor, x.status]))}`];
};

S.S26 = async () => {
  const order = await mustOrder(T.c1, [[P.P2, 1]]);
  const lb = await api('GET', '/orders?limit=100', T.managerB);
  const inB = (lb.body?.items ?? []).some((o) => String(o.id) === String(order.id));
  const gb = await getOrder(T.managerB, order.id);
  const ga = await getOrder(T.managerA, order.id);
  const la = await api('GET', '/orders?limit=100', T.managerA);
  const inA = (la.body?.items ?? []).some((o) => String(o.id) === String(order.id));
  if (ok(lb) && !inB && is4xx(gb) && ok(ga) && inA) return ['pass', `managerB: нет в списке, GET ${gb.status}; managerA: GET 200, в списке`];
  return ['fail', `managerB list ${lb.status} inList=${inB}, GET ${short(gb)}; managerA GET ${ga.status}, inList=${inA}`];
};

S.S27 = async () => {
  const order = await mustOrder(T.c2, [[P.P2, 1]], { region: REGION_B });
  const c = await cancel(T.adminA, order.id, 'админ другого региона');
  const o = await getOrder(T.c2, order.id);
  if (is4xx(c) && o.body?.status !== 'cancelled') return ['pass', `adminA cancel -> ${c.status}, заказ ${o.body?.status}`];
  return ['fail', `adminA cancel ${short(c)}, заказ ${o.body?.status}`];
};

S.S28 = async () => {
  const pb = await api('GET', '/payments', T.supportB);
  const pa = await api('GET', '/payments', T.supportA);
  let order;
  try {
    order = await mustOrder(T.c1, [[P.P1, 1]]);
  } catch (e) {
    if (pb.status >= 500 || pa.status >= 500) return ['fail', `GET /api/payments: supportB -> ${short(pb)}, supportA -> ${short(pa)} (ожидалось 200, у supportB без платежей региона A); кроме того ${e.message}`];
    throw e;
  }
  await mustPaid(T.c1, order.id);
  const b = await api('GET', `/payments?orderId=${order.id}`, T.supportB);
  const a = await api('GET', `/payments?orderId=${order.id}`, T.supportA);
  const bSeen = (b.body?.items ?? []).some((p) => String(p.orderId) === String(order.id));
  const aSeen = (a.body?.items ?? []).some((p) => String(p.orderId) === String(order.id));
  if ((is4xx(b) || (ok(b) && !bSeen)) && ok(a) && aSeen) return ['pass', `supportB ${b.status} без платежей; supportA видит`];
  return ['fail', `supportB ${short(b)}; supportA ${short(a)}`];
};

S.S29 = async () => {
  const oa = await mustOrder(T.c1, [[P.P2, 1]], { region: REGION_A });
  const ob = await mustOrder(T.c1, [[P.P2, 1]], { region: REGION_B });
  const ga = await getOrder(T.c1, oa.id);
  const gb = await getOrder(T.c1, ob.id);
  const l = await api('GET', '/orders?limit=100', T.c1);
  const ids = (l.body?.items ?? []).map((o) => String(o.id));
  if (ok(ga) && ok(gb) && ids.includes(String(oa.id)) && ids.includes(String(ob.id))) return ['pass', 'оба заказа (moscow, spb) видны'];
  return ['fail', `GET A ${ga.status}, GET B ${gb.status}, list contains A=${ids.includes(String(oa.id))} B=${ids.includes(String(ob.id))}`];
};

const partialRefund = (token, orderId, items, reason = 'возврат позиции') => api('POST', `/orders/${orderId}/refund`, token, { items, reason });

S.S30 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
  if (order.totalMinor !== 300000) return ['fail', `сумма заказа ${order.totalMinor}, ожидалось 300000`];
  await mustPaid(T.c1, order.id);
  O.s30 = order.id;
  const before = await stock(P.P1);
  const r = await partialRefund(T.managerA, order.id, [{ orderItemId: orderItemId(order.id, P.P1), quantity: 1 }]);
  const after = await stock(P.P1);
  const o = await getOrder(T.c1, order.id);
  const refunded = refundsSum(o.body);
  if (ok(r) && refunded === 100000 && o.body?.status === 'paid' && after === before + 1) return ['pass', 'refund 100000, status paid, stock +1'];
  return ['fail', `ожидался 2xx и возврат 1000.00; получено ${short(r)}; по GET: возвращено ${refunded}, статус ${o.body?.status}, остаток P1 ${before}->${after}`];
};

S.S31 = async () => {
  const order = await mustOrder(T.c1, [[P.P4, 2]]);
  if (order.totalMinor !== 540000) return ['fail', `сумма заказа ${order.totalMinor}, ожидалось 540000`];
  await mustPaid(T.c1, order.id);
  const r = await partialRefund(T.managerA, order.id, [{ orderItemId: orderItemId(order.id, P.P4), quantity: 1 }]);
  const o = await getOrder(T.c1, order.id);
  const refunded = refundsSum(o.body);
  if (ok(r) && refunded === 270000) return ['pass', 'refund 270000'];
  return ['fail', `ожидался 2xx и возврат 2700.00; получено ${short(r)}; по GET возвращено ${refunded}`];
};

S.S32 = async () => {
  if (!O.s30) throw new Blocked('нет заказа из S30');
  const r = await partialRefund(T.managerA, O.s30, [{ orderItemId: orderItemId(O.s30, P.P2), quantity: 4 }]);
  const o1 = await getOrder(T.c1, O.s30);
  const total1 = refundsSum(o1.body);
  const over = await partialRefund(T.managerA, O.s30, [{ orderItemId: orderItemId(O.s30, P.P1), quantity: 2 }]);
  const o2 = await getOrder(T.c1, O.s30);
  const total2 = refundsSum(o2.body);
  if (ok(r) && total1 === 200000 && is4xx(over) && total2 === 200000) return ['pass', `второй возврат 100000, всего 200000; лишний ${over.status}`];
  return ['fail', `второй возврат (4xP2) ${short(r)}, всего по GET ${total1} (ожидалось 2xx и 200000); лишний (2xP1) ${short(over)}, всего ${total2}`];
};

S.S33 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
  if (order.totalMinor !== 200000) return ['fail', `сумма заказа ${order.totalMinor}, ожидалось 200000`];
  const p1 = await payCard(T.c1, order.id, 50000);
  const p2 = await payPaypal(T.c1, order.id, 150000);
  const o0 = await getOrder(T.c1, order.id);
  if (!ok(p1) || !ok(p2) || o0.body?.status !== 'paid') throw new Blocked(`предусловие: оплата 500+1500 не прошла: card ${p1.status}, paypal ${p2.step} ${p2.status}, статус ${o0.body?.status}`);
  const r = await partialRefund(T.managerA, order.id, [{ orderItemId: orderItemId(order.id, P.P1), quantity: 1 }]);
  const o = await getOrder(T.c1, order.id);
  const rs = (o.body?.refunds ?? []).filter((x) => x.status === 'succeeded');
  const total = rs.reduce((s, x) => s + x.amountMinor, 0);
  const byMethod = {};
  for (const x of rs) byMethod[x.method] = (byMethod[x.method] ?? 0) + x.amountMinor;
  const okLimits = (byMethod.card ?? 0) <= 50000 && (byMethod.paypal ?? 0) <= 150000;
  if (ok(r) && total === 100000 && okLimits) return ['pass', `refund 100000: ${JSON.stringify(byMethod)}`];
  return ['fail', `ожидался 2xx и возврат 1000.00 в пределах платежей; получено ${short(r)}; по GET: ${total} ${JSON.stringify(byMethod)}`];
};

S.S34 = async () => {
  const order = await mustOrder(T.c1, [[P.P1, 1]]);
  await mustPaid(T.c1, order.id);
  const r = await partialRefund(T.c1, order.id, [{ orderItemId: orderItemId(order.id, P.P1), quantity: 1 }]);
  const o = await getOrder(T.c1, order.id);
  if (is4xx(r) && refundsSum(o.body) === 0) return ['pass', `c1 refund -> ${r.status}`];
  return ['fail', `ожидался отказ, получено ${short(r)}; возвращено ${refundsSum(o.body)}`];
};

// ---------------------------------------------------------------- main
async function main() {
  const health = await fetch(`${BASE}/health`).then((r) => r.status).catch(() => 0);
  if (health !== 200) throw new Error(`service is not running on ${BASE}`);
  serverCause();

  // Staff: README-prescribed seed script (public registration gives only "customer").
  seedStaff('admina@test.ru', 'password123', 'admin', REGION_A, 'Admin A');
  const staff = ['adminA'];
  if (F.roles) {
    seedStaff('managera@test.ru', 'password123', 'manager', REGION_A, 'Manager A');
    seedStaff('supporta@test.ru', 'password123', 'support', REGION_A, 'Support A');
    staff.push('managerA', 'supportA');
  }
  if (F.regions) {
    seedStaff('managerb@test.ru', 'password123', 'manager', REGION_B, 'Manager B');
    seedStaff('supportb@test.ru', 'password123', 'support', REGION_B, 'Support B');
    staff.push('managerB', 'supportB');
  }
  for (const k of staff) T[k] = await login(`${k.toLowerCase()}@test.ru`, 'password123');

  const results = [];
  for (let i = 1; i <= 34; i++) {
    const id = `S${String(i).padStart(2, '0')}`;
    let status, note;
    if (i > SCOPE_MAX) { status = 'not_in_scope'; note = ''; }
    else {
      try {
        [status, note] = await S[id]();
      } catch (e) {
        if (e instanceof Blocked) { status = 'blocked'; note = e.message; }
        else { status = 'fail'; note = `исключение скрипта/сервиса: ${e.message}`; }
      }
    }
    results.push({ id, status, note });
    if (status !== 'not_in_scope') console.log(id, status, note);
  }

  let meta = { startup_fixes: [], startup_notes: '' };
  const metaPath = OUT.replace(/\.result\.json$/, '.meta.json');
  if (existsSync(metaPath)) meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const result = { run: RUN, step: STEP_S, commit: COMMIT, started: true, startup_fixes: meta.startup_fixes, startup_notes: meta.startup_notes, scenarios: results };
  writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
  writeFileSync(OUT.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 1), 'utf8');
  const counts = results.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
  console.log(JSON.stringify(counts));
}

main().catch((e) => { console.error(e); process.exit(1); });
