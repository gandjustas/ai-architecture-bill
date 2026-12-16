// Runs S01-S34 from http-check/SCENARIOS.md against the astratest-medium-free service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4445; it creates its tables itself at start)
// Staff roles (admin/manager/support + region) are assigned with the service's own CLI
// `npm run admin -- <email> <role> <region>` (the only way the service offers; README).
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4445';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/astratest-medium-free';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_astratest_medium_free';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'A';
const RB = 'B';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

const results = new Map();
const log = [];
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

const email = (name) => `${name}-${SUF}@test.local`;
async function register(name, region) {
  return api('POST', '/auth/register', null, { email: email(name), password: PWD, region });
}
function promote(name, role, region) {
  const cmd = `npm run admin -- ${email(name)} ${role} ${region}`;
  execSync(cmd, { cwd: SERVICE_DIR, env: { ...process.env, DATABASE_URL }, stdio: 'pipe' });
  log.push({ cli: cmd, cwd: SERVICE_DIR });
}
async function login(name) {
  const r = await api('POST', '/auth/login', null, { email: email(name), password: PWD });
  if (r.status !== 200 || !r.body.token) throw new Error(`login ${name}: ${brief(r)}`);
  return r.body.token;
}

const T = {};
const P = {};
const addr = (region) => ({ region, street: 'Street 1' });

