// HTTP scenarios S01-S34 for run sonnet-high-hex.
// Usage: node scenarios.mjs  (service must be running on a clean DB at http://127.0.0.1:4112,
// started with ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=adminA-pass-123 ADMIN_REGION=region-a)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4112';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');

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
  log.push({ method, path, status: res.status });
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
  const body = { deliveryAddress: addr(region) };
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', body, token);
  return { ...r, stage: 'checkout' };
}
async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.status !== 201) throw new Blocked(`не удалось оформить заказ: ${short(r)}`);
  return r.body;
}
async function pay(token, orderId, amountKopecks, method = 'card') {
  const body = { orderId, method };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  if (method === 'card') body.card = CARD; else body.paypal = PAYPAL;
  return api('POST', '/payments', body, token);
}
async function getOrder(token, id) {
  return api('GET', `/orders/${id}`, undefined, token);
}
async function paidOrder(token, items, opts) {
  const o = await mustOrder(token, items, opts);
  const p = await pay(token, o.id);
  if (p.status !== 201) throw new Blocked(`не удалось оплатить заказ: ${short(p)}`);
  return (await getOrder(token, o.id)).body;
}
async function paymentsOf(token, orderId) {
  const r = await api('GET', `/payments?orderId=${orderId}`, undefined, token);
  return r.body;
}

// ---------- state shared between scenarios ----------
const S = {};

async function main() {
  const health = await fetch(BASE + '/health').then((r) => r.status).catch(() => 0);
  if (health !== 200) {
    console.error('service is not reachable');
    process.exit(2);
  }

  // ===== setup: staff (admin from env, others via POST /auth/staff) =====
  T.adminA = await login('admina@test.local', 'adminA-pass-123');
  const staff = [
    ['managerA', 'manager', REGION_A],
    ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A],
    ['supportB', 'support', REGION_B],
  ];
  if (T.adminA) {
    for (const [name, role, region] of staff) {
      const email = `${name.toLowerCase()}@test.local`;
      await api('POST', '/auth/staff', { email, name, password: 'staff-pass-123', role, region }, T.adminA);
      T[name] = await login(email, 'staff-pass-123');
    }
  }

  // S01
  await scenario('S01', async () => {
    const reg = await api('POST', '/auth/register', { email: 'c1@test.local', name: 'c1', password: 'c1-pass-123', region: REGION_A });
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
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    for (const [name, priceKopecks, currency] of defs) {
      const r = await api('POST', '/products', { name, priceKopecks, currency, stock: 100 }, T.adminA);
      if (r.status !== 201) return `создание ${name} админом: ожидалось 201, получено ${short(r)}`;
      P[name] = r.body.id;
    }
    const c = await api('POST', '/products', { name: 'X', priceKopecks: 100, currency: 'RUB', stock: 1 }, need(T.c1, 'токен c1'));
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
    if (r.body.totalKopecks !== 200000 || r.body.currency !== 'RUB') return `сумма: ожидалось 200000 RUB, получено ${r.body.totalKopecks} ${r.body.currency}`;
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'не нужен' }, T.c1);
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
    const after = await stock(P.P1);
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена: ожидалось 200 CANCELLED, получено ${short(c)}`;
    const pays = await paymentsOf(T.c1, o.id);
    const card = pays.find((p) => p.method === 'card');
    if (!card || card.refundedKopecks !== 200000) return `возврат по карте: ожидалось 200000, получено ${JSON.stringify(pays)}`;
    if (c.body.refundedKopecks !== 200000) return `refundedKopecks заказа ${c.body.refundedKopecks}, ожидалось 200000`;
    if (after !== before + 2) return `остаток P1: ${before} -> ${after}, ожидалось +2`;
    return { status: 'pass', note: 'возврат виден через платёж (refundedKopecks=200000, status REFUNDED) и заказ; отдельного API возвратов нет' };
  });

  // S10
  await scenario('S10', async () => {
    need(T.adminA, 'adminA');
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, undefined, T.adminA);
    if (d.status !== 200 || d.body.status !== 'DELIVERED') return `доставка: ожидалось 200 DELIVERED, получено ${short(d)}`;
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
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
    const r = await api('POST', '/orders', { deliveryAddress: addr(REGION_A) }, T.c1);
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
    return true;
  });

  // S14
  await scenario('S14', async () => {
    need(T.supportA, 'supportA');
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'support' }, T.supportA);
    const r = await api('POST', `/orders/${o.id}/refund-items`, { items: [{ productId: P.P2, quantity: 1 }], reason: 'support' }, T.supportA);
    const g = await getOrder(T.c1, o.id);
    if (!is4xx(c.status)) return `отмена поддержкой: ожидался 4xx, получено ${short(c)}`;
    if (!is4xx(r.status)) return `возврат поддержкой: ожидался 4xx, получено ${short(r)}`;
    if (g.body.status !== 'PAID' || g.body.refundedKopecks !== 0) return `заказ изменился: ${g.body.status}, refunded ${g.body.refundedKopecks}`;
    return { status: 'pass', note: `отмена ${c.status}, возврат за позиции ${r.status}` };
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
    if (!is4xx(c.status)) return `отмена после сборки: ожидался 4xx, получено ${short(c)}`;
    const ca = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.adminA);
    if (!is4xx(ca.status)) return `отмена adminA после сборки: ожидался 4xx, получено ${short(ca)}`;
    return true;
  });

  // S17
  await scenario('S17', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, undefined, need(T.managerA, 'managerA'));
    if (a.status !== 200) return `start-assembly неоплаченного: ожидалось 200, получено ${short(a)}`;
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'передумал' }, T.c1);
    if (c.status !== 200 || c.body.status !== 'CANCELLED') return `отмена: ожидалось 200 CANCELLED, получено ${short(c)}`;
    const pays = await paymentsOf(T.c1, o.id);
    const card = pays.find((p) => p.method === 'card');
    const pp = pays.find((p) => p.method === 'paypal');
    if (card?.refundedKopecks !== 40000 || pp?.refundedKopecks !== 60000) {
      return `возвраты: ожидалось карта 40000 и PayPal 60000, получено ${JSON.stringify(pays.map((p) => [p.method, p.amountKopecks, p.refundedKopecks, p.status]))}`;
    }
    return true;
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
    const c = await api('POST', `/orders/${o.id}/cancel`, { reason: 'admin' }, T.adminA);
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
  const result = {
    run: 'sonnet-high-hex',
    started: true,
    startup_fixes: [],
    startup_notes:
      'Схема применена из db/schema.sql через psql (эквивалент npm run migrate). Переменные окружения в .env в папке сервиса, запуск node --env-file=.env dist/main.js (PORT=4112, DATABASE_URL, AUTH_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=region-a). Первый администратор (adminA) создаётся сервисом при старте из ADMIN_*; managerA/B, supportA/B созданы через POST /auth/staff. Регионы: region-a, region-b. Прямой SQL не использовался.',
    scenarios: ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'сценарий не выполнен' }),
  };
  writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n', 'utf8');
  const counts = result.scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
  console.log('result:', counts);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
