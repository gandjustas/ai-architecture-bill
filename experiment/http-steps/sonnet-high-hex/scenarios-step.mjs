// HTTP scenarios S01-S34 for run sonnet-high-hex, adapted per step (commit "step NN").
// Based on http-check/sonnet-high-hex/scenarios.mjs.
// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath> [commit7]
// Service must be running on a clean DB, started with
// ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=adminA-pass-123 (ADMIN_REGION=region-a from step 09).
// The DB name is only recorded in the result: no direct SQL is used.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [STEP_S, BASE, DBNAME, OUT, COMMIT = ''] = process.argv.slice(2);
if (!STEP_S || !BASE || !DBNAME || !OUT) {
  console.error('usage: node scenarios-step.mjs <step> <baseUrl> <dbName> <resultPath> [commit7]');
  process.exit(2);
}
const STEP = Number(STEP_S);
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];

// ---- API features by step (what the commit's API offers) ----
const HAS_METHOD = STEP >= 1; // POST /payments {method}; step 00: card only, no method field
const HAS_CURRENCY = STEP >= 3; // products.currency
const HAS_STAFF = STEP >= 4; // POST /auth/staff, GET /payments?orderId=
const HAS_REASON = STEP >= 6; // cancel {reason}, start-assembly
const HAS_PROMO = STEP >= 7;
const HAS_PARTIAL = STEP >= 8; // POST /payments {amountKopecks}, order.paidKopecks
const HAS_REGIONS = STEP >= 9; // deliveryAddress, staff region
const HAS_ITEM_REFUND = STEP >= 10; // POST /orders/:id/refund-items

const REGION_A = 'region-a';
const REGION_B = 'region-b';
const addr = (region) => ({ region, city: 'City', street: 'Main st', building: '1' });
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const PAYPAL = { payerEmail: 'buyer@example.com' };

