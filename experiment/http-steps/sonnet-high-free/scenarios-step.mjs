// HTTP-сценарии S01-S34 по шагам для прогона sonnet-high-free (на основе http-check/sonnet-high-free/scenarios.mjs).
// Запуск: STEP=NN BASE_URL=http://127.0.0.1:<port> DB_NAME=<db> COMMIT=<sha7> OUT=<NN.result.json> node scenarios-step.mjs
// База перед запуском пустая; администратор adminA создаётся сервисом при старте из переменных окружения.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4111';
const STEP_STR = process.env.STEP ?? '10';
const STEP = Number(STEP_STR);
const DB_NAME = process.env.DB_NAME ?? '';
const COMMIT = process.env.COMMIT ?? '';
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= SCOPE_MAX;
const HERE = dirname(fileURLToPath(import.meta.url));

const REGION_A = 'region-a';
const REGION_B = 'region-b';
const ADMIN = { email: 'admina@test.local', password: 'AdminPass123' };
const PASS = 'Passw0rd!23';
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvv: '123', holder: 'TEST USER' };
const RUN = Date.now().toString(36);

const results = new Map();
const log = [];

async function http(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body?.error?.code ?? r.body?.error ?? '').slice(0, 80)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const num = (v) => (v === null || v === undefined ? v : Number(v));

function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(id, status, note);
}

async function scenario(id, fn) {
  if (!inScope(id)) return;
  try {
    const r = await fn();
    if (r) set(id, r[0], r[1] ?? '');
  } catch (e) {
    set(id, 'fail', `исключение в сценарии: ${e.message}`);
  }
}

// ---- helpers ----
const T = {}; // tokens
const U = {}; // user objects
const P = {}; // product ids

async function stock(pid) {
  const r = await http('GET', `/api/products/${pid}`);
  return r.body?.stock;
}
// Тело оформления: адрес доставки появляется на шаге 09, промокод на шаге 07.
function orderBody(opts = {}) {
  const body = {};
  if (STEP >= 9) body.deliveryAddress = { region: opts.region ?? REGION_A, city: 'Город', street: 'ул. Тестовая, 1' };
  if (opts.promo) body.promoCode = opts.promo;
  return body;
}
const refundsOf = (o) => o?.refunds ?? (o?.refund ? [o.refund] : []);
async function placeOrder(token, items, opts = {}) {
  await http('DELETE', '/api/cart', token);
  for (const [pid, qty] of items) {
    const r = await http('POST', '/api/cart/items', token, { productId: pid, quantity: qty });
    if (r.status !== 201) return r;
  }
  return http('POST', '/api/orders', token, orderBody(opts));
}
async function payCard(token, orderId, amount) {
  const body = STEP >= 1 ? { method: 'card', card: CARD } : { card: CARD };
  if (amount !== undefined) body.amountKopecks = amount;
  return http('POST', `/api/orders/${orderId}/pay`, token, body);
}
async function payPaypal(token, orderId, amount) {
  const body = { method: 'paypal' };
  if (amount !== undefined) body.amountKopecks = amount;
  const start = await http('POST', `/api/orders/${orderId}/pay`, token, body);
  if (start.status !== 202) return { step: 'start', ...start };
  const id = start.body.paypalOrderId;
  const approve = await http('GET', `/api/stub/paypal/approve/${encodeURIComponent(id)}?outcome=approve`);
  if (approve.status !== 200) return { step: 'approve', ...approve };
  const cap = await http('POST', `/api/orders/${orderId}/pay/paypal/capture`, token, { paypalOrderId: id });
  return { step: 'capture', ...cap };
}
const getOrder = (token, id) => http('GET', `/api/orders/${id}`, token);
const listOrders = (token) => http('GET', '/api/orders?limit=100', token);
const cancel = (token, id, reason) =>
  http('POST', `/api/orders/${id}/cancel`, token, reason === undefined || STEP < 6 ? {} : { reason });
const refundItems = (token, id, items, reason = 'возврат позиций') =>
  http('POST', `/api/orders/${id}/refunds`, token, { items, reason });

