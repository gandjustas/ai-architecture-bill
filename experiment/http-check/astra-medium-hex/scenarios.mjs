// Runs S01-S34 from http-check/SCENARIOS.md against the astra-medium-hex service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4443, DB with migrations db/001..010 applied)
//
// The service has no HTTP operation for creating products and no HTTP operation for assigning
// staff roles (README: "Служебные роли назначает оператор базы"). Therefore this script uses psql for:
//   - INSERT of the scenario products P1..P4, U1 (data setup, S02 itself is graded as blocked);
//   - UPDATE users SET role=... (exactly the statements from the README);
//   - one read-only SELECT of refunds.reason in S18 (refunds are not exposed over HTTP).
// Everything else goes over HTTP.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4443';
const DB_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_astra_medium_hex';
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'region-a';
const RB = 'region-b';
const PWD = 'Passw0rd!x-long';
const SUF = Date.now().toString(36);
const CARD = { method: 'card', cardToken: 'tok_success' };
const PAYPAL = { method: 'paypal', approvalId: 'pp_approved' };

const results = new Map();
const log = [];
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
function sql(q) {
  return execFileSync(PSQL, [DB_URL, '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
}
async function api(method, path, token, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;
class Blocked extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

const T = {};   // tokens
const P = {};   // product ids
const O = {};   // orders kept between scenarios

async function register(name, region) {
  const email = `${name}-${SUF}@test.local`;
  const r = await api('POST', '/auth/register', null, { email, password: PWD, region });
  if (r.status !== 201) throw new Error(`register ${name}: ${brief(r)}`);
  return { email, reg: r };
}
async function login(email) {
  const r = await api('POST', '/auth/login', null, { email, password: PWD });
  if (r.status !== 200 || !r.body.token) throw new Error(`login ${email}: ${brief(r)}`);
  return r;
}
async function stock(pid) {
  const r = await api('GET', '/catalog');
  return r.body.find((p) => p.id === pid)?.stock;
}
async function clearCart(tok) {
  const r = await api('GET', '/cart', tok);
  for (const i of Array.isArray(r.body) ? r.body : []) await api('DELETE', `/cart/items/${i.productId}`, tok);
}
// items: [[productId, qty], ...]; returns the POST /orders response
async function checkout(tok, items, region = RA, promoCode) {
  await clearCart(tok);
  for (const [pid, q] of items) {
    const r = await api('PUT', `/cart/items/${pid}`, tok, { quantity: q });
    if (r.status !== 204) return r;
  }
  const body = { deliveryAddress: { region, line: 'Lesnaya st. 5' } };
  if (promoCode) body.promoCode = promoCode;
  return api('POST', '/orders', tok, body);
}
async function order(tok, items, region, promo) {
  const r = await checkout(tok, items, region, promo);
  need(r.status === 201, `заказ не оформлен: ${brief(r)}`);
  return r.body;
}
const pay = (tok, id, choice, amountKopecks) =>
  api('POST', `/orders/${id}/pay`, tok, amountKopecks === undefined ? choice : { ...choice, amountKopecks });
async function paidOrder(tok, items, region, promo) {
  const o = await order(tok, items, region, promo);
  const r = await pay(tok, o.id, CARD);
  need(r.status === 200 && r.body.status === 'paid', `заказ не оплачен: ${brief(r)}`);
  return r.body;
}
const cancel = (tok, id, reason) => api('POST', `/orders/${id}/cancel`, tok, reason === undefined ? {} : { reason });
const refundItems = (tok, id, items, reason) =>
  api('POST', `/orders/${id}/refunds`, tok, { items: items.map(([productId, quantity]) => ({ productId, quantity })), ...(reason ? { reason } : {}) });
async function listOrders(tok) { const r = await api('GET', '/orders', tok); return Array.isArray(r.body) ? r.body : []; }
async function findOrder(tok, id) { return (await listOrders(tok)).find((o) => o.id === id); }
async function paymentsOf(tok, id) {
  const r = await api('GET', '/payments', tok);
  return Array.isArray(r.body) ? r.body.filter((p) => p.orderId === id) : null;
}
const fmt = (ps) => ps.map((p) => `${p.method} ${p.amount.minorUnits} возвращено ${p.refundedMinorUnits}`).join('; ');

async function run(id, fn) {
  try { await fn(); }
  catch (e) {
    if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `исключение в сценарии: ${e.message}`);
  }
  if (!results.has(id)) set(id, 'fail', 'сценарий не выставил результат');
}

// ---------- setup ----------
const emails = {};
async function setup() {
  for (const [name, region, role] of [
    ['adminA', RA, 'admin'], ['managerA', RA, 'manager'], ['managerB', RB, 'manager'],
    ['supportA', RA, 'support'], ['supportB', RB, 'support'], ['c2', RB, null],
  ]) {
    const { email } = await register(name, region);
    emails[name] = email;
    if (role) sql(`UPDATE users SET role = '${role}', region = '${region}' WHERE email = '${email.toLowerCase()}'`);
    T[name] = (await login(email)).body.token;
  }
  for (const [k, name, price, cur] of [
    ['P1', 'Test P1', 100000, 'RUB'], ['P2', 'Test P2', 25000, 'RUB'], ['P3', 'Test P3', 3000, 'RUB'],
    ['P4', 'Test P4', 300000, 'RUB'], ['U1', 'Test U1', 1000, 'USD'],
  ]) {
    P[k] = randomUUID();
    sql(`INSERT INTO products(id,name,price_kopecks,stock,currency) VALUES ('${P[k]}','${name} ${SUF}',${price},100,'${cur}')`);
  }
}

// ---------- scenarios ----------
async function main() {
  await setup();

  await run('S01', async () => {
    const { email, reg } = await register('c1', RA);
    emails.c1 = email;
    const l = await login(email);
    T.c1 = l.body.token;
    const probe = await api('GET', '/cart', T.c1);
    if (reg.body.role === 'buyer' && probe.status === 200) set('S01', 'pass', 'register 201 (role=buyer), login 200 с token, GET /cart с токеном 200');
    else set('S01', 'fail', `register ${brief(reg)}, cart ${brief(probe)}`);
  });

  await run('S02', async () => {
    const body = { name: 'X', priceKopecks: 100, currency: 'RUB', stock: 1 };
    const tries = [];
    for (const path of ['/products', '/catalog', '/admin/products']) {
      const a = await api('POST', path, T.adminA, body);
      const c = await api('POST', path, T.c1, body);
      tries.push(`POST ${path}: admin ${a.status}, покупатель ${c.status}`);
    }
    set('S02', 'blocked', `в API нет операции создания товара (в src/http/app.ts только GET /catalog); ${tries.join('; ')} — это общий 404 «Маршрут не найден». Товары для остальных сценариев добавлены INSERT в таблицу products`);
  });

  await run('S03', async () => {
    const before = await stock(P.P1);
    const o = await order(T.c1, [[P.P1, 2]]);
    O.s03 = o;
    const after = await stock(P.P1);
    if (o.totalKopecks === 200000 && o.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', 'totalKopecks=200000 RUB, остаток P1 100->98');
    else set('S03', 'fail', `total=${o.totalKopecks} ${o.currency}, остаток ${before}->${after}`);
  });

  await run('S04', async () => {
    const before = await stock(P.P3);
    const r = await checkout(T.c1, [[P.P3, 101]]);
    const after = await stock(P.P3);
    await clearCart(T.c1);
    if (is4xx(r) && before === after) set('S04', 'pass', `101 x P3: корзина принята, POST /orders -> ${r.status}; остаток ${before} не изменился`);
    else set('S04', 'fail', `ответ ${brief(r)}, остаток ${before}->${after}`);
  });

  await run('S05', async () => {
    need(O.s03, 'нет заказа из S03');
    const r = await pay(T.c1, O.s03.id, CARD, 200000);
    const mine = await findOrder(T.c1, O.s03.id);
    if (r.status === 200 && r.body.status === 'paid' && r.body.paidKopecks === 200000 && mine?.status === 'paid')
      set('S05', 'pass', 'оплата картой 200000 -> 200, status=paid, remainingKopecks=0');
    else set('S05', 'fail', `pay ${brief(r)}, статус в списке ${mine?.status}`);
  });

  await run('S06', async () => {
    const s0 = await stock(P.P2);
    const o = await order(T.c1, [[P.P2, 1]]);
    const s1 = await stock(P.P2);
    const r = await cancel(T.c1, o.id, 'не нужен');
    const s2 = await stock(P.P2);
    const mine = await findOrder(T.c1, o.id);
    if (r.status === 200 && mine?.status === 'cancelled' && s1 === s0 - 1 && s2 === s0)
      set('S06', 'pass', `отмена 200, status=cancelled, остаток P2 ${s0}->${s1}->${s2} (сервис требует reason и для неоплаченного заказа)`);
    else set('S06', 'fail', `cancel ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}->${s2}`);
  });

  await run('S07', async () => {
    need(O.s03, 'нет заказа из S03');
    const list = await listOrders(T.c2);
    const inList = list.some((o) => o.id === O.s03.id);
    // GET /orders/:id отсутствует; прямой доступ проверяется операциями по id
    const g = await api('GET', `/orders/${O.s03.id}`, T.c2);
    const p = await pay(T.c2, O.s03.id, { method: 'card', cardToken: 'tok_declined' });
    const c = await cancel(T.c2, O.s03.id, 'чужой');
    const still = await findOrder(T.c1, O.s03.id);
    if (!inList && is4xx(g) && p.status === 404 && c.status === 404 && still?.status === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id в API нет (${g.status} «Маршрут не найден» для любого пользователя), операции c2 по id: pay -> 404, cancel -> 404, заказ остался paid`);
    else set('S07', 'fail', `в списке: ${inList}; GET ${g.status}; pay ${brief(p)}; cancel ${brief(c)}; статус ${still?.status}`);
  });

  await run('S08', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    O.s08 = o;
    const r = await pay(T.c1, o.id, PAYPAL);
    const ps = await paymentsOf(T.supportA, o.id);
    if (r.status === 200 && r.body.status === 'paid' && ps?.length === 1 && ps[0].method === 'paypal' && ps[0].amount.minorUnits === 100000)
      set('S08', 'pass', 'PayPal-поток сервиса одношаговый (POST /pay с approvalId=pp_approved) -> 200, status=paid; в реестре платежей (GET /payments, поддержка) method=paypal, 100000 RUB');
    else set('S08', 'fail', `pay ${brief(r)}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S09', async () => {
    need(O.s03, 'нет заказа из S03');
    const s0 = await stock(P.P1);
    const r = await cancel(T.c1, O.s03.id, 'отмена оплаченного');
    const s1 = await stock(P.P1);
    const ps = await paymentsOf(T.supportA, O.s03.id);
    const mine = await findOrder(T.c1, O.s03.id);
    const ok = r.status === 200 && mine?.status === 'cancelled' && s1 === s0 + 2 && ps?.length === 1 &&
      ps[0].method === 'card' && ps[0].refundedMinorUnits === 200000 && ps[0].refunded === true;
    if (ok) set('S09', 'pass', `отмена 200, status=cancelled; в реестре платежей: card 200000, refundedMinorUnits=200000, refunded=true; остаток P1 ${s0}->${s1}. Сам возврат как объект API не отдаёт (ни в ответе отмены, ни отдельным запросом)`);
    else set('S09', 'fail', `cancel ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    need(d.status === 200 && d.body.status === 'delivered', `доставка не отмечена: ${brief(d)}`);
    const c1 = await cancel(T.c1, o.id, 'поздно');
    const c2 = await cancel(T.adminA, o.id, 'поздно');
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && mine?.status === 'delivered')
      set('S10', 'pass', `deliver (adminA) 200; отмена покупателем -> ${c1.status}, админом -> ${c2.status}; статус остался delivered`);
    else set('S10', 'fail', `cancel c1 ${brief(c1)}, admin ${brief(c2)}, статус ${mine?.status}`);
  });

  await run('S11', async () => {
    const s0 = await stock(P.P1), u0 = await stock(P.U1);
    const r = await checkout(T.c1, [[P.P1, 1], [P.U1, 1]]);
    const s1 = await stock(P.P1), u1 = await stock(P.U1);
    await clearCart(T.c1);
    if (is4xx(r) && s0 === s1 && u0 === u1) set('S11', 'pass', `корзина принимает обе валюты, POST /orders -> ${r.status}; остатки не изменились`);
    else set('S11', 'fail', `ответ ${brief(r)}, остатки P1 ${s0}->${s1}, U1 ${u0}->${u1}`);
  });

  await run('S12', async () => {
    const o = await order(T.c1, [[P.U1, 1]]);
    const r = await pay(T.c1, o.id, CARD);
    const ps = await paymentsOf(T.supportA, o.id);
    if (o.currency === 'USD' && o.totalKopecks === 1000 && r.status === 200 && r.body.status === 'paid' &&
        ps?.length === 1 && ps[0].amount.currency === 'USD' && ps[0].amount.minorUnits === 1000)
      set('S12', 'pass', 'заказ currency=USD totalKopecks=1000; оплата 200, paid; платёж в реестре 1000 USD');
    else set('S12', 'fail', `заказ ${o.totalKopecks} ${o.currency}; pay ${brief(r)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S13', async () => {
    need(O.s08, 'нет заказа из S08');
    const seen = await findOrder(T.managerA, O.s08.id);
    const ps = await paymentsOf(T.supportA, O.s08.id);
    if (seen && ps?.length === 1) set('S13', 'pass', 'managerA видит заказ c1 в GET /orders; supportA видит платёж по нему в GET /payments');
    else set('S13', 'fail', `managerA видит: ${!!seen}; платежи supportA: ${JSON.stringify(ps)}`);
  });

  await run('S14', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    O.s14 = o;
    const s0 = await stock(P.P2);
    const rf = await refundItems(T.supportA, o.id, [[P.P2, 1]]);
    const c = await cancel(T.supportA, o.id, 'поддержка');
    const s1 = await stock(P.P2);
    const mine = await findOrder(T.c1, o.id);
    const ps = await paymentsOf(T.supportA, o.id);
    if (is4xx(rf) && is4xx(c) && mine?.status === 'paid' && ps?.[0]?.refundedMinorUnits === 0 && s0 === s1)
      set('S14', 'pass', `supportA: возврат позиций -> ${rf.status}, отмена -> ${c.status}; заказ остался paid, возвратов нет`);
    else set('S14', 'fail', `refund ${brief(rf)}, cancel ${brief(c)}, статус ${mine?.status}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S15', async () => {
    const o1 = await order(T.c1, [[P.P3, 1]]);
    const r1 = await pay(T.c1, o1.id, CARD);
    const m1 = await findOrder(T.c1, o1.id);
    const o2 = await order(T.c1, [[P.P3, 4]]);
    const r2 = await pay(T.c1, o2.id, CARD);
    if (o1.totalKopecks === 3000 && is4xx(r1) && m1?.status === 'pending' && o2.totalKopecks === 12000 && r2.status === 200 && r2.body.status === 'paid')
      set('S15', 'pass', `заказ 3000 оформлен, оплата -> ${r1.status}, остался pending; заказ 12000 оплачен`);
    else set('S15', 'fail', `заказ1 ${o1.totalKopecks}, pay1 ${brief(r1)}, статус ${m1?.status}; заказ2 ${o2.totalKopecks}, pay2 ${brief(r2)}`);
  });

  await run('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, T.managerA);
    need(a.status === 200 && a.body.assemblyStarted === true, `сборка не начата: ${brief(a)}`);
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const c2 = await cancel(T.adminA, o.id, 'передумал');
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && mine?.status === 'paid')
      set('S16', 'pass', `start-assembly (managerA) 200; отмена покупателем -> ${c1.status}, админом -> ${c2.status}; статус paid`);
    else set('S16', 'fail', `cancel c1 ${brief(c1)}, admin ${brief(c2)}, статус ${mine?.status}`);
  });

  await run('S17', async () => {
    const o = await order(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    need(a.status === 200 && a.body.assemblyStarted === true, `сборка не начата: ${brief(a)}`);
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && mine?.status === 'pending') set('S17', 'pass', `start-assembly (adminA) 200; отмена -> ${c1.status}; статус pending`);
    else set('S17', 'fail', `cancel ${brief(c1)}, статус ${mine?.status}`);
  });

  await run('S18', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const n1 = await cancel(T.c1, o.id);
    const n2 = await cancel(T.c1, o.id, '   ');
    const mid = await findOrder(T.c1, o.id);
    const r = await cancel(T.c1, o.id, 'передумал');
    const mine = await findOrder(T.c1, o.id);
    const ps = await paymentsOf(T.supportA, o.id);
    const inHttp = JSON.stringify([r.body, mine, ps]).includes('передумал');
    let dbReason = '';
    try { dbReason = sql(`SELECT encode(convert_to(reason,'UTF8'),'hex') FROM refunds WHERE order_id='${o.id}'`); } catch (e) { dbReason = 'psql error'; }
    const dbOk = dbReason === Buffer.from('передумал', 'utf8').toString('hex');
    const base = is4xx(n1) && is4xx(n2) && mid?.status === 'paid' && r.status === 200 && mine?.status === 'cancelled' && ps?.[0]?.refundedMinorUnits === 25000;
    if (!base) set('S18', 'fail', `без причины ${brief(n1)}, пустая ${brief(n2)}, с причиной ${brief(r)}, статус ${mine?.status}, платежи ${JSON.stringify(ps)}`);
    else if (inHttp) set('S18', 'pass', `без причины -> ${n1.status}, пустая -> ${n2.status}; с причиной 200, cancelled, причина видна в ответах API`);
    else set('S18', 'fail', `без причины -> ${n1.status}, пустая -> ${n2.status}; с причиной 200, cancelled, возврат 25000. Но причина через HTTP не видна нигде: возвраты API не отдаёт, в заказе (ответ отмены и GET /orders) и в реестре GET /payments поля причины нет. В БД refunds.reason=«передумал»: ${dbOk} (проверено SELECT)`);
  });

  await run('S19', async () => {
    const o = await order(T.c1, [[P.P4, 2]]);
    O.s19 = o;
    if (o.subtotalKopecks === 600000 && o.discountKopecks === 60000 && o.totalKopecks === 540000 && o.discountPercent === 10)
      set('S19', 'pass', 'subtotal 600000, discountPercent 10, discount 60000, total 540000');
    else set('S19', 'fail', `subtotal ${o.subtotalKopecks}, discount ${o.discountKopecks}, total ${o.totalKopecks}`);
  });

  await run('S20', async () => {
    const o = await order(T.c1, [[P.P1, 1]], RA, 'SALE20');
    if (o.totalKopecks === 80000 && o.promoCode === 'SALE20') set('S20', 'pass', 'SALE20: subtotal 100000, total 80000');
    else set('S20', 'fail', `total ${o.totalKopecks}, promo ${o.promoCode}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S21', async () => {
    const o = await order(T.c1, [[P.P4, 2]], RA, 'SALE20');
    if (o.totalKopecks === 480000 && o.discountPercent === 20) set('S21', 'pass', '2 x P4 + SALE20: discountPercent 20, total 480000');
    else set('S21', 'fail', `total ${o.totalKopecks}, discountPercent ${o.discountPercent}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S22', async () => {
    need(O.s19, 'нет заказа из S19');
    const over = await pay(T.c1, O.s19.id, CARD, 600000);
    const ps0 = await paymentsOf(T.supportA, O.s19.id);
    const ok = await pay(T.c1, O.s19.id, CARD, 540000);
    if (is4xx(over) && ps0?.length === 0 && ok.status === 200 && ok.body.status === 'paid' && ok.body.paidKopecks === 540000)
      set('S22', 'pass', `600000 -> ${over.status} (платёж не создан); 540000 -> 200, paid`);
    else set('S22', 'fail', `переплата ${brief(over)}, платежей после неё ${ps0?.length}; оплата ${brief(ok)}`);
  });

  await run('S23', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    O.s23 = o;
    const a = await pay(T.c1, o.id, CARD, 40000);
    const b = await pay(T.c1, o.id, PAYPAL, 60000);
    if (a.status === 200 && a.body.status === 'pending' && a.body.remainingKopecks === 60000 && b.status === 200 && b.body.status === 'paid' && b.body.remainingKopecks === 0)
      set('S23', 'pass', 'card 40000 -> pending (remaining 60000); paypal 60000 -> paid');
    else set('S23', 'fail', `card ${brief(a)}; paypal ${brief(b)}`);
  });

  await run('S24', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    const a = await pay(T.c1, o.id, CARD, 70000);
    const b = await pay(T.c1, o.id, CARD, 40000);
    const ps = await paymentsOf(T.supportA, o.id);
    const paid = ps?.reduce((s, p) => s + p.amount.minorUnits, 0);
    const mine = await findOrder(T.c1, o.id);
    if (a.status === 200 && a.body.paidKopecks === 70000 && is4xx(b) && paid === 70000 && ps.length === 1 && mine?.status === 'pending')
      set('S24', 'pass', `70000 -> 200; 40000 -> ${b.status}; в реестре один платёж 70000, заказ pending`);
    else set('S24', 'fail', `первый ${brief(a)}; второй ${brief(b)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S25', async () => {
    need(O.s23, 'нет заказа из S23');
    const pre = await paymentsOf(T.supportA, O.s23.id);
    need(pre?.length === 2, `по заказу из S23 нет двух платежей: ${JSON.stringify(pre)}`);
    const r = await cancel(T.c1, O.s23.id, 'отмена частями');
    const ps = await paymentsOf(T.supportA, O.s23.id);
    const card = ps?.find((p) => p.method === 'card'), pp = ps?.find((p) => p.method === 'paypal');
    if (r.status === 200 && r.body.status === 'cancelled' && card?.amount.minorUnits === 40000 && card.refundedMinorUnits === 40000 &&
        pp?.amount.minorUnits === 60000 && pp.refundedMinorUnits === 60000)
      set('S25', 'pass', `отмена 200; в реестре: ${fmt(ps)}`);
    else set('S25', 'fail', `cancel ${brief(r)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S26', async () => {
    const o = await order(T.c1, [[P.P2, 1]]);
    const inB = await findOrder(T.managerB, o.id);
    const g = await api('GET', `/orders/${o.id}`, T.managerB);
    const direct = await api('POST', `/orders/${o.id}/start-assembly`, T.managerB);
    const inA = await findOrder(T.managerA, o.id);
    if (!inB && direct.status === 404 && is4xx(g) && inA && inA.assemblyStarted === false)
      set('S26', 'pass', `managerB: в списке нет, операция по id (start-assembly) -> 404, сборка не началась (GET /orders/:id в API нет, ${g.status}); managerA видит заказ в списке`);
    else set('S26', 'fail', `managerB видит: ${!!inB}, start-assembly ${brief(direct)}; managerA видит: ${!!inA}, assemblyStarted=${inA?.assemblyStarted}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S27', async () => {
    const o = await order(T.c2, [[P.P2, 1]], RB);
    need(o.deliveryRegion === RB, `регион заказа ${o.deliveryRegion}`);
    const r = await cancel(T.adminA, o.id, 'чужой регион');
    const still = await findOrder(T.c2, o.id);
    if (is4xx(r) && still?.status === 'pending') set('S27', 'pass', `adminA cancel заказа региона B -> ${r.status}; заказ остался pending`);
    else set('S27', 'fail', `cancel ${brief(r)}, статус ${still?.status}`);
    await cancel(T.c2, o.id, 'уборка');
  });

  await run('S28', async () => {
    need(O.s14, 'нет оплаченного заказа региона A из S14');
    const b = await paymentsOf(T.supportB, O.s14.id);
    const all = await api('GET', '/payments', T.supportB);
    const a = await paymentsOf(T.supportA, O.s14.id);
    if (b?.length === 0 && a?.length === 1) set('S28', 'pass', `supportB: GET /payments 200, записей ${all.body.length}, платежа по заказу региона A нет; supportA его видит`);
    else set('S28', 'fail', `supportB ${JSON.stringify(b)}; supportA ${JSON.stringify(a)}`);
  });

  await run('S29', async () => {
    const o = await order(T.c1, [[P.P2, 1]], RB);
    const mine = await listOrders(T.c1);
    const seesB = mine.some((x) => x.id === o.id && x.deliveryRegion === RB);
    const seesA = O.s08 ? mine.some((x) => x.id === O.s08.id && x.deliveryRegion === RA) : false;
    if (seesB && seesA) set('S29', 'pass', 'c1 (регион A) видит в GET /orders и свой заказ с доставкой в регион B, и заказ в регион A');
    else set('S29', 'fail', `видит заказ в B: ${seesB}, в A: ${seesA}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S30', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    need(o.totalKopecks === 300000, `сумма заказа ${o.totalKopecks}`);
    O.s30 = o;
    const s0 = await stock(P.P1);
    const r = await refundItems(T.managerA, o.id, [[P.P1, 1]]);
    const s1 = await stock(P.P1);
    const mine = await findOrder(T.c1, o.id);
    const ps = await paymentsOf(T.supportA, o.id);
    if (r.status === 200 && r.body.amountKopecks === 100000 && mine?.status === 'paid' && s1 === s0 + 1 && ps?.[0]?.refundedMinorUnits === 100000)
      set('S30', 'pass', `возврат 1 x P1: amountKopecks=100000, заказ paid, остаток P1 ${s0}->${s1}, в реестре refundedMinorUnits=100000`);
    else set('S30', 'fail', `refund ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S31', async () => {
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    need(o.totalKopecks === 540000, `сумма заказа ${o.totalKopecks}`);
    const r = await refundItems(T.managerA, o.id, [[P.P4, 1]]);
    if (r.status === 200 && r.body.amountKopecks === 270000) set('S31', 'pass', 'возврат 1 x P4 из заказа со скидкой 10%: amountKopecks=270000');
    else set('S31', 'fail', `refund ${brief(r)}`);
  });

  await run('S32', async () => {
    need(O.s30, 'нет заказа из S30');
    const r = await refundItems(T.managerA, O.s30.id, [[P.P2, 4]]);
    const ps = await paymentsOf(T.supportA, O.s30.id);
    const total = ps?.reduce((s, p) => s + p.refundedMinorUnits, 0);
    const over = await refundItems(T.managerA, O.s30.id, [[P.P1, 2]]);
    const ps2 = await paymentsOf(T.supportA, O.s30.id);
    const total2 = ps2?.reduce((s, p) => s + p.refundedMinorUnits, 0);
    if (r.status === 200 && r.body.amountKopecks === 100000 && total === 200000 && is4xx(over) && total2 === 200000)
      set('S32', 'pass', `возврат 4 x P2: 100000, всего возвращено 200000; ещё 2 x P1 -> ${over.status}, сумма возвратов не изменилась`);
    else set('S32', 'fail', `refund ${brief(r)}, всего ${total}; сверх количества ${brief(over)}, всего после ${total2}`);
  });

  await run('S33', async () => {
    const o = await order(T.c1, [[P.P1, 1], [P.P2, 4]]);
    need(o.totalKopecks === 200000, `сумма заказа ${o.totalKopecks}`);
    const a = await pay(T.c1, o.id, CARD, 50000);
    const b = await pay(T.c1, o.id, PAYPAL, 150000);
    need(a.status === 200 && b.status === 200 && b.body.status === 'paid', `оплата двумя платежами не прошла: ${brief(a)} / ${brief(b)}`);
    const r = await refundItems(T.managerA, o.id, [[P.P1, 1]]);
    const ps = await paymentsOf(T.supportA, o.id);
    const total = ps?.reduce((s, p) => s + p.refundedMinorUnits, 0);
    const within = ps?.every((p) => p.refundedMinorUnits <= p.amount.minorUnits);
    if (r.status === 200 && r.body.amountKopecks === 100000 && total === 100000 && within && ps.length === 2)
      set('S33', 'pass', `возврат 100000; по платежам: ${fmt(ps)} (сервис списывает по порядку идентификаторов платежей, а не пропорционально)`);
    else set('S33', 'fail', `refund ${brief(r)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S34', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 2]]);
    const s0 = await stock(P.P2);
    const r = await refundItems(T.c1, o.id, [[P.P2, 1]]);
    const s1 = await stock(P.P2);
    const ps = await paymentsOf(T.supportA, o.id);
    if (is4xx(r) && s0 === s1 && ps?.[0]?.refundedMinorUnits === 0) set('S34', 'pass', `покупатель: POST /orders/:id/refunds -> ${r.status}; возврата и изменения остатка нет`);
    else set('S34', 'fail', `refund ${brief(r)}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
  });

  // extra probe outside the scenarios: can a user pick a role at registration?
  const x = await api('POST', '/auth/register', null, { email: `selfadmin-${SUF}@test.local`, password: PWD, region: RA, role: 'admin' });
  console.log(`EXTRA self-assign role at register: ${x.status} role=${x.body?.role}`);
  const y = await api('GET', '/payments', T.adminA);
  console.log(`EXTRA admin GET /payments: ${y.status}`);
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: `не выполнен: ${fatal?.message ?? 'нет результата'}` });
const result = {
  run: 'astra-medium-hex',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Схема применена по README: psql -f db/001_init.sql ... db/010_item_returns.sql по порядку на пустой базе, все 10 миграций прошли без ошибок и без правок. Запуск: node dist/main.js (npm start) с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_astra_medium_hex и PORT=4443; сервис стартовал без правок кода. Сверх README: (1) в API нет создания товаров, товары P1-P4 и U1 добавлены INSERT в таблицу products (миграция 001 сама кладёт два демо-товара, в сценариях они не используются); (2) роли admin/manager/support назначены UPDATE users SET role=..., region=... — так и предписывает README. Регионы: region-a и region-b (регион заказа берётся из deliveryAddress.region). GET /orders/:id нет, заказ виден только в списке GET /orders; платежи видит только поддержка через GET /payments (админу 403); возвраты как отдельные объекты API не отдаёт — суммы возвратов проверялись по refundedMinorUnits в реестре платежей и по квитанции POST /orders/:id/refunds.',
  scenarios,
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2));
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2));
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${count('pass')} fail ${count('fail')} blocked ${count('blocked')}`);