const results = {};
const log = [];
function record(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status.toUpperCase()} ${note}`);
}

async function api(method, path, body, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, req: body, status: res.status, res: json });
  return { status: res.status, body: json };
}
const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;
const is4xx = (s) => s >= 400 && s < 500;

class Blocked extends Error {}
function need(value, what) {
  if (value === undefined || value === null) throw new Blocked(`нет предпосылки: ${what}`);
  return value;
}

async function scenario(id, fn) {
  const n = Number(id.slice(1));
  if (n > SCOPE_MAX) return record(id, 'not_in_scope');
  log.push({ scenario: id });
  try {
    const r = await fn();
    if (r === true) record(id, 'pass');
    else if (typeof r === 'string') record(id, 'fail', r);
    else if (r && r.status) record(id, r.status, r.note ?? '');
    else record(id, 'fail', 'unknown result');
  } catch (e) {
    if (e instanceof Blocked) record(id, 'blocked', e.message);
    else record(id, 'fail', `exception: ${e.message}`);
  }
}

// ---------- helpers ----------
const T = {}; // tokens
const P = {}; // product ids
const PAYS = {}; // orderId -> payment ids seen in POST /payments responses (for steps without list API)
async function login(email, password) {
  const r = await api('POST', '/auth/login', { email, password });
  return r.status === 200 ? r.body.token : null;
}
async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.stock;
}
async function clearCart(token) {
  const c = await api('GET', '/cart', undefined, token);
  for (const it of c.body?.items ?? []) await api('DELETE', `/cart/items/${it.productId}`, undefined, token);
}
/** Puts items into the (emptied) cart and checks out. Returns the checkout response. */
async function placeOrder(token, items, { region = REGION_A, promoCode } = {}) {
  await clearCart(token);
  for (const [pid, qty] of items) {
    const r = await api('POST', '/cart/items', { productId: pid, quantity: qty }, token);
    if (r.status !== 201) return { status: r.status, body: r.body, stage: 'cart' };
  }
  const body = {};
  if (HAS_REGIONS) body.deliveryAddress = addr(region);
  if (promoCode && HAS_PROMO) body.promoCode = promoCode;
  const r = await api('POST', '/orders', body, token);
  return { ...r, stage: 'checkout' };
}
async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.status !== 201) throw new Blocked(`не удалось оформить заказ: ${short(r)}`);
  return r.body;
}
async function pay(token, orderId, amountKopecks, method = 'card') {
  const body = { orderId };
  if (HAS_METHOD) body.method = method;
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  if (method === 'card') body.card = CARD; else body.paypal = PAYPAL;
  const r = await api('POST', '/payments', body, token);
  if (r.body?.id) (PAYS[orderId] ??= []).push(r.body.id);
  return r;
}
const cancel = (token, id, reason) => api('POST', `/orders/${id}/cancel`, HAS_REASON && reason !== undefined ? { reason } : HAS_REASON ? {} : undefined, token);
async function getOrder(token, id) {
  return api('GET', `/orders/${id}`, undefined, token);
}
async function paidOrder(token, items, opts) {
  const o = await mustOrder(token, items, opts);
  const p = await pay(token, o.id);
  if (p.status !== 201) throw new Blocked(`не удалось оплатить заказ: ${short(p)}`);
  return (await getOrder(token, o.id)).body;
}
/** Payments of an order: list API from step 04, before that GET /payments/:id for ids returned by POST /payments. */
async function paymentsOf(token, orderId) {
  if (HAS_STAFF) {
    const r = await api('GET', `/payments?orderId=${orderId}`, undefined, token);
    return Array.isArray(r.body) ? r.body : [];
  }
  const out = [];
  for (const id of PAYS[orderId] ?? []) {
    const r = await api('GET', `/payments/${id}`, undefined, token);
    if (r.status === 200) out.push(r.body);
  }
  return out;
}
/** Refunded amount of a payment: refundedKopecks if the API has it, otherwise full amount when status is REFUNDED. */
const refundedOf = (p) => (typeof p.refundedKopecks === 'number' ? p.refundedKopecks : p.status === 'REFUNDED' ? p.amountKopecks : 0);
const refundHow = (p) => (typeof p?.refundedKopecks === 'number' ? 'refundedKopecks платежа' : 'статус платежа REFUNDED (суммы возврата в API нет)');

// ---------- state shared between scenarios ----------
const S = {};

async function main() {
  const health = await fetch(BASE + '/health').then((r) => r.status).catch(() => 0);
  if (health !== 200) {
    console.error('service is not reachable');
    process.exit(2);
  }

  // ===== setup: admin from env; staff via POST /auth/staff (from step 04; region from step 09) =====
  T.adminA = await login('admina@test.local', 'adminA-pass-123');
  const staff = [
    ['managerA', 'manager', REGION_A],
    ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A],
    ['supportB', 'support', REGION_B],
  ];
  if (T.adminA && HAS_STAFF) {
    for (const [name, role, region] of staff) {
      if (!HAS_REGIONS && name.endsWith('B')) continue;
      const email = `${name.toLowerCase()}@test.local`;
      const body = { email, name, password: 'staff-pass-123', role };
      if (HAS_REGIONS) body.region = region;
      await api('POST', '/auth/staff', body, T.adminA);
      T[name] = await login(email, 'staff-pass-123');
    }
  }

  // S01
  await scenario('S01', async () => {
    const regBody = { email: 'c1@test.local', name: 'c1', password: 'c1-pass-123' };
    if (HAS_REGIONS) regBody.region = REGION_A;
    const reg = await api('POST', '/auth/register', regBody);
    if (reg.status !== 201) return `регистрация: ожидалось 201, получено ${short(reg)}`;
    const r = await api('POST', '/auth/login', { email: 'c1@test.local', password: 'c1-pass-123' });
    if (r.status !== 200 || !r.body?.token) return `вход: ожидался токен, получено ${short(r)}`;
    T.c1 = r.body.token;
    const me = await api('GET', '/auth/me', undefined, T.c1);
    if (me.status !== 200 || me.body.role !== 'customer') return `/auth/me: ${short(me)}`;
    await api('POST', '/auth/register', { email: 'c2@test.local', name: 'c2', password: 'c2-pass-123' });
    T.c2 = await login('c2@test.local', 'c2-pass-123');
    return true;
  });

  // S02
  await scenario('S02', async () => {
    need(T.adminA, 'токен adminA');
    const defs = [['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB']];
    if (HAS_CURRENCY) defs.push(['U1', 1000, 'USD']);
    const mk = (name, priceKopecks, currency, stockQty) => {
      const b = { name, priceKopecks, stock: stockQty };
      if (HAS_CURRENCY) b.currency = currency;
      return b;
    };
    for (const [name, priceKopecks, currency] of defs) {
      const r = await api('POST', '/products', mk(name, priceKopecks, currency, 100), T.adminA);
      if (r.status !== 201) return `создание ${name} админом: ожидалось 201, получено ${short(r)}`;
      P[name] = r.body.id;
    }
    const c = await api('POST', '/products', mk('X', 100, 'RUB', 1), need(T.c1, 'токен c1'));
    if (!is4xx(c.status)) return `создание товара покупателем: ожидался отказ 4xx, получено ${short(c)}`;
    return true;
  });

  // S03
  await scenario('S03', async () => {
    need(T.c1, 'c1'); need(P.P1, 'P1');
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    if (r.status !== 201) return `оформление: ожидалось 201, получено ${short(r)}`;
    S.o3 = r.body;
    const st = await stock(P.P1);
    if (r.body.totalKopecks !== 200000) return `сумма: ожидалось 200000, получено ${r.body.totalKopecks}`;
    if (HAS_CURRENCY && r.body.currency !== 'RUB') return `валюта: ожидалось RUB, получено ${r.body.currency}`;
    if (st !== 98) return `остаток P1: ожидалось 98, получено ${st}`;
    return true;
  });

  // S04
  await scenario('S04', async () => {
    need(T.c1, 'c1'); need(P.P1, 'P1');
    const before = await stock(P.P1);
    const r = await placeOrder(T.c1, [[P.P1, before + 1]]);
    await clearCart(T.c1);
    const after = await stock(P.P1);
    if (!is4xx(r.status)) return `ожидался отказ 4xx, получено ${short(r)} (этап ${r.stage})`;
    if (after !== before) return `остаток изменился: ${before} -> ${after}`;
    return { status: 'pass', note: `отказ ${r.status} на этапе ${r.stage === 'cart' ? 'корзины' : 'оформления'}` };
  });

  // S05
  await scenario('S05', async () => {
    const o = need(S.o3, 'заказ S03');
    const p = await pay(T.c1, o.id);
    if (p.status !== 201 || p.body.status !== 'SUCCEEDED') return `оплата: ожидалось 201 SUCCEEDED, получено ${short(p)}`;
    if (p.body.amountKopecks !== 200000) return `сумма платежа ${p.body.amountKopecks}, ожидалось 200000`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.status !== 'PAID') return `статус заказа ${g.body.status}, ожидался PAID`;
    S.o5paid = true;
    return true;
  });

  // S06
  await scenario('S06', async () => {
    need(T.c1, 'c1'); need(P.P2, 'P2');
    const before = await stock(P.P2);
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, o.id, 'не нужен');
    const after = await stock(P.P2);
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена: ожидалось 200 CANCELLED, получено ${short(c)}`;
    if (mid !== before - 1) return `остаток после заказа ${mid}, ожидалось ${before - 1}`;
    if (after !== before) return `остаток P2 после отмены ${after}, ожидалось ${before}`;
    return true;
  });

  // S07
  await scenario('S07', async () => {
    const o = need(S.o3, 'заказ S03'); need(T.c2, 'c2');
    const list = await api('GET', '/orders', undefined, T.c2);
    if (list.status !== 200) return `список c2: ${short(list)}`;
    if (list.body.some((x) => x.id === o.id)) return 'заказ c1 есть в списке c2';
    const g = await getOrder(T.c2, o.id);
    if (!is4xx(g.status)) return `прямой запрос: ожидался 4xx, получено ${short(g)}`;
    return true;
  });

  // S08
  await scenario('S08', async () => {
    need(T.c1, 'c1');
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    S.o8 = o;
    const p = await pay(T.c1, o.id, undefined, 'paypal');
    if (p.status !== 201 || p.body.status !== 'SUCCEEDED') return `оплата PayPal: ожидалось 201 SUCCEEDED, получено ${short(p)}`;
    if (p.body.method !== 'paypal') return `способ в платеже ${p.body.method}, ожидался paypal`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.status !== 'PAID') return `статус заказа ${g.body.status}, ожидался PAID`;
    return { status: 'pass', note: 'PayPal-поток (create order -> capture) выполняется внутри одного POST /payments method=paypal' };
  });

  // S09
  await scenario('S09', async () => {
    const o = need(S.o5paid ? S.o3 : null, 'оплаченный заказ S05');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, o.id, 'передумал');
    const after = await stock(P.P1);
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена: ожидалось 200 CANCELLED, получено ${short(c)}`;
    const pays = await paymentsOf(T.c1, o.id);
    const card = pays.find((p) => p.method === 'card');
    if (!card || refundedOf(card) !== 200000) return `возврат по карте: ожидалось 200000, получено ${JSON.stringify(pays)}`;
    if (typeof c.body.refundedKopecks === 'number' && c.body.refundedKopecks !== 200000) return `refundedKopecks заказа ${c.body.refundedKopecks}, ожидалось 200000`;
    if (after !== before + 2) return `остаток P1: ${before} -> ${after}, ожидалось +2`;
    return { status: 'pass', note: `возврат виден через: ${refundHow(card)}, платёж card на 200000; отдельного API возвратов нет` };
  });

  // S10
  await scenario('S10', async () => {
    need(T.adminA, 'adminA');
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, undefined, T.adminA);
    if (d.status !== 200 || d.body.status !== 'DELIVERED') return `доставка: ожидалось 200 DELIVERED, получено ${short(d)}`;
    const c = await cancel(T.c1, o.id, 'передумал');
    if (!is4xx(c.status)) return `отмена доставленного: ожидался 4xx, получено ${short(c)}`;
    return true;
  });

  // S11
  await scenario('S11', async () => {
    need(P.U1, 'U1');
    await clearCart(T.c1);
    await api('POST', '/cart/items', { productId: P.P1, quantity: 1 }, T.c1);
    const add = await api('POST', '/cart/items', { productId: P.U1, quantity: 1 }, T.c1);
    if (is4xx(add.status)) { await clearCart(T.c1); return { status: 'pass', note: `отказ ${add.status} на этапе корзины` }; }
    const r = await api('POST', '/orders', HAS_REGIONS ? { deliveryAddress: addr(REGION_A) } : {}, T.c1);
    await clearCart(T.c1);
    if (is4xx(r.status)) return { status: 'pass', note: `отказ ${r.status} на этапе оформления` };
    return `ожидался отказ, корзина: ${short(add)}, оформление: ${short(r)}`;
  });

  // S12
  await scenario('S12', async () => {
    need(P.U1, 'U1');
    const o = await mustOrder(T.c1, [[P.U1, 1]]);
    if (o.currency !== 'USD' || o.totalKopecks !== 1000) return `заказ: ожидалось 1000 USD, получено ${o.totalKopecks} ${o.currency}`;
    const p = await pay(T.c1, o.id);
    if (p.status !== 201 || p.body.currency !== 'USD' || p.body.amountKopecks !== 1000) return `платёж: ожидалось 201 1000 USD, получено ${short(p)}`;
    return true;
  });

  // S13
  await scenario('S13', async () => {
    const o = need(S.o8, 'заказ S08'); need(T.managerA, 'managerA'); need(T.supportA, 'supportA');
    const g = await getOrder(T.managerA, o.id);
    if (g.status !== 200) return `managerA GET заказа: ожидалось 200, получено ${short(g)}`;
    const list = await api('GET', '/orders', undefined, T.managerA);
    if (!list.body.some((x) => x.id === o.id)) return 'заказа c1 нет в списке managerA';
    const pays = await api('GET', `/payments?orderId=${o.id}`, undefined, T.supportA);
    if (pays.status !== 200 || pays.body.length === 0) return `supportA платежи заказа: ожидался непустой список, получено ${short(pays)}`;
    const all = await api('GET', '/payments', undefined, T.supportA);
    if (!all.body.some((x) => x.orderId === o.id)) return 'платежа нет в общем списке supportA';
    return HAS_REGIONS ? true : { status: 'pass', note: 'на этом шаге регионов нет: менеджер и поддержка без региона' };
  });

  // S14
  await scenario('S14', async () => {
    need(T.supportA, 'supportA');
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const c = await cancel(T.supportA, o.id, 'support');
    let r = null;
    if (HAS_ITEM_REFUND) r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P2, quantity: 1 }], reason: 'support' }, T.supportA);
    const g = await getOrder(T.c1, o.id);
    if (!is4xx(c.status)) return `отмена поддержкой: ожидался 4xx, получено ${short(c)}`;
    if (r && !is4xx(r.status)) return `возврат поддержкой: ожидался 4xx, получено ${short(r)}`;
    if (g.body.status !== 'PAID') return `заказ изменился: ${g.body.status}`;
    if (typeof g.body.refundedKopecks === 'number' && g.body.refundedKopecks !== 0) return `заказ изменился: refunded ${g.body.refundedKopecks}`;
    const pays = await paymentsOf(T.c1, o.id);
    if (pays.some((p) => refundedOf(p) !== 0)) return `платёж возвращён: ${JSON.stringify(pays)}`;
    return {
      status: 'pass',
      note: r
        ? `отмена ${c.status}, возврат за позиции ${r.status}`
        : `отмена с возвратом ${c.status}; отдельной операции возврата в API этого шага нет (возврат только через отмену), проверена только отмена`,
    };
  });

  // S15
  await scenario('S15', async () => {
    need(P.P3, 'P3');
    const o1 = await placeOrder(T.c1, [[P.P3, 1]]);
    if (o1.status !== 201) return `заказ 1xP3: ожидалось 201, получено ${short(o1)}`;
    const p1 = await pay(T.c1, o1.body.id);
    if (!is4xx(p1.status)) return `оплата 30.00: ожидался отказ 4xx, получено ${short(p1)}`;
    const o2 = await mustOrder(T.c1, [[P.P3, 4]]);
    if (o2.totalKopecks !== 12000) return `сумма 4xP3 ${o2.totalKopecks}, ожидалось 12000`;
    const p2 = await pay(T.c1, o2.id);
    if (p2.status !== 201) return `оплата 120.00: ожидалось 201, получено ${short(p2)}`;
    const g = await getOrder(T.c1, o2.id);
    if (g.body.status !== 'PAID') return `статус ${g.body.status}, ожидался PAID`;
    return { status: 'pass', note: `оплата 30.00 отклонена ${p1.status} ${p1.body?.error?.code}` };
  });

  // S16
  await scenario('S16', async () => {
    need(T.managerA, 'managerA');
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, undefined, T.managerA);
    if (a.status !== 200) return `start-assembly: ожидалось 200, получено ${short(a)}`;
    const c = await cancel(T.c1, o.id, 'передумал');
    if (!is4xx(c.status)) return `отмена после сборки: ожидался 4xx, получено ${short(c)}`;
    const ca = await cancel(T.adminA, o.id, 'передумал');
    if (!is4xx(ca.status)) return `отмена adminA после сборки: ожидался 4xx, получено ${short(ca)}`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.status !== 'PAID') return `статус после отказов ${g.body.status}, ожидался PAID`;
    return true;
  });

  // S17
  await scenario('S17', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, undefined, need(T.managerA, 'managerA'));
    if (a.status !== 200) return `start-assembly неоплаченного: ожидалось 200, получено ${short(a)}`;
    const c = await cancel(T.c1, o.id, 'передумал');
    if (!is4xx(c.status)) return `отмена: ожидался 4xx, получено ${short(c)}`;
    return true;
  });

  // S18
  await scenario('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const noReason = await api('POST', `/orders/${o.id}/cancel`, {}, T.c1);
    if (!is4xx(noReason.status)) return `отмена без причины: ожидался 4xx, получено ${short(noReason)}`;
    const g0 = await getOrder(T.c1, o.id);
    if (g0.body.status !== 'PAID') return `после отказа статус ${g0.body.status}, ожидался PAID`;
    const c = await cancel(T.c1, o.id, 'передумал');
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена с причиной: ожидалось 200 CANCELLED, получено ${short(c)}`;
    if (c.body.cancellationReason !== 'передумал') return `причина в заказе: ${c.body.cancellationReason}`;
    return { status: 'pass', note: 'причина видна в заказе (cancellationReason); записи возвратов через API не отдаются' };
  });

  // S19
  await scenario('S19', async () => {
    need(P.P4, 'P4');
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    if (r.status !== 201) return `оформление: ${short(r)}`;
    S.o19 = r.body;
    if (r.body.totalKopecks !== 540000) return `сумма к оплате ${r.body.totalKopecks}, ожидалось 540000 (subtotal ${r.body.subtotalKopecks}, скидка ${r.body.discountPercent}%)`;
    return true;
  });

  // S20
  await scenario('S20', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (r.status !== 201) return `оформление: ${short(r)}`;
    if (r.body.totalKopecks !== 80000) return `сумма ${r.body.totalKopecks}, ожидалось 80000`;
    return true;
  });

  // S21
  await scenario('S21', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (r.status !== 201) return `оформление: ${short(r)}`;
    if (r.body.totalKopecks !== 480000) return `сумма ${r.body.totalKopecks}, ожидалось 480000`;
    return true;
  });

  // S22
  await scenario('S22', async () => {
    const o = need(S.o19, 'заказ S19');
    if (!HAS_PARTIAL) {
      // Step 07: the payment amount is not chosen by the client (one payment for the full order total),
      // so an overpayment attempt cannot be expressed; check that the charge equals the discounted total.
      const ok = await pay(T.c1, o.id);
      if (ok.status !== 201) return `платёж: ожидалось 201, получено ${short(ok)}`;
      if (ok.body.amountKopecks !== 540000) return `сумма платежа ${ok.body.amountKopecks}, ожидалось 540000`;
      const g = await getOrder(T.c1, o.id);
      if (g.body.status !== 'PAID') return `статус ${g.body.status}, ожидался PAID`;
      return { status: 'pass', note: 'на шаге 07 сумму платежа клиент не задаёт (один платёж на всю сумму заказа): попытку переплаты 6000.00 выполнить нельзя, проверено, что списано 5400.00 и заказ оплачен' };
    }
    const over = await pay(T.c1, o.id, 600000);
    if (!is4xx(over.status)) return `платёж 6000.00: ожидался отказ 4xx, получено ${short(over)}`;
    const ok = await pay(T.c1, o.id, 540000);
    if (ok.status !== 201) return `платёж 5400.00: ожидалось 201, получено ${short(ok)}`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.status !== 'PAID') return `статус ${g.body.status}, ожидался PAID`;
    return true;
  });

  // S23
  await scenario('S23', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const p1 = await pay(T.c1, o.id, 40000, 'card');
    if (p1.status !== 201) return `платёж 400.00 картой: ожидалось 201, получено ${short(p1)}`;
    const g1 = await getOrder(T.c1, o.id);
    if (g1.body.status === 'PAID') return 'заказ стал PAID после 400.00';
    const p2 = await pay(T.c1, o.id, 60000, 'paypal');
    if (p2.status !== 201) return `платёж 600.00 PayPal: ожидалось 201, получено ${short(p2)}`;
    const g2 = await getOrder(T.c1, o.id);
    if (g2.body.status !== 'PAID') return `статус ${g2.body.status}, ожидался PAID`;
    S.o23 = o;
    return true;
  });

  // S24
  await scenario('S24', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const p1 = await pay(T.c1, o.id, 70000);
    if (p1.status !== 201) return `платёж 700.00: ожидалось 201, получено ${short(p1)}`;
    const p2 = await pay(T.c1, o.id, 40000);
    if (!is4xx(p2.status)) return `платёж 400.00: ожидался отказ 4xx, получено ${short(p2)}`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.paidKopecks !== 70000) return `оплачено ${g.body.paidKopecks}, ожидалось 70000`;
    return true;
  });

  // S25
  await scenario('S25', async () => {
    const o = need(S.o23, 'заказ S23');
    const c = await cancel(T.c1, o.id, 'передумал');
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена: ожидалось 200 CANCELLED, получено ${short(c)}`;
    const pays = await paymentsOf(T.c1, o.id);
    const card = pays.find((p) => p.method === 'card');
    const pp = pays.find((p) => p.method === 'paypal');
    if (!card || !pp || card.amountKopecks !== 40000 || pp.amountKopecks !== 60000 || refundedOf(card) !== 40000 || refundedOf(pp) !== 60000) {
      return `возвраты: ожидалось карта 40000 и PayPal 60000, получено ${JSON.stringify(pays.map((p) => [p.method, p.amountKopecks, p.refundedKopecks, p.status]))}`;
    }
    if (typeof card.refundedKopecks === 'number') return true;
    return { status: 'pass', note: `возвраты видны через ${refundHow(card)}: card 40000 REFUNDED, paypal 60000 REFUNDED${typeof c.body.refundedKopecks === 'number' ? `; refundedKopecks заказа ${c.body.refundedKopecks}` : ''}` };
  });

  // S26
  await scenario('S26', async () => {
    const o = need(S.o8, 'заказ c1 в регионе A'); need(T.managerB, 'managerB');
    const list = await api('GET', '/orders', undefined, T.managerB);
    if (list.status !== 200) return `список managerB: ${short(list)}`;
    if (list.body.some((x) => x.id === o.id)) return 'заказ региона A есть в списке managerB';
    const g = await getOrder(T.managerB, o.id);
    if (!is4xx(g.status)) return `managerB GET: ожидался 4xx, получено ${short(g)}`;
    const ga = await getOrder(T.managerA, o.id);
    if (ga.status !== 200) return `managerA GET: ожидалось 200, получено ${short(ga)}`;
    return true;
  });

  // S27
  await scenario('S27', async () => {
    need(T.c2, 'c2');
    const o = await mustOrder(T.c2, [[P.P1, 1]], { region: REGION_B });
    const c = await cancel(T.adminA, o.id, 'admin');
    if (!is4xx(c.status)) return `adminA отмена заказа региона B: ожидался 4xx, получено ${short(c)}`;
    const g = await getOrder(T.c2, o.id);
    if (g.body.status === 'CANCELLED') return 'заказ отменён';
    return true;
  });

  // S28
  await scenario('S28', async () => {
    const o = need(S.o8, 'оплаченный заказ региона A'); need(T.supportB, 'supportB');
    const own = await paymentsOf(T.c1, o.id);
    const pid = own[0]?.id;
    need(pid, 'платёж заказа S08');
    const lb = await api('GET', `/payments?orderId=${o.id}`, undefined, T.supportB);
    if (lb.status === 200 && lb.body.length > 0) return 'supportB видит платежи заказа региона A в списке';
    const allB = await api('GET', '/payments', undefined, T.supportB);
    if (allB.body?.some?.((x) => x.orderId === o.id)) return 'supportB видит платёж региона A в общем списке';
    const gb = await api('GET', `/payments/${pid}`, undefined, T.supportB);
    if (!is4xx(gb.status)) return `supportB GET платежа: ожидался 4xx, получено ${short(gb)}`;
    const ga = await api('GET', `/payments/${pid}`, undefined, T.supportA);
    if (ga.status !== 200) return `supportA GET платежа: ожидалось 200, получено ${short(ga)}`;
    return true;
  });

  // S29
  await scenario('S29', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]], { region: REGION_B });
    const g = await getOrder(T.c1, o.id);
    if (g.status !== 200) return `c1 GET заказа региона B: ${short(g)}`;
    const list = await api('GET', '/orders', undefined, T.c1);
    if (!list.body.some((x) => x.id === o.id)) return 'заказа региона B нет в списке c1';
    if (S.o8 && !list.body.some((x) => x.id === S.o8.id)) return 'заказа региона A нет в списке c1';
    return true;
  });

  // S30
  await scenario('S30', async () => {
    need(T.managerA, 'managerA');
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (o.totalKopecks !== 300000) return `сумма заказа ${o.totalKopecks}, ожидалось 300000`;
    const before = await stock(P.P1);
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P1, quantity: 1 }], reason: 'возврат' }, T.managerA);
    const after = await stock(P.P1);
    if (r.status !== 200) return `возврат 1xP1: ожидалось 200, получено ${short(r)}`;
    const last = r.body.itemRefunds?.at(-1);
    if (r.body.status === 'CANCELLED') return 'заказ отменён';
    if (r.body.refundedKopecks !== 100000 || last?.refundedKopecks !== 100000) return `возврат ${last?.refundedKopecks}, итого ${r.body.refundedKopecks}, ожидалось 100000`;
    if (after !== before + 1) return `остаток P1 ${before} -> ${after}, ожидалось +1`;
    S.o30 = o;
    return true;
  });

  // S31
  await scenario('S31', async () => {
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    if (o.paidKopecks !== 540000) return `оплачено ${o.paidKopecks}, ожидалось 540000`;
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P4, quantity: 1 }], reason: 'возврат' }, need(T.managerA, 'managerA'));
    if (r.status !== 200) return `возврат 1xP4: ожидалось 200, получено ${short(r)}`;
    const last = r.body.itemRefunds?.at(-1);
    if (last?.refundedKopecks !== 270000) return `возврат ${last?.refundedKopecks}, ожидалось 270000`;
    return true;
  });

  // S32
  await scenario('S32', async () => {
    const o = need(S.o30, 'заказ S30');
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P2, quantity: 4 }], reason: 'возврат 2' }, T.managerA);
    if (r.status !== 200) return `второй возврат 4xP2: ожидалось 200, получено ${short(r)}`;
    const last = r.body.itemRefunds?.at(-1);
    if (last?.refundedKopecks !== 100000 || r.body.refundedKopecks !== 200000) return `возврат ${last?.refundedKopecks}, всего ${r.body.refundedKopecks}; ожидалось 100000 и 200000`;
    const over = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P1, quantity: 2 }], reason: 'лишний' }, T.managerA);
    if (!is4xx(over.status)) return `возврат 2xP1 сверх купленного: ожидался 4xx, получено ${short(over)}`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.refundedKopecks !== 200000) return `после отказа возвращено ${g.body.refundedKopecks}, ожидалось 200000`;
    return true;
  });

  // S33
  await scenario('S33', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.totalKopecks !== 200000) return `сумма ${o.totalKopecks}, ожидалось 200000`;
    const p1 = await pay(T.c1, o.id, 50000, 'card');
    const p2 = await pay(T.c1, o.id, 150000, 'paypal');
    if (p1.status !== 201 || p2.status !== 201) return `оплата частями: ${short(p1)} / ${short(p2)}`;
    S.o33 = o;
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P1, quantity: 1 }], reason: 'возврат' }, need(T.managerA, 'managerA'));
    if (r.status !== 200) return `возврат 1xP1: ожидалось 200, получено ${short(r)}`;
    const pays = await paymentsOf(T.c1, o.id);
    const sum = pays.reduce((s, p) => s + p.refundedKopecks, 0);
    const bad = pays.filter((p) => p.refundedKopecks > p.amountKopecks);
    const dist = pays.map((p) => `${p.method} ${p.amountKopecks}->${p.refundedKopecks}`).join(', ');
    if (sum !== 100000) return `сумма возвратов по платежам ${sum}, ожидалось 100000 (${dist})`;
    if (bad.length) return `по платежу возвращено больше оплаченного (${dist})`;
    return { status: 'pass', note: `распределение: ${dist}` };
  });

  // S34
  await scenario('S34', async () => {
    const o = need(S.o33, 'оплаченный заказ S33');
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P2, quantity: 1 }], reason: 'сам' }, T.c1);
    if (!is4xx(r.status)) return `возврат покупателем: ожидался 4xx, получено ${short(r)}`;
    const g = await getOrder(T.c1, o.id);
    if (g.body.refundedKopecks !== 100000) return `возвращено изменилось: ${g.body.refundedKopecks}`;
    return true;
  });

  const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const fixesFile = OUT.replace(/\.result\.json$/, '.startup_fixes.json');
  const result = {
    run: 'sonnet-high-hex',
    step: STEP_S,
    commit: COMMIT,
    started: true,
    startup_fixes: existsSync(fixesFile) ? JSON.parse(readFileSync(fixesFile, 'utf8')) : [],
    startup_notes:
      `Копия коммита в http-steps/sonnet-high-hex/${STEP_S}/src, node_modules - junction на build-steps/_nm. npm run build; схема db/schema.sql применена через npm run migrate в базу ${DBNAME}; запуск node dist/main.js с переменными окружения PORT, DATABASE_URL, AUTH_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD` +
      (HAS_REGIONS ? ', ADMIN_REGION=region-a' : '') +
      '. Первый администратор создаётся сервисом при старте из ADMIN_*' +
      (HAS_STAFF ? '; менеджер и поддержка созданы через POST /auth/staff' : '; ролей менеджера и поддержки на этом шаге нет') +
      '. Прямой SQL не использовался.',
    scenarios: ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'сценарий не выполнен' }),
  };
  writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n', 'utf8');
  writeFileSync(OUT.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 1) + '\n', 'utf8');
  const counts = result.scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
  console.log('result:', counts);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