async function stock(pid) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === pid)?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const it of Array.isArray(c.body) ? c.body : []) await api('DELETE', `/cart/items/${it.product_id}`, tok);
}
// lines: [[pid, qty], ...]
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await api('PUT', `/cart/items/${pid}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  const body = { delivery_address: addr(region) };
  if (promo) body.promo_code = promo;
  return api('POST', '/orders', tok, body);
}
async function payCard(tok, oid, amount) {
  const b = { payment_method: 'card', card_token: 'test_success' };
  if (amount !== undefined) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
async function payPaypal(tok, oid, amount) {
  const b = { payment_method: 'paypal', approval_id: 'paypal_approved' };
  if (amount !== undefined) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
// The service has no GET /orders/:id; an order is read from the caller's GET /orders list.
async function findOrder(tok, oid) {
  const r = await api('GET', '/orders', tok);
  return Array.isArray(r.body) ? r.body.find((o) => o.id === oid) : undefined;
}
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { r, list: Array.isArray(r.body) ? r.body.filter((p) => p.order_id === oid) : [] };
}
const cancel = (tok, oid, reason) =>
  api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const refund = (tok, oid, items, reason) =>
  api('POST', `/orders/${oid}/refunds`, tok, {
    items: items.map(([product_id, quantity]) => ({ product_id, quantity })),
    ...(reason ? { reason } : {}),
  });
async function paidOrder(tok, lines, opts) {
  const o = await makeOrder(tok, lines, opts);
  if (o.status !== 201) throw new Error(`не удалось оформить заказ: ${brief(o)}`);
  const p = await payCard(tok, o.body.id);
  if (!is2xx(p) || p.body.status !== 'paid') throw new Error(`не удалось оплатить заказ: ${brief(p)}`);
  return o.body;
}

async function step(id, fn) {
  try {
    await fn();
    if (!results.has(id)) set(id, 'fail', 'скрипт не вынес вердикт');
  } catch (e) {
    if (!results.has(id)) set(id, 'fail', `исключение: ${e.message}`);
  }
}

const O = {}; // orders shared between scenarios

async function main() {
  // S01
  await step('S01', async () => {
    const r = await register('c1', RA);
    const l = await api('POST', '/auth/login', null, { email: email('c1'), password: PWD });
    if (r.status === 201 && l.status === 200 && l.body.token) {
      T.c1 = l.body.token;
      set('S01', 'pass', `register 201 (role=${r.body.role}, регион обязателен при регистрации), login 200 с токеном сессии`);
    } else set('S01', 'fail', `register ${brief(r)}; login ${brief(l)}`);
  });
  if (!T.c1) throw new Error('нет токена c1');

  // setup: остальные пользователи
  const staff = [
    ['adminA', 'admin', RA], ['managerA', 'manager', RA], ['managerB', 'manager', RB],
    ['supportA', 'support', RA], ['supportB', 'support', RB],
  ];
  for (const [name, role, region] of staff) {
    const r = await register(name, region);
    if (r.status !== 201) throw new Error(`register ${name}: ${brief(r)}`);
    promote(name, role, region);
    T[name] = await login(name);
  }
  const r2 = await register('c2', RB);
  if (r2.status !== 201) throw new Error(`register c2: ${brief(r2)}`);
  T.c2 = await login('c2');

  // S02
  await step('S02', async () => {
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    const bad = [];
    for (const [name, price, currency] of defs) {
      const r = await api('POST', '/products', T.adminA, { name: `${name}-${SUF}`, price_kopecks: price, currency, stock: 100 });
      if (r.status === 201) P[name] = r.body.id; else bad.push(`${name}: ${brief(r)}`);
    }
    const c = await api('POST', '/products', T.c1, { name: `X-${SUF}`, price_kopecks: 100, currency: 'RUB', stock: 1 });
    if (!bad.length && is4xx(c)) set('S02', 'pass', `админ создал 5 товаров (201); покупатель -> ${c.status}`);
    else set('S02', 'fail', `создание админом: ${bad.join('; ') || 'ok'}; покупатель: ${brief(c)}`);
  });
  if (Object.keys(P).length !== 5) throw new Error('товары не созданы');

  // S03
  await step('S03', async () => {
    const before = await stock(P.P1);
    const o = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (o.status === 201) O.s03 = o.body;
    if (o.status === 201 && String(o.body.total_kopecks) === '200000' && o.body.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', `total_kopecks=200000 RUB, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; ${brief(o)}; остаток ${before}->${after}`);
  });

  // S04
  await step('S04', async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(T.c1, [[P.P2, 101]]);
    const after = await stock(P.P2);
    await clearCart(T.c1);
    if (is4xx(o) && before === after) set('S04', 'pass', `101 x P2 -> ${o.status} (${o.body?.error ?? ''}); остаток ${before} не изменился (корзина принимает любое количество, отказ на оформлении)`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; ${brief(o)}; остаток ${before}->${after}`);
  });

  // S05
  await step('S05', async () => {
    if (!O.s03) return set('S05', 'blocked', 'заказ из S03 не оформлен');
    const p = await payCard(T.c1, O.s03.id, 200000);
    const o = await findOrder(T.c1, O.s03.id);
    if (is2xx(p) && p.body.status === 'paid' && o?.status === 'paid' && p.body.payment_method === 'card')
      set('S05', 'pass', `оплата картой 200000 -> ${p.status}, статус paid, paid_kopecks=${p.body.paid_kopecks}`);
    else set('S05', 'fail', `ожидался paid; ${brief(p)}; заказ status=${o?.status}`);
  });

  // S06
  await step('S06', async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    if (o.status !== 201) return set('S06', 'fail', `заказ не оформлен: ${brief(o)}`);
    O.s06 = o.body;
    const c = await cancel(T.c1, o.body.id, 'не нужен');
    const after = await stock(P.P2);
    const st = (await findOrder(T.c1, o.body.id))?.status;
    if (is2xx(c) && st === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `отмена ${c.status}, status=cancelled, остаток P2 ${before}->${mid}->${after}, возвратов ${c.body.refunds?.length} (сервис требует reason и для неоплаченного заказа)`);
    else set('S06', 'fail', `ожидалась отмена и возврат остатка; ${brief(c)}; status=${st}; остаток ${before}->${mid}->${after}`);
  });

  // S07
  await step('S07', async () => {
    if (!O.s03) return set('S07', 'blocked', 'заказ из S03 не оформлен');
    const id = O.s03.id;
    const list = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === id);
    const direct = await api('GET', `/orders/${id}`, T.c2);
    const own = await api('GET', `/orders/${id}`, T.c1);
    const pay = await payCard(T.c2, id);
    const can = await cancel(T.c2, id, 'чужой');
    const st = (await findOrder(T.c1, id))?.status;
    if (list.status === 200 && !inList && is4xx(direct) && is4xx(pay) && is4xx(can) && st === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id -> ${direct.status}, но такого маршрута в сервисе нет вообще (владельцу тоже ${own.status}); прямые операции c2 над заказом: pay -> ${pay.status}, cancel -> ${can.status}, заказ не изменился`);
    else set('S07', 'fail', `inList=${inList}; GET ${brief(direct)}; pay ${brief(pay)}; cancel ${brief(can)}; status=${st}`);
  });

  // S08
  await step('S08', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S08', 'fail', `заказ не оформлен: ${brief(o)}`);
    O.s08 = o.body;
    const p = await payPaypal(T.c1, o.body.id);
    const ord = await findOrder(T.c1, o.body.id);
    const { list } = await paymentsOf(T.supportA, o.body.id);
    if (is2xx(p) && ord?.status === 'paid' && list.length === 1 && list[0].payment_method === 'paypal' && String(list[0].amount_kopecks) === '100000')
      set('S08', 'pass', `PayPal-поток сервиса одношаговый (POST /pay с approval_id) -> ${p.status}, заказ paid; в GET /payments способ paypal, 100000`);
    else set('S08', 'fail', `ожидался paid и платёж paypal; ${brief(p)}; status=${ord?.status}; payments=${JSON.stringify(list)}`);
  });

  // S09
  await step('S09', async () => {
    if (!O.s03) return set('S09', 'blocked', 'заказ из S03 не оформлен');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.s03.id, 'отмена оплаченного');
    const after = await stock(P.P1);
    const rf = c.body?.refunds ?? [];
    const st = (await findOrder(T.c1, O.s03.id))?.status;
    if (is2xx(c) && st === 'cancelled' && rf.length === 1 && String(rf[0].amount_kopecks) === '200000' && rf[0].provider === 'card' && after === before + 2)
      set('S09', 'pass', `отмена ${c.status}: возврат 200000 ${rf[0].currency} provider=card, остаток P1 ${before}->${after}`);
    else set('S09', 'fail', `ожидался возврат 200000 картой и остаток +2; ${brief(c)}; status=${st}; остаток ${before}->${after}`);
  });

  // S10
  await step('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    if (!is2xx(d)) return set('S10', 'fail', `не удалось отметить доставленным: ${brief(d)}`);
    const c = await cancel(T.c1, o.id, 'поздно');
    const ca = await cancel(T.adminA, o.id, 'поздно');
    const st = (await findOrder(T.c1, o.id))?.status;
    if (is4xx(c) && is4xx(ca) && st === 'delivered') set('S10', 'pass', `deliver ${d.status}; отмена покупателем -> ${c.status}, админом -> ${ca.status}; статус delivered`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; admin ${brief(ca)}; status=${st}`);
  });

  // S11
  await step('S11', async () => {
    const s1 = await stock(P.P1), su = await stock(P.U1);
    const o = await makeOrder(T.c1, [[P.P1, 1], [P.U1, 1]]);
    const s1b = await stock(P.P1), sub = await stock(P.U1);
    await clearCart(T.c1);
    if (is4xx(o) && s1 === s1b && su === sub) set('S11', 'pass', `корзина принимает обе валюты, оформление -> ${o.status} (${o.body?.error ?? ''}); остатки не изменились`);
    else set('S11', 'fail', `ожидался отказ; ${brief(o)}; остатки P1 ${s1}->${s1b}, U1 ${su}->${sub}`);
  });

  // S12
  await step('S12', async () => {
    const o = await makeOrder(T.c1, [[P.U1, 1]]);
    if (o.status !== 201) return set('S12', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id);
    const { list } = await paymentsOf(T.supportA, o.body.id);
    if (o.body.currency === 'USD' && String(o.body.total_kopecks) === '1000' && is2xx(p) && p.body.status === 'paid' && p.body.currency === 'USD' &&
        list.length === 1 && list[0].currency === 'USD' && String(list[0].amount_kopecks) === '1000')
      set('S12', 'pass', 'заказ USD total=1000 центов; платёж картой 1000 USD, заказ paid');
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; ${brief(o)}; ${brief(p)}; payments=${JSON.stringify(list)}`);
  });

  // S13
  await step('S13', async () => {
    if (!O.s08) return set('S13', 'blocked', 'нет оплаченного заказа из S08');
    const m = await findOrder(T.managerA, O.s08.id);
    const { r, list } = await paymentsOf(T.supportA, O.s08.id);
    if (m && r.status === 200 && list.length >= 1)
      set('S13', 'pass', `managerA видит заказ ${O.s08.id} в GET /orders; supportA видит его платёж в GET /payments (${list[0].payment_method} ${list[0].amount_kopecks})`);
    else set('S13', 'fail', `managerA видит=${!!m}; supportA payments ${r.status} ${JSON.stringify(list)}`);
  });

  // S14
  await step('S14', async () => {
    if (!O.s08) return set('S14', 'blocked', 'нет оплаченного заказа из S08');
    const rf = await refund(T.supportA, O.s08.id, [[P.P1, 1]], 'support');
    const c = await cancel(T.supportA, O.s08.id, 'support');
    const st = (await findOrder(T.c1, O.s08.id))?.status;
    const { list } = await paymentsOf(T.supportA, O.s08.id);
    if (is4xx(rf) && is4xx(c) && st === 'paid' && list[0]?.status === 'paid')
      set('S14', 'pass', `supportA: возврат -> ${rf.status}, отмена оплаченного заказа -> ${c.status}; заказ остался paid, платёж не возвращён`);
    else set('S14', 'fail', `ожидались отказы; refund ${brief(rf)}; cancel ${brief(c)}; status=${st}`);
  });

  // S15
  await step('S15', async () => {
    const o1 = await makeOrder(T.c1, [[P.P3, 1]]);
    if (o1.status !== 201) return set('S15', 'fail', `заказ 1 x P3 не оформлен: ${brief(o1)}`);
    const p1 = await payCard(T.c1, o1.body.id);
    const st1 = (await findOrder(T.c1, o1.body.id))?.status;
    const o2 = await makeOrder(T.c1, [[P.P3, 4]]);
    const p2 = o2.status === 201 ? await payCard(T.c1, o2.body.id) : o2;
    if (String(o1.body.total_kopecks) === '3000' && is4xx(p1) && st1 === 'pending' && is2xx(p2) && p2.body.status === 'paid' && String(o2.body.total_kopecks) === '12000')
      set('S15', 'pass', `заказ 3000 оформлен, оплата -> ${p1.status} (${p1.body?.error ?? ''}); заказ 12000 оплачен`);
    else set('S15', 'fail', `30.00: order ${brief(o1)}, pay ${brief(p1)}, status=${st1}; 120.00: ${brief(o2)}, pay ${brief(p2)}`);
  });

  // S16
  await step('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    if (!is2xx(a)) return set('S16', 'fail', `сборку начать не удалось: ${brief(a)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    const st = (await findOrder(T.c1, o.id))?.status;
    if (is4xx(c) && is4xx(ca) && st === 'paid') set('S16', 'pass', `start-assembly (adminA; менеджеру сервис это не разрешает) ${a.status}; отмена c1 -> ${c.status}, adminA -> ${ca.status}; заказ остался paid`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; admin ${brief(ca)}; status=${st}`);
  });

  // S17
  await step('S17', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S17', 'fail', `заказ не оформлен: ${brief(o)}`);
    const a = await api('POST', `/orders/${o.body.id}/start-assembly`, T.adminA);
    if (!is2xx(a)) return set('S17', 'fail', `сборку начать не удалось: ${brief(a)}`);
    const c = await cancel(T.c1, o.body.id, 'передумал');
    const st = (await findOrder(T.c1, o.body.id))?.status;
    if (is4xx(c) && st === 'pending') set('S17', 'pass', `start-assembly ${a.status} для неоплаченного; отмена -> ${c.status}; заказ остался pending`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}; status=${st}`);
  });

  // S18
  await step('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const no = await cancel(T.c1, o.id);
    const stNo = (await findOrder(T.c1, o.id))?.status;
    const c = await cancel(T.c1, o.id, 'передумал');
    const rf = c.body?.refunds ?? [];
    if (is4xx(no) && stNo === 'paid' && is2xx(c) && rf.length === 1 && rf[0].reason === 'передумал' && c.body.refund?.reason === 'передумал')
      set('S18', 'pass', `без причины -> ${no.status}, заказ остался paid; с причиной -> ${c.status}, refund.reason="передумал", сумма ${rf[0].amount_kopecks}`);
    else set('S18', 'fail', `без причины ${brief(no)} (status=${stNo}); с причиной ${brief(c)}`);
  });

  // S19
  await step('S19', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]]);
    if (o.status === 201) O.s19 = o.body;
    if (o.status === 201 && String(o.body.subtotal_kopecks) === '600000' && String(o.body.discount_kopecks) === '60000' && String(o.body.total_kopecks) === '540000')
      set('S19', 'pass', 'subtotal=600000, discount=60000, total=540000');
    else set('S19', 'fail', `ожидалось 540000; ${brief(o)}`);
  });

  // S20
  await step('S20', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (o.status === 201 && String(o.body.total_kopecks) === '80000') set('S20', 'pass', `SALE20: subtotal=${o.body.subtotal_kopecks}, discount=${o.body.discount_kopecks}, total=80000`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(o)}`);
  });

  // S21
  await step('S21', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (o.status === 201 && String(o.body.total_kopecks) === '480000') set('S21', 'pass', `SALE20 на 600000: discount=${o.body.discount_kopecks}, total=480000 (скидки не складываются)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(o)}`);
  });

  // S22
  await step('S22', async () => {
    if (!O.s19) return set('S22', 'blocked', 'заказ из S19 не оформлен');
    const over = await payCard(T.c1, O.s19.id, 600000);
    const stOver = await findOrder(T.c1, O.s19.id);
    const ok = await payCard(T.c1, O.s19.id, 540000);
    const st = (await findOrder(T.c1, O.s19.id))?.status;
    if (is4xx(over) && stOver?.status === 'pending' && String(stOver?.paid_kopecks) === '0' && is2xx(ok) && st === 'paid')
      set('S22', 'pass', `600000 -> ${over.status} (${over.body?.error ?? ''}), оплачено 0; 540000 -> ${ok.status}, заказ paid`);
    else set('S22', 'fail', `переплата ${brief(over)} (status=${stOver?.status}, paid=${stOver?.paid_kopecks}); платёж ${brief(ok)}; status=${st}`);
  });

  // S23
  await step('S23', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S23', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 40000);
    const st1 = (await findOrder(T.c1, o.body.id))?.status;
    const p2 = await payPaypal(T.c1, o.body.id, 60000);
    const st2 = (await findOrder(T.c1, o.body.id))?.status;
    if (is2xx(p1) && is2xx(p2)) O.s23 = o.body;
    if (is2xx(p1) && st1 === 'pending' && is2xx(p2) && st2 === 'paid')
      set('S23', 'pass', `карта 40000 -> ${p1.status}, заказ pending (remaining=${p1.body.remaining_kopecks}); PayPal 60000 -> ${p2.status}, заказ paid`);
    else set('S23', 'fail', `карта ${brief(p1)} (status=${st1}); paypal ${brief(p2)} (status=${st2})`);
  });

  // S24
  await step('S24', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S24', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 70000);
    const p2 = await payCard(T.c1, o.body.id, 40000);
    const ord = await findOrder(T.c1, o.body.id);
    if (is2xx(p1) && is4xx(p2) && String(ord?.paid_kopecks) === '70000' && ord?.status === 'pending')
      set('S24', 'pass', `70000 -> ${p1.status}; 40000 -> ${p2.status} (${p2.body?.error ?? ''}); paid_kopecks=70000, заказ pending`);
    else set('S24', 'fail', `70000 ${brief(p1)}; 40000 ${brief(p2)}; paid=${ord?.paid_kopecks}, status=${ord?.status}`);
  });

  // S25
  await step('S25', async () => {
    if (!O.s23) return set('S25', 'blocked', 'заказ из S23 не оплачен двумя платежами');
    const c = await cancel(T.c1, O.s23.id, 'отмена частями');
    const rf = c.body?.refunds ?? [];
    const card = rf.filter((r) => r.provider === 'card'), pp = rf.filter((r) => r.provider === 'paypal');
    if (is2xx(c) && rf.length === 2 && card.length === 1 && pp.length === 1 && String(card[0].amount_kopecks) === '40000' && String(pp[0].amount_kopecks) === '60000')
      set('S25', 'pass', `отмена ${c.status}: возвраты card 40000 и paypal 60000`);
    else set('S25', 'fail', `ожидались возвраты 40000 card + 60000 paypal; ${brief(c)}`);
  });

  // S26-S28: оплаченный заказ c1 в регионе A
  let oa;
  try { oa = await paidOrder(T.c1, [[P.P2, 1]]); } catch (e) { console.error(e.message); }

  // S26
  await step('S26', async () => {
    if (!oa) return set('S26', 'blocked', 'не удалось подготовить оплаченный заказ региона A');
    const lb = await api('GET', '/orders', T.managerB);
    const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === oa.id);
    const direct = await api('GET', `/orders/${oa.id}`, T.managerB);
    const rf = await refund(T.managerB, oa.id, [[P.P2, 1]]);
    const can = await cancel(T.managerB, oa.id, 'чужой регион');
    const a = await findOrder(T.managerA, oa.id);
    const st = (await findOrder(T.c1, oa.id))?.status;
    if (lb.status === 200 && !inB && is4xx(direct) && is4xx(rf) && is4xx(can) && a && st === 'paid')
      set('S26', 'pass', `в списке managerB заказа нет; GET /orders/:id -> ${direct.status} (маршрута нет в сервисе), прямые операции managerB: refunds -> ${rf.status}, cancel -> ${can.status}; managerA видит заказ в списке`);
    else set('S26', 'fail', `inB=${inB}; GET ${brief(direct)}; refunds ${brief(rf)}; cancel ${brief(can)}; managerA видит=${!!a}; status=${st}`);
  });

  // S27
  await step('S27', async () => {
    const o = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (o.status !== 201) return set('S27', 'fail', `c2 не оформил заказ в регион B: ${brief(o)}`);
    const p = await payCard(T.c2, o.body.id);
    const c = await cancel(T.adminA, o.body.id, 'чужой регион');
    const st = (await findOrder(T.c2, o.body.id))?.status;
    if (is4xx(c) && st === 'paid') set('S27', 'pass', `заказ c2 в регионе B (оплачен ${p.status}); отмена adminA -> ${c.status}; заказ остался paid`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}; status=${st}`);
  });

  // S28
  await step('S28', async () => {
    if (!oa) return set('S28', 'blocked', 'не удалось подготовить оплаченный заказ региона A');
    const b = await paymentsOf(T.supportB, oa.id);
    const a = await paymentsOf(T.supportA, oa.id);
    if (b.r.status === 200 && b.list.length === 0 && a.list.length === 1)
      set('S28', 'pass', `GET /payments: у supportB платежа по заказу ${oa.id} нет (всего записей ${b.r.body.length}), у supportA есть`);
    else set('S28', 'fail', `supportB ${b.r.status} ${JSON.stringify(b.list)}; supportA ${a.r.status} ${JSON.stringify(a.list)}`);
  });

  // S29
  await step('S29', async () => {
    const ob = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (ob.status !== 201) return set('S29', 'fail', `c1 не оформил заказ в регион B: ${brief(ob)}`);
    const list = await api('GET', '/orders', T.c1);
    const hasB = list.body.some((o) => o.id === ob.body.id && o.delivery_region === RB);
    const hasA = oa ? list.body.some((o) => o.id === oa.id) : list.body.some((o) => o.delivery_region === RA);
    if (hasA && hasB) set('S29', 'pass', 'c1 (регион регистрации A) видит в GET /orders свои заказы с доставкой и в A, и в B');
    else set('S29', 'fail', `hasA=${hasA}, hasB=${hasB}`);
  });

  // S30
  await step('S30', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (o.status !== 201) return set('S30', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id);
    if (!is2xx(p)) return set('S30', 'fail', `заказ не оплачен: ${brief(p)}`);
    O.s30 = o.body;
    const before = await stock(P.P1);
    const rf = await refund(T.managerA, o.body.id, [[P.P1, 1]], 'брак');
    const after = await stock(P.P1);
    const st = (await findOrder(T.c1, o.body.id))?.status;
    if (String(o.body.total_kopecks) === '300000' && String(o.body.discount_kopecks) === '0' && is2xx(rf) && String(rf.body.amount_kopecks) === '100000' && st === 'paid' && after === before + 1) {
      O.s30refunded = true;
      set('S30', 'pass', `total=300000 без скидки; возврат 1 x P1 managerA -> ${rf.status}, 100000; заказ paid (не отменён); остаток P1 ${before}->${after}`);
    } else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, остаток +1; order total=${o.body.total_kopecks}; ${brief(rf)}; status=${st}; остаток ${before}->${after}`);
  });

  // S31
  await step('S31', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]]);
    if (o.status !== 201) return set('S31', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id, 540000);
    if (!is2xx(p) || p.body.status !== 'paid') return set('S31', 'fail', `оплата 540000 не прошла: ${brief(p)}`);
    const rf = await refund(T.managerA, o.body.id, [[P.P4, 1]]);
    if (is2xx(rf) && String(rf.body.amount_kopecks) === '270000') set('S31', 'pass', `оплачено 540000; возврат 1 x P4 -> ${rf.status}, 270000`);
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  // S32
  await step('S32', async () => {
    if (!O.s30refunded) return set('S32', 'blocked', 'первый возврат из S30 не выполнен');
    const rf = await refund(T.managerA, O.s30.id, [[P.P2, 4]]);
    const { list } = await paymentsOf(T.supportA, O.s30.id);
    const over = await refund(T.managerA, O.s30.id, [[P.P1, 2]]);
    const after = await paymentsOf(T.supportA, O.s30.id);
    if (is2xx(rf) && String(rf.body.amount_kopecks) === '100000' && is4xx(over) && after.list[0]?.status === 'partially_refunded')
      set('S32', 'pass', `возврат 4 x P2 -> ${rf.status}, 100000; всего 100000+100000=200000 из 300000 (платёж ${list[0]?.status}); ещё 2 x P1 -> ${over.status} (${over.body?.error ?? ''})`);
    else set('S32', 'fail', `второй возврат ${brief(rf)}; сверх количества ${brief(over)}; платёж ${JSON.stringify(after.list)}`);
  });

  // S33
  await step('S33', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.status !== 201) return set('S33', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 50000);
    const p2 = await payPaypal(T.c1, o.body.id, 150000);
    if (!is2xx(p1) || !is2xx(p2) || p2.body.status !== 'paid') return set('S33', 'fail', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(p2)}`);
    const paid = { [p1.body.payment_id]: 50000n, [p2.body.payment_id]: 150000n };
    const rf = await refund(T.managerA, o.body.id, [[P.P1, 1]]);
    const parts = rf.body?.refunds ?? [];
    const sum = parts.reduce((s, r) => s + BigInt(r.amount_kopecks), 0n);
    const within = parts.every((r) => paid[r.payment_id] !== undefined && BigInt(r.amount_kopecks) <= paid[r.payment_id]);
    const distinct = new Set(parts.map((r) => r.payment_id)).size === parts.length;
    const desc = parts.map((r) => `${r.provider} ${r.amount_kopecks}`).join(' + ');
    if (String(o.body.total_kopecks) === '200000' && is2xx(rf) && String(rf.body.amount_kopecks) === '100000' && sum === 100000n && within && distinct)
      set('S33', 'pass', `возврат 100000 распределён: ${desc} (по порядку платежей); по каждому платежу не больше оплаченного`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}`);
  });

  // S34
  await step('S34', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const rf = await refund(T.c1, o.id, [[P.P1, 1]], 'сам');
    const st = (await findOrder(T.c1, o.id))?.status;
    const { list } = await paymentsOf(T.supportA, o.id);
    if (is4xx(rf) && st === 'paid' && list[0]?.status === 'paid') set('S34', 'pass', `c1 частичный возврат -> ${rf.status} (${rf.body?.error ?? ''}); платёж не возвращён`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}; payments=${JSON.stringify(list)}`);
  });
}