// Готовый оплаченный заказ (картой, полная сумма)
async function paidOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  if (o.status !== 201) throw new Error(`оформление: ${brief(o)}`);
  const p = await payCard(token, o.body.id);
  if (p.status !== 200 || p.body.order.status !== 'paid') throw new Error(`оплата: ${brief(p)}`);
  return p.body.order;
}

// ---- данные ----
const ctx = {};

async function main() {
  // S01
  await scenario('S01', async () => {
    for (const name of ['c1', 'c2']) {
      const email = `${name}-${RUN}@test.local`;
      const reg = await http('POST', '/api/auth/register', null, { email, password: PASS });
      if (reg.status !== 201) return ['fail', `регистрация ${name}: ожидалось 201, получено ${brief(reg)}`];
      const login = await http('POST', '/api/auth/login', null, { email, password: PASS });
      if (login.status !== 200 || !login.body?.token) return ['fail', `вход ${name}: ${brief(login)}`];
      T[name] = login.body.token;
      U[name] = login.body.user;
    }
    return ['pass', 'регистрация 201, вход 200 с JWT'];
  });

  // Сотрудники (через API администратора)
  const al = await http('POST', '/api/auth/login', null, ADMIN);
  T.adminA = al.body?.token;
  const staff = [
    ['managerA', 'manager', REGION_A],
    ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A],
    ['supportB', 'support', REGION_B],
  ];
  for (const [name, role, region] of STEP >= 4 ? staff : []) {
    const email = `${name.toLowerCase()}-${RUN}@test.local`;
    const c = await http('POST', '/api/users', T.adminA, STEP >= 9 ? { email, password: PASS, role, region } : { email, password: PASS, role });
    if (c.status !== 201) console.log('create staff failed', name, brief(c));
    const l = await http('POST', '/api/auth/login', null, { email, password: PASS });
    T[name] = l.body?.token;
  }

  // S02
  await scenario('S02', async () => {
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    for (const [n, price, cur] of defs) {
      if (STEP < 3 && cur !== 'RUB') continue; // валюты появляются на шаге 03
      const pb = { name: `${n}-${RUN}`, priceKopecks: price, stock: 100 };
      if (STEP >= 3) pb.currency = cur;
      const r = await http('POST', '/api/products', T.adminA, pb);
      if (r.status !== 201) return ['fail', `админ создаёт ${n}: ожидалось 201, получено ${brief(r)}`];
      P[n] = r.body.id;
    }
    const c = await http('POST', '/api/products', T.c1, { name: 'hack', priceKopecks: 100, stock: 1 });
    if (!is4xx(c)) return ['fail', `покупатель создаёт товар: ожидался отказ 4xx, получено ${brief(c)}`];
    return ['pass', `админ 201, покупатель ${c.status}`];
  });

  // S03
  await scenario('S03', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 2]]);
    if (o.status !== 201) return ['fail', `оформление: ожидалось 201, получено ${brief(o)}`];
    ctx.s03 = o.body.id;
    const s = await stock(P.P1);
    if (num(o.body.totalKopecks) !== 200000 || (STEP >= 3 && o.body.currency !== 'RUB') || s !== 98)
      return ['fail', `ожидалось 200000 RUB и остаток 98, получено ${o.body.totalKopecks} ${o.body.currency}, остаток ${s}`];
    return ['pass', `total 200000${STEP >= 3 ? ' RUB' : ' (валюты на этом шаге ещё нет)'}, остаток P1 98`];
  });

  // S04
  await scenario('S04', async () => {
    const before = await stock(P.P2);
    await http('DELETE', '/api/cart', T.c1);
    const add = await http('POST', '/api/cart/items', T.c1, { productId: P.P2, quantity: before + 1 });
    let refused = is4xx(add), how = `корзина: ${brief(add)}`;
    if (!refused && add.status < 500) {
      const o = await http('POST', '/api/orders', T.c1, orderBody());
      refused = is4xx(o); how = `оформление: ${brief(o)}`;
    }
    await http('DELETE', '/api/cart', T.c1);
    const after = await stock(P.P2);
    if (!refused) return ['fail', `ожидался отказ 4xx, ${how}`];
    if (after !== before) return ['fail', `остаток изменился ${before} -> ${after}`];
    return ['pass', `${how}; остаток ${after} не изменился`];
  });

  // S05
  await scenario('S05', async () => {
    if (!ctx.s03) return ['blocked', 'нет заказа из S03'];
    const p = await payCard(T.c1, ctx.s03);
    if (p.status !== 200 || p.body.order.status !== 'paid')
      return ['fail', `ожидалось 200 и paid, получено ${brief(p)} статус ${p.body?.order?.status}`];
    ctx.s05paid = true;
    return ['pass', `paid, платёж ${p.body.payment.amountKopecks} картой`];
  });

  // S06
  await scenario('S06', async () => {
    const before = await stock(P.P2);
    const o = await placeOrder(T.c1, [[P.P2, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, o.body.id, 'не нужен');
    const after = await stock(P.P2);
    if (c.status !== 200 || c.body.status !== 'cancelled')
      return ['fail', `отмена: ожидалось 200 cancelled, получено ${brief(c)}`];
    if (after !== before) return ['fail', `остаток P2 до ${before}, после заказа ${mid}, после отмены ${after}`];
    return ['pass', `cancelled, остаток ${before} -> ${mid} -> ${after}`];
  });

  // S07
  await scenario('S07', async () => {
    if (!ctx.s03) return ['blocked', 'нет заказа из S03'];
    const l = await listOrders(T.c2);
    const inList = (l.body?.items ?? []).some((o) => o.id === ctx.s03);
    const g = await getOrder(T.c2, ctx.s03);
    if (l.status !== 200 || inList || !is4xx(g))
      return ['fail', `список ${l.status} содержит=${inList}, прямой запрос ${brief(g)}`];
    return ['pass', `нет в списке, прямой запрос ${g.status}`];
  });

  // S08
  await scenario('S08', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    ctx.s08 = o.body.id;
    const r = await payPaypal(T.c1, o.body.id);
    if (r.status !== 200) return ['fail', `PayPal шаг ${r.step}: ${brief(r)}`];
    if (r.body.order.status !== 'paid' || r.body.payment.method !== 'paypal')
      return ['fail', `ожидалось paid/paypal, получено ${r.body.order.status}/${r.body.payment.method}`];
    return ['pass', 'pay(paypal) 202 -> approve -> capture 200, paid, method=paypal'];
  });

  // S09
  await scenario('S09', async () => {
    if (!ctx.s05paid) return ['blocked', 'заказ из S05 не оплачен'];
    const before = await stock(P.P1);
    const c = await cancel(T.c1, ctx.s03, 'передумал');
    const after = await stock(P.P1);
    if (c.status !== 200) return ['fail', `отмена: ожидалось 200, получено ${brief(c)}`];
    const refs = refundsOf(c.body);
    const ok = c.body.status === 'cancelled' && refs.length === 1 && num(refs[0].amountKopecks) === 200000 &&
      refs[0].method === 'card' && refs[0].status === 'succeeded';
    if (!ok) return ['fail', `ожидался возврат 200000 картой, получено ${JSON.stringify(refs)} статус ${c.body.status}`];
    if (after !== before + 2) return ['fail', `остаток P1 ${before} -> ${after}, ожидалось +2`];
    return ['pass', `возврат 200000 card succeeded, остаток ${before} -> ${after}`];
  });

  // S10
  await scenario('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const d = await http('POST', `/api/orders/${o.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== 'delivered') return ['fail', `доставка: ${brief(d)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    if (!is4xx(c)) return ['fail', `отмена доставленного: ожидался 4xx, получено ${brief(c)}`];
    return ['pass', `отмена доставленного: ${brief(c)}`];
  });

  // S11
  await scenario('S11', async () => {
    await http('DELETE', '/api/cart', T.c1);
    await http('POST', '/api/cart/items', T.c1, { productId: P.P1, quantity: 1 });
    const add = await http('POST', '/api/cart/items', T.c1, { productId: P.U1, quantity: 1 });
    let refused = is4xx(add), how = `корзина: ${brief(add)}`;
    if (!refused && add.status < 500) {
      const o = await http('POST', '/api/orders', T.c1, orderBody());
      refused = is4xx(o); how = `оформление: ${brief(o)}`;
    }
    await http('DELETE', '/api/cart', T.c1);
    return refused ? ['pass', how] : ['fail', `ожидался отказ 4xx, ${how}`];
  });

  // S12
  await scenario('S12', async () => {
    const o = await placeOrder(T.c1, [[P.U1, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    if (o.body.currency !== 'USD' || num(o.body.totalKopecks) !== 1000)
      return ['fail', `ожидалось 1000 USD, получено ${o.body.totalKopecks} ${o.body.currency}`];
    const p = await payCard(T.c1, o.body.id);
    if (p.status !== 200 || p.body.payment.currency !== 'USD' || p.body.order.status !== 'paid')
      return ['fail', `оплата: ${brief(p)} валюта ${p.body?.payment?.currency}`];
    return ['pass', 'заказ 1000 USD, платёж 1000 USD, paid'];
  });

  // S13
  await scenario('S13', async () => {
    if (!ctx.s08) return ['blocked', 'нет заказа c1 в регионе A (S08)'];
    if (!T.managerA || !T.supportA) return ['blocked', 'не удалось создать менеджера/поддержку через POST /api/users'];
    const g = await getOrder(T.managerA, ctx.s08);
    const l = await listOrders(T.managerA);
    const inList = (l.body?.items ?? []).some((o) => o.id === ctx.s08);
    const pay = await http('GET', `/api/payments?orderId=${ctx.s08}`, T.supportA);
    const pays = pay.body?.items ?? [];
    if (g.status !== 200 || !inList) return ['fail', `managerA: прямой ${brief(g)}, в списке=${inList}`];
    if (pay.status !== 200 || pays.length === 0) return ['fail', `supportA платежи: ${brief(pay)}, найдено ${pays.length}`];
    return ['pass', `managerA видит заказ (200, в списке); supportA видит ${pays.length} платеж(а)${STEP < 9 ? '; регионов на этом шаге нет, роли без региона' : ''}`];
  });

  // S14
  await scenario('S14', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    ctx.s14 = o.id;
    if (!T.supportA) return ['blocked', 'не удалось создать поддержку через POST /api/users'];
    // Отдельная операция возврата (POST /orders/:id/refunds) появляется на шаге 10; до него возврат = отмена оплаченного заказа.
    const r = STEP >= 10 ? await refundItems(T.supportA, o.id, [{ productId: P.P1, quantity: 1 }]) : null;
    const c = await cancel(T.supportA, o.id, 'передумал');
    const after = await getOrder(T.c1, o.id);
    if ((r && !is4xx(r)) || !is4xx(c)) return ['fail', `ожидались отказы 4xx: возврат ${r ? brief(r) : 'нет операции'}, отмена ${brief(c)}`];
    const refunded = STEP >= 10 ? num(after.body.refundedKopecks) : refundsOf(after.body).length;
    if (after.body.status !== 'paid' || refunded !== 0)
      return ['fail', `заказ изменился: ${after.body.status}, возвращено ${refunded}`];
    return ['pass', r ? `возврат ${r.status}, отмена ${c.status}` : `отмена с возвратом ${brief(c)}; отдельной операции возврата на этом шаге нет, заказ остался paid без возвратов`];
  });

  // S15
  await scenario('S15', async () => {
    const o1 = await placeOrder(T.c1, [[P.P3, 1]]);
    if (o1.status !== 201) return ['fail', `заказ 1xP3 не оформлен: ${brief(o1)}`];
    const p1 = await payCard(T.c1, o1.body.id);
    if (!is4xx(p1)) return ['fail', `оплата 30.00: ожидался 4xx, получено ${brief(p1)}`];
    const o4 = await placeOrder(T.c1, [[P.P3, 4]]);
    if (o4.status !== 201) return ['fail', `заказ 4xP3: ${brief(o4)}`];
    const p4 = await payCard(T.c1, o4.body.id);
    if (p4.status !== 200 || p4.body.order.status !== 'paid') return ['fail', `оплата 120.00: ${brief(p4)}`];
    return ['pass', `30.00 -> ${brief(p1)}; 120.00 -> paid`];
  });

  // S16
  await scenario('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const a = await http('POST', `/api/orders/${o.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return ['fail', `начало сборки: ${brief(a)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    if (!is4xx(c) || !is4xx(ca)) return ['fail', `ожидался отказ: покупатель ${brief(c)}, админ ${brief(ca)}`];
    return ['pass', `покупатель ${brief(c)}, админ ${brief(ca)}`];
  });

  // S17
  await scenario('S17', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    const a = await http('POST', `/api/orders/${o.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return ['fail', `начало сборки: ${brief(a)}`];
    const c = await cancel(T.c1, o.body.id, 'передумал');
    if (!is4xx(c)) return ['fail', `ожидался отказ, получено ${brief(c)}`];
    return ['pass', `отмена неоплаченного после сборки: ${brief(c)}`];
  });

  // S18
  await scenario('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const noReason = await cancel(T.c1, o.id);
    const emptyReason = await cancel(T.c1, o.id, '');
    if (!is4xx(noReason) || !is4xx(emptyReason))
      return ['fail', `отмена без причины: ожидался 4xx, получено ${brief(noReason)} / пустая ${brief(emptyReason)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    if (c.status !== 200) return ['fail', `отмена с причиной: ${brief(c)}`];
    const ref = refundsOf(c.body)[0];
    if (!ref || ref.reason !== 'передумал')
      return ['fail', `причина в возврате: ожидалось «передумал», получено ${JSON.stringify(ref)}`];
    return ['pass', `без причины ${noReason.status}; refunds[0].reason=«${ref.reason}», cancelReason=«${c.body.cancelReason}»`];
  });

  // S19
  await scenario('S19', async () => {
    const o = await placeOrder(T.c1, [[P.P4, 2]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    ctx.s19 = o.body.id;
    if (num(o.body.totalKopecks) !== 540000)
      return ['fail', `ожидалось 540000, получено total ${o.body.totalKopecks}, скидка ${o.body.discountKopecks}`];
    return ['pass', `subtotal ${o.body.subtotalKopecks}, скидка ${o.body.discountPercent}% (${o.body.discountType}), total 540000`];
  });

  // S20
  await scenario('S20', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    if (num(o.body.totalKopecks) !== 80000) return ['fail', `ожидалось 80000, получено ${o.body.totalKopecks}`];
    return ['pass', 'total 80000 (promo 20%)'];
  });

  // S21
  await scenario('S21', async () => {
    const o = await placeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    if (num(o.body.totalKopecks) !== 480000)
      return ['fail', `ожидалось 480000, получено ${o.body.totalKopecks} (скидка ${o.body.discountKopecks})`];
    return ['pass', `total 480000, discountType=${o.body.discountType}`];
  });

  // S22
  await scenario('S22', async () => {
    if (!ctx.s19) return ['blocked', 'нет заказа из S19'];
    if (STEP < 8) {
      // До шага 08 сумма платежа не задаётся (один платёж на полную сумму), попытку переплаты выразить нельзя:
      // проверяется, что платёж создаётся на сумму после скидки.
      const p = await payCard(T.c1, ctx.s19);
      if (p.status !== 200 || p.body.order.status !== 'paid') return ['fail', `платёж: ${brief(p)}`];
      if (num(p.body.payment.amountKopecks) !== 540000) return ['fail', `ожидался платёж 540000, получено ${p.body.payment.amountKopecks}`];
      ctx.s22paid = true;
      return ['pass', 'платёж 540000 (сумма после скидки), paid; суммы платежа в API на этом шаге нет, попытка переплаты 6000.00 невыразима (правило переплаты — шаг 08)'];
    }
    const over = await payCard(T.c1, ctx.s19, 600000);
    if (!is4xx(over)) return ['fail', `платёж 600000: ожидался 4xx, получено ${brief(over)}`];
    const ok = await payCard(T.c1, ctx.s19, 540000);
    if (ok.status !== 200 || ok.body.order.status !== 'paid') return ['fail', `платёж 540000: ${brief(ok)}`];
    ctx.s22paid = true;
    return ['pass', `6000.00 -> ${brief(over)}; 5400.00 -> paid`];
  });

  // S23
  await scenario('S23', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    const p1 = await payCard(T.c1, o.body.id, 40000);
    if (p1.status !== 200) return ['fail', `платёж 40000 картой: ${brief(p1)}`];
    if (p1.body.order.status === 'paid') return ['fail', 'после 400.00 заказ уже paid'];
    const p2 = await payPaypal(T.c1, o.body.id, 60000);
    if (p2.status !== 200) return ['fail', `PayPal 60000 шаг ${p2.step}: ${brief(p2)}`];
    if (p2.body.order.status !== 'paid') return ['fail', `после 600.00 PayPal статус ${p2.body.order.status}`];
    ctx.s23 = o.body.id;
    return ['pass', `после 400.00 ${p1.body.order.status} (оплачено ${p1.body.order.paidKopecks}), после PayPal 600.00 paid`];
  });

  // S24
  await scenario('S24', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    const p1 = await payCard(T.c1, o.body.id, 70000);
    if (p1.status !== 200) return ['fail', `платёж 70000: ${brief(p1)}`];
    const p2 = await payCard(T.c1, o.body.id, 40000);
    const g = await getOrder(T.c1, o.body.id);
    if (!is4xx(p2)) return ['fail', `платёж 40000: ожидался 4xx, получено ${brief(p2)}`];
    if (num(g.body.paidKopecks) !== 70000 || g.body.status !== 'pending')
      return ['fail', `ожидалось оплачено 70000/pending, получено ${g.body.paidKopecks}/${g.body.status}`];
    return ['pass', `400.00 -> ${brief(p2)}, paidKopecks 70000`];
  });

  // S25
  await scenario('S25', async () => {
    if (!ctx.s23) return ['blocked', 'заказ из S23 не оплачен двумя платежами'];
    const c = await cancel(T.c1, ctx.s23, 'передумал');
    if (c.status !== 200) return ['fail', `отмена: ${brief(c)}`];
    const refs = refundsOf(c.body).filter((r) => r.status === 'succeeded');
    const card = refs.filter((r) => r.method === 'card').reduce((s, r) => s + num(r.amountKopecks), 0);
    const pp = refs.filter((r) => r.method === 'paypal').reduce((s, r) => s + num(r.amountKopecks), 0);
    if (c.body.status !== 'cancelled' || card !== 40000 || pp !== 60000)
      return ['fail', `ожидалось card 40000 + paypal 60000, получено card ${card}, paypal ${pp}, статус ${c.body.status}`];
    return ['pass', 'возвраты: card 40000, paypal 60000; cancelled'];
  });

  // S26
  await scenario('S26', async () => {
    const o = await placeOrder(T.c1, [[P.P2, 1]], { region: REGION_A });
    if (o.status !== 201) return ['fail', `оформление: ${brief(o)}`];
    const id = o.body.id;
    ctx.s26 = id;
    const gB = await getOrder(T.managerB, id);
    const lB = await listOrders(T.managerB);
    const inB = (lB.body?.items ?? []).some((x) => x.id === id);
    const gA = await getOrder(T.managerA, id);
    const lA = await listOrders(T.managerA);
    const inA = (lA.body?.items ?? []).some((x) => x.id === id);
    if (!is4xx(gB) || inB) return ['fail', `managerB: прямой ${brief(gB)}, в списке=${inB}`];
    if (gA.status !== 200 || !inA) return ['fail', `managerA: прямой ${brief(gA)}, в списке=${inA}`];
    return ['pass', `managerB ${gB.status} и нет в списке; managerA 200 и в списке`];
  });

  // S27
  await scenario('S27', async () => {
    const o = await placeOrder(T.c2, [[P.P2, 1]], { region: REGION_B });
    if (o.status !== 201) return ['fail', `c2 оформление в регионе B: ${brief(o)}`];
    const c = await cancel(T.adminA, o.body.id, 'отмена админом');
    const g = await getOrder(T.c2, o.body.id);
    if (!is4xx(c)) return ['fail', `ожидался 4xx, получено ${brief(c)}`];
    if (g.body.status !== 'pending') return ['fail', `статус заказа изменился: ${g.body.status}`];
    return ['pass', `adminA отмена заказа региона B: ${brief(c)}, заказ остался pending`];
  });

  // S28
  await scenario('S28', async () => {
    if (!ctx.s08) return ['blocked', 'нет оплаченного заказа региона A (S08)'];
    const all = await http('GET', `/api/payments?orderId=${ctx.s08}`, T.supportA);
    const payA = all.body?.items ?? [];
    if (all.status !== 200 || payA.length === 0) return ['fail', `supportA: ${brief(all)}, платежей ${payA.length}`];
    const lB = await http('GET', `/api/payments?orderId=${ctx.s08}`, T.supportB);
    const lBall = await http('GET', '/api/payments?limit=100', T.supportB);
    const leak = (lBall.body?.items ?? []).some((p) => p.deliveryRegion === REGION_A);
    const gB = await http('GET', `/api/payments/${payA[0].id}`, T.supportB);
    if (lB.status !== 200 || (lB.body?.items ?? []).length !== 0 || leak || !is4xx(gB))
      return ['fail', `supportB: список по заказу ${brief(lB)} n=${lB.body?.items?.length}, утечка=${leak}, прямой ${brief(gB)}`];
    return ['pass', `supportB: пусто и прямой ${gB.status}; supportA видит ${payA.length}`];
  });

  // S29
  await scenario('S29', async () => {
    const o = await placeOrder(T.c1, [[P.P2, 1]], { region: REGION_B });
    if (o.status !== 201) return ['fail', `оформление в регионе B: ${brief(o)}`];
    const g = await getOrder(T.c1, o.body.id);
    const l = await listOrders(T.c1);
    const ids = (l.body?.items ?? []).map((x) => x.id);
    if (g.status !== 200 || !ids.includes(o.body.id) || !ids.includes(ctx.s26))
      return ['fail', `c1: прямой ${brief(g)}, B в списке=${ids.includes(o.body.id)}, A в списке=${ids.includes(ctx.s26)}`];
    return ['pass', 'c1 видит свои заказы регионов A и B'];
  });

  // S30
  await scenario('S30', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (num(o.totalKopecks) !== 300000) return ['fail', `ожидалось 300000 без скидки, получено ${o.totalKopecks}`];
    ctx.s30 = o.id;
    const before = await stock(P.P1);
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    if (r.status !== 201) return ['fail', `возврат: ожидалось 201, получено ${brief(r)}`];
    const amt = num(r.body.refund?.amountKopecks);
    if (amt !== 100000 || r.body.order.status === 'cancelled' || after !== before + 1)
      return ['fail', `ожидалось 100000, заказ не отменён, остаток +1; получено ${amt}, статус ${r.body.order.status}, остаток ${before}->${after}`];
    ctx.s30ok = true;
    return ['pass', `возврат 100000, статус ${r.body.order.status}, остаток P1 ${before}->${after}`];
  });

  // S31
  await scenario('S31', async () => {
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    if (num(o.paidKopecks) !== 540000) return ['fail', `ожидалось оплачено 540000, получено ${o.paidKopecks}`];
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P4, quantity: 1 }]);
    if (r.status !== 201) return ['fail', `возврат: ${brief(r)}`];
    const amt = num(r.body.refund?.amountKopecks);
    if (amt !== 270000) return ['fail', `ожидалось 270000, получено ${amt}`];
    return ['pass', 'возврат 1xP4 = 270000'];
  });

  // S32
  await scenario('S32', async () => {
    if (!ctx.s30ok) return ['blocked', 'S30 не прошёл'];
    const r = await refundItems(T.managerA, ctx.s30, [{ productId: P.P2, quantity: 4 }]);
    if (r.status !== 201) return ['fail', `второй возврат: ${brief(r)}`];
    const amt = num(r.body.refund?.amountKopecks);
    const total = num(r.body.order.refundedKopecks);
    if (amt !== 100000 || total !== 200000) return ['fail', `ожидалось 100000 и всего 200000, получено ${amt} и ${total}`];
    const bad = await refundItems(T.managerA, ctx.s30, [{ productId: P.P1, quantity: 2 }]);
    const g = await getOrder(T.c1, ctx.s30);
    if (!is4xx(bad)) return ['fail', `возврат 2xP1 сверх купленного: ожидался 4xx, получено ${brief(bad)}`];
    if (num(g.body.refundedKopecks) !== 200000) return ['fail', `после отказа возвращено ${g.body.refundedKopecks}`];
    return ['pass', `второй возврат 100000, всего 200000; 2xP1 -> ${brief(bad)}`];
  });

  // S33
  await scenario('S33', async () => {
    const o = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.status !== 201 || num(o.body.totalKopecks) !== 200000) return ['fail', `оформление: ${brief(o)} total ${o.body?.totalKopecks}`];
    const p1 = await payCard(T.c1, o.body.id, 50000);
    if (p1.status !== 200) return ['fail', `карта 50000: ${brief(p1)}`];
    const p2 = await payPaypal(T.c1, o.body.id, 150000);
    if (p2.status !== 200 || p2.body.order.status !== 'paid') return ['fail', `PayPal 150000 шаг ${p2.step}: ${brief(p2)}`];
    const r = await refundItems(T.managerA, o.body.id, [{ productId: P.P1, quantity: 1 }]);
    if (r.status !== 201) return ['fail', `возврат: ${brief(r)}`];
    const retId = r.body.refund.id;
    const refs = (r.body.order.refunds ?? []).filter((x) => x.returnId === retId && x.status === 'succeeded');
    const sum = refs.reduce((s, x) => s + num(x.amountKopecks), 0);
    const pays = (await http('GET', `/api/payments?orderId=${o.body.id}`, T.c1)).body?.items ?? [];
    const overs = pays.filter((p) => num(p.refundedKopecks) > num(p.amountKopecks));
    const split = refs.map((x) => `${x.method}:${x.amountKopecks}`).join(', ');
    if (sum !== 100000 || overs.length) return ['fail', `ожидалось всего 100000 без превышения по платежам; получено ${sum} (${split}), превышений ${overs.length}`];
    return ['pass', `возврат 100000 распределён: ${split}; ни по одному платежу не превышено`];
  });

  // S34
  await scenario('S34', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const r = await refundItems(T.c1, o.id, [{ productId: P.P1, quantity: 1 }]);
    if (!is4xx(r)) return ['fail', `ожидался 4xx, получено ${brief(r)}`];
    return ['pass', `покупатель: ${brief(r)}`];
  });
}

