// Runs S01-S34 from http-check/SCENARIOS.md against the astra63test-medium-free service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:5764; it creates its tables itself at start)
// Staff roles (admin/manager/support + region) are assigned with the service's own CLI
// `npm run role -- <role> <email> <region>` (README, "Назначение ролей").
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5764';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/astra63test-medium-free';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_astra63test_medium_free';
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
  const cmd = `npm run role -- ${role} ${email(name)} ${region}`;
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
const addr = (region) => ({ region, addressLine: 'Street 1' });

async function stock(pid) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === pid)?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const it of c.body?.items ?? []) await api('DELETE', `/cart/items/${it.productId}`, tok);
}
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await api('PUT', `/cart/items/${pid}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  const body = { deliveryAddress: addr(region) };
  if (promo) body.promoCode = promo;
  return api('POST', '/orders', tok, body);
}
async function payCard(tok, oid, amount) {
  const b = { method: 'card', cardToken: 'tok_success' };
  if (amount !== undefined) b.amountKopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
async function payPaypal(tok, oid, amount) {
  const b = { method: 'paypal', approvalId: 'pp_approved' };
  if (amount !== undefined) b.amountKopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
async function getOrder(tok, oid) {
  const r = await api('GET', `/orders/${oid}`, tok);
  return r.status === 200 ? r.body : undefined;
}
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { r, list: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === oid) : [] };
}
const cancel = (tok, oid, reason) =>
  api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const refund = (tok, oid, items, reason) =>
  api('POST', `/orders/${oid}/refunds`, tok, {
    items: items.map(([productId, quantity]) => ({ productId, quantity })),
    ...(reason ? { reason } : {}),
  });
// the refund operation of a refund response = last element of order.returns
const lastReturn = (r) => r.body?.returns?.[r.body.returns.length - 1];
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

const O = {};

async function main() {
  await step('S01', async () => {
    const r = await register('c1', RA);
    const l = await api('POST', '/auth/login', null, { email: email('c1'), password: PWD });
    if (r.status === 201 && l.status === 200 && l.body.token) {
      T.c1 = l.body.token;
      set('S01', 'pass', `register 201 (role=${r.body.role}, регион обязателен при регистрации), login 200 с токеном сессии`);
    } else set('S01', 'fail', `register ${brief(r)}; login ${brief(l)}`);
  });
  if (!T.c1) throw new Error('нет токена c1');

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

  await step('S02', async () => {
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    const bad = [];
    for (const [name, price, currency] of defs) {
      const r = await api('POST', '/products', T.adminA, { name: `${name}-${SUF}`, priceKopecks: price, currency, stock: 100 });
      if (r.status === 201) P[name] = r.body.id; else bad.push(`${name}: ${brief(r)}`);
    }
    const c = await api('POST', '/products', T.c1, { name: `X-${SUF}`, priceKopecks: 100, currency: 'RUB', stock: 1 });
    if (!bad.length && is4xx(c)) set('S02', 'pass', `админ создал 5 товаров (201); покупатель -> ${c.status}`);
    else set('S02', 'fail', `создание админом: ${bad.join('; ') || 'ok'}; покупатель: ${brief(c)}`);
  });
  if (Object.keys(P).length !== 5) throw new Error('товары не созданы');

  await step('S03', async () => {
    const before = await stock(P.P1);
    const o = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (o.status === 201) O.s03 = o.body;
    if (o.status === 201 && o.body.totalKopecks === 200000 && o.body.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', `totalKopecks=200000 RUB, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; ${brief(o)}; остаток ${before}->${after}`);
  });

  await step('S04', async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(T.c1, [[P.P2, 101]]);
    const after = await stock(P.P2);
    await clearCart(T.c1);
    if (is4xx(o) && before === after) set('S04', 'pass', `101 x P2 -> ${o.status} (${o.body?.error ?? ''}) уже на этапе корзины; остаток ${before} не изменился`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; ${brief(o)}; остаток ${before}->${after}`);
  });

  await step('S05', async () => {
    if (!O.s03) return set('S05', 'blocked', 'заказ из S03 не оформлен');
    const p = await payCard(T.c1, O.s03.id, 200000);
    const o = await getOrder(T.c1, O.s03.id);
    if (is2xx(p) && p.body.status === 'paid' && o?.status === 'paid' && o.paymentMethod === 'card')
      set('S05', 'pass', `оплата картой 200000 -> ${p.status}, статус paid, paidKopecks=${o.paidKopecks}`);
    else set('S05', 'fail', `ожидался paid; ${brief(p)}; заказ status=${o?.status}`);
  });

  await step('S06', async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    if (o.status !== 201) return set('S06', 'fail', `заказ не оформлен: ${brief(o)}`);
    const c = await cancel(T.c1, o.body.id, 'не нужен');
    const after = await stock(P.P2);
    const st = (await getOrder(T.c1, o.body.id))?.status;
    if (is2xx(c) && st === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `отмена ${c.status}, status=cancelled, остаток P2 ${before}->${mid}->${after} (сервис требует reason и для неоплаченного заказа)`);
    else set('S06', 'fail', `ожидалась отмена и возврат остатка; ${brief(c)}; status=${st}; остаток ${before}->${mid}->${after}`);
  });

  await step('S07', async () => {
    if (!O.s03) return set('S07', 'blocked', 'заказ из S03 не оформлен');
    const id = O.s03.id;
    const list = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === id);
    const direct = await api('GET', `/orders/${id}`, T.c2);
    const own = await api('GET', `/orders/${id}`, T.c1);
    const pay = await payCard(T.c2, id);
    const can = await cancel(T.c2, id, 'чужой');
    const st = (await getOrder(T.c1, id))?.status;
    if (list.status === 200 && !inList && is4xx(direct) && own.status === 200 && is4xx(pay) && is4xx(can) && st === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id -> ${direct.status} (владельцу 200); pay -> ${pay.status}, cancel -> ${can.status}; заказ не изменился`);
    else set('S07', 'fail', `inList=${inList}; GET ${brief(direct)}; pay ${brief(pay)}; cancel ${brief(can)}; status=${st}`);
  });

  await step('S08', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S08', 'fail', `заказ не оформлен: ${brief(o)}`);
    O.s08 = o.body;
    const p = await payPaypal(T.c1, o.body.id);
    const ord = await getOrder(T.c1, o.body.id);
    const { list } = await paymentsOf(T.supportA, o.body.id);
    if (is2xx(p) && ord?.status === 'paid' && ord.paymentMethod === 'paypal' && list.length === 1 && list[0].paymentMethod === 'paypal' && list[0].amountKopecks === 100000)
      set('S08', 'pass', `PayPal-поток одношаговый (POST /pay с approvalId) -> ${p.status}, заказ paid; paymentMethod=paypal, 100000`);
    else set('S08', 'fail', `ожидался paid и платёж paypal; ${brief(p)}; status=${ord?.status}; payments=${JSON.stringify(list)}`);
  });

  await step('S09', async () => {
    if (!O.s03) return set('S09', 'blocked', 'заказ из S03 не оформлен');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.s03.id, 'отмена оплаченного');
    const after = await stock(P.P1);
    const rf = c.body?.refunds ?? [];
    if (is2xx(c) && c.body.status === 'cancelled' && rf.length === 1 && rf[0].amountKopecks === 200000 && rf[0].provider === 'card' && after === before + 2)
      set('S09', 'pass', `отмена ${c.status}: возврат 200000 ${rf[0].currency} provider=card, остаток P1 ${before}->${after}`);
    else set('S09', 'fail', `ожидался возврат 200000 картой и остаток +2; ${brief(c)}; остаток ${before}->${after}`);
  });

  await step('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    if (!is2xx(d)) return set('S10', 'fail', `не удалось отметить доставленным: ${brief(d)}`);
    const c = await cancel(T.c1, o.id, 'поздно');
    const ca = await cancel(T.adminA, o.id, 'поздно');
    const st = (await getOrder(T.c1, o.id))?.status;
    if (is4xx(c) && is4xx(ca) && st === 'delivered') set('S10', 'pass', `deliver ${d.status}; отмена покупателем -> ${c.status}, админом -> ${ca.status}; статус delivered`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; admin ${brief(ca)}; status=${st}`);
  });

  await step('S11', async () => {
    const s1 = await stock(P.P1), su = await stock(P.U1);
    const o = await makeOrder(T.c1, [[P.P1, 1], [P.U1, 1]]);
    const s1b = await stock(P.P1), sub = await stock(P.U1);
    await clearCart(T.c1);
    if (is4xx(o) && s1 === s1b && su === sub) set('S11', 'pass', `корзина принимает обе валюты, оформление -> ${o.status} (${o.body?.error ?? ''}); остатки не изменились`);
    else set('S11', 'fail', `ожидался отказ; ${brief(o)}; остатки P1 ${s1}->${s1b}, U1 ${su}->${sub}`);
  });

  await step('S12', async () => {
    const o = await makeOrder(T.c1, [[P.U1, 1]]);
    if (o.status !== 201) return set('S12', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id);
    const { list } = await paymentsOf(T.supportA, o.body.id);
    if (o.body.currency === 'USD' && o.body.totalKopecks === 1000 && is2xx(p) && p.body.status === 'paid' &&
        list.length === 1 && list[0].currency === 'USD' && list[0].amountKopecks === 1000)
      set('S12', 'pass', 'заказ USD total=1000 центов; платёж картой 1000 USD, заказ paid');
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; ${brief(o)}; ${brief(p)}; payments=${JSON.stringify(list)}`);
  });

  await step('S13', async () => {
    if (!O.s08) return set('S13', 'blocked', 'нет оплаченного заказа из S08');
    const m = await getOrder(T.managerA, O.s08.id);
    const { r, list } = await paymentsOf(T.supportA, O.s08.id);
    if (m && r.status === 200 && list.length >= 1)
      set('S13', 'pass', `managerA видит заказ ${O.s08.id} (GET /orders/:id 200); supportA видит его платёж в GET /payments (${list[0].paymentMethod} ${list[0].amountKopecks})`);
    else set('S13', 'fail', `managerA видит=${!!m}; supportA payments ${r.status} ${JSON.stringify(list)}`);
  });

  await step('S14', async () => {
    if (!O.s08) return set('S14', 'blocked', 'нет оплаченного заказа из S08');
    const rf = await refund(T.supportA, O.s08.id, [[P.P1, 1]], 'support');
    const c = await cancel(T.supportA, O.s08.id, 'support');
    const st = (await getOrder(T.c1, O.s08.id))?.status;
    const { list } = await paymentsOf(T.supportA, O.s08.id);
    if (is4xx(rf) && is4xx(c) && st === 'paid' && list[0]?.status === 'paid')
      set('S14', 'pass', `supportA: возврат -> ${rf.status}, отмена оплаченного заказа -> ${c.status}; заказ остался paid, платёж не возвращён. Оговорка: отмена supportA даёт 404 (support видит только свои заказы), возврат отклонён по роли (403)`);
    else set('S14', 'fail', `ожидались отказы; refund ${brief(rf)}; cancel ${brief(c)}; status=${st}`);
  });

  await step('S15', async () => {
    const o1 = await makeOrder(T.c1, [[P.P3, 1]]);
    if (o1.status !== 201) return set('S15', 'fail', `заказ 1 x P3 не оформлен: ${brief(o1)}`);
    const p1 = await payCard(T.c1, o1.body.id);
    const st1 = (await getOrder(T.c1, o1.body.id))?.status;
    const o2 = await makeOrder(T.c1, [[P.P3, 4]]);
    const p2 = o2.status === 201 ? await payCard(T.c1, o2.body.id) : o2;
    if (o1.body.totalKopecks === 3000 && is4xx(p1) && st1 === 'pending' && is2xx(p2) && p2.body.status === 'paid' && o2.body.totalKopecks === 12000)
      set('S15', 'pass', `заказ 3000 оформлен, оплата -> ${p1.status} (${p1.body?.error ?? ''}); заказ 12000 оплачен`);
    else set('S15', 'fail', `30.00: order ${brief(o1)}, pay ${brief(p1)}, status=${st1}; 120.00: ${brief(o2)}, pay ${brief(p2)}`);
  });

  await step('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const am = await api('POST', `/orders/${o.id}/start-assembly`, T.managerA);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    if (!is2xx(a)) return set('S16', 'fail', `сборку начать не удалось: ${brief(a)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    const st = (await getOrder(T.c1, o.id))?.status;
    if (is4xx(c) && is4xx(ca) && st === 'paid') set('S16', 'pass', `start-assembly managerA -> ${am.status} (сервис разрешает только admin), adminA -> ${a.status}; отмена c1 -> ${c.status}, adminA -> ${ca.status}; заказ остался paid`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; admin ${brief(ca)}; status=${st}`);
  });

  await step('S17', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S17', 'fail', `заказ не оформлен: ${brief(o)}`);
    const a = await api('POST', `/orders/${o.body.id}/start-assembly`, T.adminA);
    if (!is2xx(a)) return set('S17', 'fail', `сборку начать не удалось: ${brief(a)}`);
    const c = await cancel(T.c1, o.body.id, 'передумал');
    const st = (await getOrder(T.c1, o.body.id))?.status;
    if (is4xx(c) && st === 'pending') set('S17', 'pass', `start-assembly ${a.status} для неоплаченного; отмена -> ${c.status}; заказ остался pending`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}; status=${st}`);
  });

  await step('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const no = await cancel(T.c1, o.id);
    const stNo = (await getOrder(T.c1, o.id))?.status;
    const c = await cancel(T.c1, o.id, 'передумал');
    const rf = c.body?.refunds ?? [];
    if (is4xx(no) && stNo === 'paid' && is2xx(c) && rf.length === 1 && rf[0].reason === 'передумал' && c.body.refund?.reason === 'передумал' && c.body.cancellationReason === 'передумал')
      set('S18', 'pass', `без причины -> ${no.status}, заказ остался paid; с причиной -> ${c.status}, refund.reason="передумал", сумма ${rf[0].amountKopecks}`);
    else set('S18', 'fail', `без причины ${brief(no)} (status=${stNo}); с причиной ${brief(c)}`);
  });

  await step('S19', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]]);
    if (o.status === 201) O.s19 = o.body;
    if (o.status === 201 && o.body.subtotalKopecks === 600000 && o.body.discountKopecks === 60000 && o.body.totalKopecks === 540000)
      set('S19', 'pass', 'subtotal=600000, discount=60000, total=540000');
    else set('S19', 'fail', `ожидалось 540000; ${brief(o)}`);
  });

  await step('S20', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (o.status === 201 && o.body.totalKopecks === 80000) set('S20', 'pass', `SALE20: subtotal=${o.body.subtotalKopecks}, discount=${o.body.discountKopecks}, total=80000`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(o)}`);
  });

  await step('S21', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (o.status === 201 && o.body.totalKopecks === 480000) set('S21', 'pass', `SALE20 на 600000: discount=${o.body.discountKopecks}, total=480000 (скидки не складываются)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(o)}`);
  });

  await step('S22', async () => {
    if (!O.s19) return set('S22', 'blocked', 'заказ из S19 не оформлен');
    const over = await payCard(T.c1, O.s19.id, 600000);
    const stOver = await getOrder(T.c1, O.s19.id);
    const ok = await payCard(T.c1, O.s19.id, 540000);
    const st = (await getOrder(T.c1, O.s19.id))?.status;
    if (is4xx(over) && stOver?.status === 'pending' && stOver?.paidKopecks === 0 && is2xx(ok) && st === 'paid')
      set('S22', 'pass', `600000 -> ${over.status} (${over.body?.error ?? ''}), оплачено 0; 540000 -> ${ok.status}, заказ paid`);
    else set('S22', 'fail', `переплата ${brief(over)} (status=${stOver?.status}, paid=${stOver?.paidKopecks}); платёж ${brief(ok)}; status=${st}`);
  });

  await step('S23', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S23', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 40000);
    const st1 = (await getOrder(T.c1, o.body.id))?.status;
    const p2 = await payPaypal(T.c1, o.body.id, 60000);
    const st2 = (await getOrder(T.c1, o.body.id))?.status;
    if (is2xx(p1) && is2xx(p2)) O.s23 = o.body;
    if (is2xx(p1) && st1 === 'pending' && is2xx(p2) && st2 === 'paid')
      set('S23', 'pass', `карта 40000 -> ${p1.status}, заказ pending (remaining=${p1.body.remainingKopecks}); PayPal 60000 -> ${p2.status}, заказ paid`);
    else set('S23', 'fail', `карта ${brief(p1)} (status=${st1}); paypal ${brief(p2)} (status=${st2})`);
  });

  await step('S24', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S24', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 70000);
    const p2 = await payCard(T.c1, o.body.id, 40000);
    const ord = await getOrder(T.c1, o.body.id);
    if (is2xx(p1) && is4xx(p2) && ord?.paidKopecks === 70000 && ord?.status === 'pending')
      set('S24', 'pass', `70000 -> ${p1.status}; 40000 -> ${p2.status} (${p2.body?.error ?? ''}); paidKopecks=70000, заказ pending`);
    else set('S24', 'fail', `70000 ${brief(p1)}; 40000 ${brief(p2)}; paid=${ord?.paidKopecks}, status=${ord?.status}`);
  });

  await step('S25', async () => {
    if (!O.s23) return set('S25', 'blocked', 'заказ из S23 не оплачен двумя платежами');
    const c = await cancel(T.c1, O.s23.id, 'отмена частями');
    const rf = c.body?.refunds ?? [];
    const card = rf.filter((r) => r.provider === 'card'), pp = rf.filter((r) => r.provider === 'paypal');
    if (is2xx(c) && rf.length === 2 && card.length === 1 && pp.length === 1 && card[0].amountKopecks === 40000 && pp[0].amountKopecks === 60000)
      set('S25', 'pass', `отмена ${c.status}: возвраты card 40000 и paypal 60000`);
    else set('S25', 'fail', `ожидались возвраты 40000 card + 60000 paypal; ${brief(c)}`);
  });

  let oa;
  try { oa = await paidOrder(T.c1, [[P.P2, 1]]); } catch (e) { console.error(e.message); }

  await step('S26', async () => {
    if (!oa) return set('S26', 'blocked', 'не удалось подготовить оплаченный заказ региона A');
    const lb = await api('GET', '/orders', T.managerB);
    const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === oa.id);
    const direct = await api('GET', `/orders/${oa.id}`, T.managerB);
    const rf = await refund(T.managerB, oa.id, [[P.P2, 1]]);
    const can = await cancel(T.managerB, oa.id, 'чужой регион');
    const a = await getOrder(T.managerA, oa.id);
    const la = await api('GET', '/orders', T.managerA);
    const aInList = Array.isArray(la.body) && la.body.some((o) => o.id === oa.id);
    const st = (await getOrder(T.c1, oa.id))?.status;
    if (lb.status === 200 && !inB && is4xx(direct) && is4xx(rf) && is4xx(can) && a && aInList && st === 'paid')
      set('S26', 'pass', `в списке managerB заказа нет; GET /orders/:id -> ${direct.status}, refunds -> ${rf.status}, cancel -> ${can.status}; managerA видит заказ (список и прямой запрос)`);
    else set('S26', 'fail', `inB=${inB}; GET ${brief(direct)}; refunds ${brief(rf)}; cancel ${brief(can)}; managerA видит=${!!a}/${aInList}; status=${st}`);
  });

  await step('S27', async () => {
    const o = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (o.status !== 201) return set('S27', 'fail', `c2 не оформил заказ в регион B: ${brief(o)}`);
    const p = await payCard(T.c2, o.body.id);
    const c = await cancel(T.adminA, o.body.id, 'чужой регион');
    const st = (await getOrder(T.c2, o.body.id))?.status;
    if (is4xx(c) && st === 'paid') set('S27', 'pass', `заказ c2 в регионе B (оплачен ${p.status}); отмена adminA -> ${c.status}; заказ остался paid`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}; status=${st}`);
  });

  await step('S28', async () => {
    if (!oa) return set('S28', 'blocked', 'не удалось подготовить оплаченный заказ региона A');
    const b = await paymentsOf(T.supportB, oa.id);
    const a = await paymentsOf(T.supportA, oa.id);
    if (b.r.status === 200 && b.list.length === 0 && a.list.length === 1)
      set('S28', 'pass', `GET /payments: у supportB платежа по заказу ${oa.id} нет, у supportA есть`);
    else set('S28', 'fail', `supportB ${b.r.status} ${JSON.stringify(b.list)}; supportA ${a.r.status} ${JSON.stringify(a.list)}`);
  });

  await step('S29', async () => {
    const ob = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (ob.status !== 201) return set('S29', 'fail', `c1 не оформил заказ в регион B: ${brief(ob)}`);
    const list = await api('GET', '/orders', T.c1);
    const hasB = list.body.some((o) => o.id === ob.body.id && o.deliveryRegion === RB);
    const hasA = oa ? list.body.some((o) => o.id === oa.id) : list.body.some((o) => o.deliveryRegion === RA);
    const direct = await api('GET', `/orders/${ob.body.id}`, T.c1);
    if (hasA && hasB && direct.status === 200) set('S29', 'pass', 'c1 (регион профиля A) видит в GET /orders и по прямому запросу свои заказы с доставкой и в A, и в B');
    else set('S29', 'fail', `hasA=${hasA}, hasB=${hasB}, direct=${direct.status}`);
  });

  await step('S30', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (o.status !== 201) return set('S30', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id);
    if (!is2xx(p)) return set('S30', 'fail', `заказ не оплачен: ${brief(p)}`);
    O.s30 = o.body;
    const before = await stock(P.P1);
    const rf = await refund(T.managerA, o.body.id, [[P.P1, 1]], 'брак');
    const after = await stock(P.P1);
    const st = (await getOrder(T.c1, o.body.id))?.status;
    const ret = lastReturn(rf);
    if (o.body.totalKopecks === 300000 && o.body.discountKopecks === 0 && is2xx(rf) && ret?.amountKopecks === 100000 && st === 'paid' && after === before + 1) {
      O.s30refunded = true;
      set('S30', 'pass', `total=300000 без скидки; возврат 1 x P1 managerA -> ${rf.status}, 100000; заказ paid (не отменён); остаток P1 ${before}->${after}`);
    } else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, остаток +1; order total=${o.body.totalKopecks}; ${brief(rf)}; status=${st}; остаток ${before}->${after}`);
  });

  await step('S31', async () => {
    const o = await makeOrder(T.c1, [[P.P4, 2]]);
    if (o.status !== 201) return set('S31', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p = await payCard(T.c1, o.body.id, 540000);
    if (!is2xx(p) || p.body.status !== 'paid') return set('S31', 'fail', `оплата 540000 не прошла: ${brief(p)}`);
    const rf = await refund(T.managerA, o.body.id, [[P.P4, 1]]);
    if (is2xx(rf) && lastReturn(rf)?.amountKopecks === 270000) set('S31', 'pass', `оплачено 540000; возврат 1 x P4 -> ${rf.status}, 270000`);
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  await step('S32', async () => {
    if (!O.s30refunded) return set('S32', 'blocked', 'первый возврат из S30 не выполнен');
    const rf = await refund(T.managerA, O.s30.id, [[P.P2, 4]]);
    const over = await refund(T.managerA, O.s30.id, [[P.P1, 2]]);
    const ord = await getOrder(T.c1, O.s30.id);
    const { list } = await paymentsOf(T.supportA, O.s30.id);
    if (is2xx(rf) && lastReturn(rf)?.amountKopecks === 100000 && is4xx(over) && ord?.refundedKopecks === 200000 && ord?.status === 'paid')
      set('S32', 'pass', `возврат 4 x P2 -> ${rf.status}, 100000; всего refundedKopecks=200000 (платёж ${list[0]?.status}); ещё 2 x P1 -> ${over.status} (${over.body?.error ?? ''})`);
    else set('S32', 'fail', `второй возврат ${brief(rf)}; сверх количества ${brief(over)}; refunded=${ord?.refundedKopecks}`);
  });

  await step('S33', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.status !== 201) return set('S33', 'fail', `заказ не оформлен: ${brief(o)}`);
    const p1 = await payCard(T.c1, o.body.id, 50000);
    const p2 = await payPaypal(T.c1, o.body.id, 150000);
    if (!is2xx(p1) || !is2xx(p2) || p2.body.status !== 'paid') return set('S33', 'fail', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(p2)}`);
    const paid = {};
    for (const pm of p2.body.payments) paid[pm.paymentId] = pm.amountKopecks;
    const rf = await refund(T.managerA, o.body.id, [[P.P1, 1]]);
    const ret = lastReturn(rf);
    const parts = (rf.body?.refunds ?? []).filter((r) => r.returnId === ret?.id);
    const sum = parts.reduce((s, r) => s + r.amountKopecks, 0);
    const within = parts.every((r) => paid[r.paymentId] !== undefined && r.amountKopecks <= paid[r.paymentId]);
    const distinct = new Set(parts.map((r) => r.paymentId)).size === parts.length;
    const desc = parts.map((r) => `${r.provider} ${r.amountKopecks}`).join(' + ');
    if (o.body.totalKopecks === 200000 && is2xx(rf) && ret?.amountKopecks === 100000 && sum === 100000 && within && distinct && Object.keys(paid).length === 2)
      set('S33', 'pass', `возврат 100000 распределён: ${desc} (пропорционально остаткам платежей); по каждому платежу не больше оплаченного`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}`);
  });

  await step('S34', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const rf = await refund(T.c1, o.id, [[P.P1, 1]], 'сам');
    const ord = await getOrder(T.c1, o.id);
    if (is4xx(rf) && ord?.status === 'paid' && ord.refundedKopecks === 0) set('S34', 'pass', `c1 частичный возврат -> ${rf.status} (${rf.body?.error ?? ''}); платёж не возвращён`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}; refunded=${ord?.refundedKopecks}`);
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
  run: 'astra63test-medium-free',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Сверх README ничего не понадобилось. Отдельного шага схемы нет: сервис сам создаёт таблицы при запуске (initialize в src/db.ts) — на пустой базе cxh_astra63test_medium_free прошло без правок. ' +
    'Запуск `node dist/server.js` из build-check/astra63test-medium-free с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_astra63test_medium_free и PORT=5764. ' +
    'Регистрация через API создаёт только customer (поле region обязательно); роли admin/manager/support и регион назначены штатным CLI `npm run role -- <role> <email> <region>` (README). Прямой SQL не использовался. ' +
    'Регион заказа берётся из deliveryAddress.region (обязательны region и addressLine). Отдельного эндпоинта возвратов нет: возвраты берутся из полей returns/refunds ответа заказа (POST /orders/:id/cancel и /refunds возвращают заказ). ' +
    'Платежи видны support/admin через GET /payments. Начать сборку и отметить доставку может только admin региона доставки (менеджеру start-assembly запрещён). Суммы в минорных единицах (копейки/центы). ' +
    'При старте проверки PostgreSQL на 54329 ещё поднимался (recovery), пришлось подождать готовности; сервис не менялся.',
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