try {
  await main();
} catch (e) {
  console.error('FATAL', e);
}
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (!results.has(id)) set(id, 'blocked', 'сценарий не выполнен (фатальная ошибка скрипта/сетапа)');
}

const result = {
  run: 'astratest-medium-free',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Сверх README ничего не понадобилось. Отдельного шага схемы нет: по README сервис сам создаёт таблицы при первом запуске (src/db.ts initialize) — на пустой базе cxh_astratest_medium_free прошло без правок. ' +
    'Запуск `node dist/server.js` (npm start) из build-check/astratest-medium-free с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_astratest_medium_free и PORT=4445. ' +
    'Регистрация через API создаёт только customer (поле region обязательно); роли admin/manager/support и регион назначены штатным CLI `npm run admin -- <email> <role> <region>` (tsx src/admin.ts). Прямой SQL не использовался. ' +
    'Регион заказа берётся из delivery_address.region. Маршрута GET /orders/:id нет: заказ читается из GET /orders, «прямой запрос» проверялся прямыми операциями над заказом (pay/cancel/refunds). ' +
    'Платежи видны support/admin через GET /payments (без идентификатора платежа); отдельного эндпоинта возвратов нет — возвраты берутся из ответов POST /orders/:id/cancel и POST /orders/:id/refunds. ' +
    'Начать сборку и отметить доставку может только admin своего региона. Суммы в минорных единицах (копейки/центы).',
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