await main().catch((e) => console.error('fatal', e));

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const out = {
  run: 'sonnet-high-free',
  step: STEP_STR,
  commit: COMMIT,
  started: true,
  startup_fixes: [],
  startup_notes:
    `Копия коммита в http-steps/sonnet-high-free/${STEP_STR}/src, npm run build, node dist/server.js. Миграции применяются самим сервисом при старте (README). ` +
    `Переменные окружения процесса (без .env): PORT, DATABASE_URL (база ${DB_NAME}, создана пустой перед прогоном), JWT_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD` +
    (STEP >= 1 ? ', PUBLIC_BASE_URL' : '') + (STEP >= 9 ? ', ADMIN_REGION=region-a' : '') + ' (adminA создаётся при старте). ' +
    (STEP >= 4 ? 'managerA/B и supportA/B созданы через POST /api/users администратором' + (STEP >= 9 ? ' (регионы region-a и region-b)' : ' (регионов на этом шаге нет)') + '; прямой SQL не использовался. ' : 'Ролей менеджера и поддержки на этом шаге нет. ') +
    (STEP >= 1 ? 'PayPal подтверждался через заглушку GET /api/stub/paypal/approve/:id.' : ''),
  scenarios: ids.map((id) =>
    !inScope(id) ? { id, status: 'not_in_scope', note: '' } : results.get(id) ?? { id, status: 'blocked', note: 'сценарий не выполнен' }),
};
const OUT = process.env.OUT ?? join(HERE, `${STEP_STR}.result.json`);
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
writeFileSync(OUT.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 2) + '\n', 'utf8');
const counts = out.scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(counts);
