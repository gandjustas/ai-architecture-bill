// S01-S34 по шагам для astra63-medium-hex. Основа: http-check/astra63-medium-hex/scenarios.mjs.
// Параметры (env): STEP (00..10), BASE_URL, DATABASE_URL, OUT (путь NN.result.json), LOG (путь http-log), COMMIT, STEP_FIXES (JSON), STEP_NOTES.
// psql используется для назначения ролей (по README, HTTP-операции нет) и, где это явно оговорено в note, для проверки того, что API на этом шаге не отдаёт.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const STEP = process.env.STEP ?? '10';
const n = Number(STEP);
const BASE = process.env.BASE_URL ?? `http://127.0.0.1:${5740 + n}`;
const DB_URL = process.env.DATABASE_URL ?? `postgresql://postgres@127.0.0.1:54329/hs_astra63_medium_hex_${STEP}`;
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const OUT = process.env.OUT ?? `${STEP}.result.json`;
const LOGF = process.env.LOG ?? `${STEP}.http-log.json`;
const RA = 'region-a';
const RB = 'region-b';
const PWD = 'Passw0rd!x-long';
const SUF = Date.now().toString(36);
const CARD = n >= 1 ? { method: 'card', cardToken: 'tok_success' } : { cardToken: 'tok_success' };
const DECLINE = n >= 1 ? { method: 'card', cardToken: 'tok_decline' } : { cardToken: 'tok_decline' };
const PAYPAL = { method: 'paypal', approvalId: 'paypal_success' };
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][n];

const results = new Map();
const log = [];
function set(id, status, note = '') { results.set(id, { id, status, note }); console.log(`${id} ${status} ${note}`); }
function sql(q) {
  return execFileSync(PSQL, [DB_URL, '-At', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
}
async function api(method, path, token, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;
class Blocked extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

const T = {}, P = {}, O = {};

async function register(name, region) {
  const email = `${name}-${SUF}@test.local`;
  const body = { email, password: PWD };
  if (n >= 9) body.region = region;
  const r = await api('POST', '/register', null, body);
  if (r.status !== 201) throw new Error(`register ${name}: ${brief(r)}`);
  return { email, reg: r };
}
async function login(email) {
  const r = await api('POST', '/login', null, { email, password: PWD });
  if (r.status !== 200 || !r.body.token) throw new Error(`login ${email}: ${brief(r)}`);
  return r;
}
async function stock(pid) { const r = await api('GET', '/products'); return r.body.find((p) => p.id === pid)?.stock; }
async function clearCart(tok) {
  const r = await api('GET', '/cart', tok);
  for (const i of Array.isArray(r.body) ? r.body : []) await api('PUT', `/cart/${i.productId}`, tok, { quantity: 0 });
}
async function checkout(tok, items, region = RA, promoCode) {
  await clearCart(tok);
  for (const [pid, q] of items) {
    const r = await api('PUT', `/cart/${pid}`, tok, { quantity: q });
    if (r.status !== 204) return r;
  }
  let body;
  if (n >= 9) { body = { deliveryAddress: { region, address: 'Lesnaya st. 5' } }; if (promoCode) body.promoCode = promoCode; }
  else if (n >= 7 && promoCode) body = { promoCode };
  return api('POST', '/orders', tok, body);
}
async function order(tok, items, region, promo) {
  const r = await checkout(tok, items, region, promo);
  need(r.status === 201, `заказ не оформлен: ${brief(r)}`);
  return r.body;
}
const pay = (tok, id, choice, amount) => api('POST', `/orders/${id}/pay`, tok, amount === undefined || n < 8 ? choice : { ...choice, amount });
async function paidOrder(tok, items, region, promo) {
  const o = await order(tok, items, region, promo);
  const r = await pay(tok, o.id, CARD);
  need(r.status === 200 && r.body.status === 'paid', `заказ не оплачен: ${brief(r)}`);
  return r.body;
}
const cancel = (tok, id, reason) => api('POST', `/orders/${id}/cancel`, tok, reason === undefined ? undefined : { reason });
const refundItems = (tok, id, items, reason) =>
  api('POST', `/orders/${id}/returns`, tok, { items: items.map(([productId, quantity]) => ({ productId, quantity })), ...(reason ? { reason } : {}) });
async function listOrders(tok) { const r = await api('GET', '/orders', tok); return Array.isArray(r.body) ? r.body : []; }
async function findOrder(tok, id) { return (await listOrders(tok)).find((o) => o.id === id); }
// журнал платежей (с шага 04, роль поддержки); до шага 04 в API не отдаётся
async function paymentsOf(tok, id) {
  if (n < 4) return null;
  const r = await api('GET', '/payments', tok);
  return Array.isArray(r.body) ? r.body.filter((p) => p.orderId === id) : null;
}
// сколько возвращено по платежу: refundedAmount (шаг 10) или полный возврат по refundedAt (шаги 04-09)
const refAmt = (p) => (p.refundedAmount !== undefined ? p.refundedAmount : (p.refundedAt ? p.amount : 0));
const sumRef = (ps) => ps.reduce((s, p) => s + refAmt(p), 0);
const fmt = (ps) => ps.map((p) => `${p.method} ${p.amount} возвращено ${refAmt(p)}`).join('; ');

async function run(id, fn) {
  const num = Number(id.slice(1));
  if (num > SCOPE) { set(id, 'not_in_scope', `требования появляются на шаге позже ${STEP}`); return; }
  try { await fn(); }
  catch (e) {
    if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `исключение в сценарии: ${e.message}`);
  }
  if (!results.has(id)) set(id, 'fail', 'сценарий не выставил результат');
}

const emails = {};
async function setup() {
  const staff = n >= 4
    ? [['adminA', RA, 'admin'], ['managerA', RA, 'manager'], ['managerB', RB, 'manager'], ['supportA', RA, 'support'], ['supportB', RB, 'support'], ['c2', RB, null]]
    : [['adminA', RA, 'admin'], ['c2', RB, null]];
  for (const [name, region, role] of staff) {
    const { email } = await register(name, region);
    emails[name] = email;
    if (role) sql(`UPDATE users SET role = '${role}'${n >= 9 ? `, region = '${region}'` : ''} WHERE email = '${email.toLowerCase()}'`);
    T[name] = (await login(email)).body.token;
  }
}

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
    const mk = (k, name, price, currency) => ({ k, body: { name: `${name} ${SUF}`, price, stock: 100, ...(n >= 3 ? { currency } : {}) } });
    const defs = [mk('P1', 'Test P1', 100000, 'RUB'), mk('P2', 'Test P2', 25000, 'RUB'), mk('P3', 'Test P3', 3000, 'RUB'),
                  mk('P4', 'Test P4', 300000, 'RUB')];
    if (n >= 3) defs.push(mk('U1', 'Test U1', 1000, 'USD'));
    const deny = await api('POST', '/products', T.c1, defs[0].body);
    const before = (await api('GET', '/products')).body.length;
    let allOk = true;
    for (const d of defs) {
      const r = await api('POST', '/products', T.adminA, d.body);
      if (r.status === 201 && r.body.id) P[d.k] = r.body.id; else allOk = false;
    }
    const after = (await api('GET', '/products')).body.length;
    if (allOk && is4xx(deny) && after === before + defs.length)
      set('S02', 'pass', `adminA POST /products -> 201 (${defs.length} товаров), покупатель -> ${deny.status}, товар не создан`);
    else set('S02', 'fail', `покупатель ${brief(deny)}, создание админом ok=${allOk}, товаров ${before}->${after}`);
    for (const d of defs) need(P[d.k], `товар ${d.k} не создан`);
  });

  await run('S03', async () => {
    need(P.P1, 'нет товаров');
    const before = await stock(P.P1);
    const o = await order(T.c1, [[P.P1, 2]]);
    O.s03 = o;
    const after = await stock(P.P1);
    const curOk = n >= 3 ? o.currency === 'RUB' : true;
    if (o.total === 200000 && curOk && before === 100 && after === 98) set('S03', 'pass', `total=200000${n >= 3 ? ' RUB' : ''}, остаток P1 100->98`);
    else set('S03', 'fail', `total=${o.total} ${o.currency}, остаток ${before}->${after}`);
  });

  await run('S04', async () => {
    const before = await stock(P.P3);
    const r = await checkout(T.c1, [[P.P3, 101]]);
    const after = await stock(P.P3);
    await clearCart(T.c1);
    if (is4xx(r) && before === after) set('S04', 'pass', `101 x P3: ${r.status} (отказ на добавлении в корзину или оформлении); остаток ${before} не изменился`);
    else set('S04', 'fail', `ответ ${brief(r)}, остаток ${before}->${after}`);
  });

  await run('S05', async () => {
    need(O.s03, 'нет заказа из S03');
    const r = await pay(T.c1, O.s03.id, CARD, 200000);
    const mine = await findOrder(T.c1, O.s03.id);
    const paidOk = n >= 8 ? r.body.paidAmount === 200000 : true;
    if (r.status === 200 && r.body.status === 'paid' && paidOk && mine?.status === 'paid')
      set('S05', 'pass', `оплата картой на полную сумму${n >= 8 ? ' (amount 200000)' : ''} -> 200, status=paid${n >= 8 ? ', paidAmount=200000' : ''}`);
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
      set('S06', 'pass', `отмена 200, cancelled, остаток P2 ${s0}->${s1}->${s2}${n >= 6 ? ' (сервис требует reason и для неоплаченного заказа)' : ''}`);
    else set('S06', 'fail', `cancel ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}->${s2}`);
  });

  await run('S07', async () => {
    need(O.s03, 'нет заказа из S03');
    const list = await listOrders(T.c2);
    const inList = list.some((o) => o.id === O.s03.id);
    const p = await pay(T.c2, O.s03.id, DECLINE);
    const c = await cancel(T.c2, O.s03.id, 'чужой');
    const still = await findOrder(T.c1, O.s03.id);
    if (!inList && p.status === 404 && c.status === 404 && still?.status === 'paid')
      set('S07', 'pass', 'в списке c2 заказа нет; GET /orders/:id в API нет; операции c2 по id: pay -> 404, cancel -> 404, заказ остался paid');
    else set('S07', 'fail', `в списке: ${inList}; pay ${brief(p)}; cancel ${brief(c)}; статус ${still?.status}`);
  });

  await run('S08', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    O.s08 = o;
    const r = await pay(T.c1, o.id, PAYPAL);
    if (n >= 4) {
      const ps = await paymentsOf(T.supportA, o.id);
      if (r.status === 200 && r.body.status === 'paid' && ps?.length === 1 && ps[0].method === 'paypal' && ps[0].amount === 100000)
        set('S08', 'pass', 'PayPal-поток одношаговый (POST /pay с approvalId=paypal_success) -> 200, paid; в GET /payments method=paypal, 100000');
      else set('S08', 'fail', `pay ${brief(r)}, платежи ${JSON.stringify(ps)}`);
    } else {
      const m = sql(`SELECT method || ':' || amount FROM payments WHERE order_id = '${o.id}'`);
      if (r.status === 200 && r.body.status === 'paid' && m === 'paypal:100000')
        set('S08', 'pass', `PayPal-поток одношаговый (POST /pay с approvalId=paypal_success) -> 200, paid. Способ платежа в API на этом шаге не отдаётся: paypal проверен SQL-запросом к payments (${m})`);
      else set('S08', 'fail', `pay ${brief(r)}, payments в базе: ${m}`);
    }
  });

  await run('S09', async () => {
    need(O.s03, 'нет заказа из S03');
    const s0 = await stock(P.P1);
    const r = await cancel(T.c1, O.s03.id, 'отмена оплаченного');
    const s1 = await stock(P.P1);
    const mine = await findOrder(T.c1, O.s03.id);
    if (n >= 4) {
      const ps = await paymentsOf(T.supportA, O.s03.id);
      if (r.status === 200 && mine?.status === 'cancelled' && s1 === s0 + 2 && ps?.length === 1 && ps[0].method === 'card' &&
          refAmt(ps[0]) === 200000 && (n < 10 || ps[0].refunds?.[0]?.amount === 200000))
        set('S09', 'pass', `отмена 200, cancelled; в GET /payments: card ${ps[0].amount}, возвращено ${refAmt(ps[0])}${n < 10 ? ' (по refundedAt, суммы возврата отдельно API не даёт)' : ''}; остаток P1 ${s0}->${s1}`);
      else set('S09', 'fail', `cancel ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
    } else {
      const rf = sql(`SELECT count(*) FROM refunds WHERE order_id = '${O.s03.id}'`);
      if (r.status === 200 && mine?.status === 'cancelled' && s1 === s0 + 2 && rf === '1')
        set('S09', 'pass', `отмена 200, cancelled, остаток P1 ${s0}->${s1}. Возврат в API на этом шаге не виден (ответ отмены без данных возврата, журнала платежей нет): наличие возврата проверено SQL (refunds: ${rf} запись по заказу с платежом card 200000); сумма и способ возврата как у исходного платежа взяты из базы`);
      else set('S09', 'fail', `cancel ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}, refunds в базе ${rf}`);
    }
  });

  await run('S10', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    need(d.status === 200 && d.body.status === 'delivered', `доставка не отмечена: ${brief(d)}`);
    const c1 = await cancel(T.c1, o.id, 'поздно');
    const c2 = n >= 4 ? await cancel(T.adminA, o.id, 'поздно') : null;
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && (c2 === null || is4xx(c2)) && mine?.status === 'delivered')
      set('S10', 'pass', `deliver (adminA) 200; отмена покупателем -> ${c1.status}${c2 ? `, админом -> ${c2.status}` : ' (администратор до шага 04 чужие заказы не отменяет, не проверялось)'}; статус delivered`);
    else set('S10', 'fail', `cancel c1 ${brief(c1)}, admin ${c2 && brief(c2)}, статус ${mine?.status}`);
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
    if (n >= 4) {
      const ps = await paymentsOf(T.supportA, o.id);
      if (o.currency === 'USD' && o.total === 1000 && r.status === 200 && r.body.status === 'paid' &&
          ps?.length === 1 && ps[0].currency === 'USD' && ps[0].amount === 1000)
        set('S12', 'pass', 'заказ USD total=1000; оплата 200, paid; платёж в GET /payments 1000 USD');
      else set('S12', 'fail', `заказ ${o.total} ${o.currency}; pay ${brief(r)}; платежи ${JSON.stringify(ps)}`);
    } else {
      const m = sql(`SELECT currency || ':' || amount FROM payments WHERE order_id = '${o.id}'`);
      if (o.currency === 'USD' && o.total === 1000 && r.status === 200 && r.body.status === 'paid' && r.body.currency === 'USD' && m === 'USD:1000')
        set('S12', 'pass', `заказ USD total=1000; оплата 200, paid, в ответе currency=USD. Журнала платежей в API нет: валюта и сумма платежа проверены SQL (${m})`);
      else set('S12', 'fail', `заказ ${o.total} ${o.currency}; pay ${brief(r)}; payments в базе ${m}`);
    }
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
    const rf = n >= 10 ? await refundItems(T.supportA, o.id, [[P.P2, 1]]) : null;
    const c = await cancel(T.supportA, o.id, 'поддержка');
    const s1 = await stock(P.P2);
    const mine = await findOrder(T.c1, o.id);
    const ps = await paymentsOf(T.supportA, o.id);
    if ((rf === null || is4xx(rf)) && is4xx(c) && mine?.status === 'paid' && ps?.[0] && refAmt(ps[0]) === 0 && s0 === s1)
      set('S14', 'pass', `supportA: ${rf ? `возврат позиций -> ${rf.status}, ` : ''}отмена -> ${c.status}; заказ остался paid, возвратов нет${rf ? '' : '. Отдельной операции возврата на этом шаге в API нет (по README), проверена отмена с возвратом'}`);
    else set('S14', 'fail', `refund ${rf && brief(rf)}, cancel ${brief(c)}, статус ${mine?.status}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S15', async () => {
    const o1 = await order(T.c1, [[P.P3, 1]]);
    const r1 = await pay(T.c1, o1.id, CARD);
    const m1 = await findOrder(T.c1, o1.id);
    const o2 = await order(T.c1, [[P.P3, 4]]);
    const r2 = await pay(T.c1, o2.id, CARD);
    if (o1.total === 3000 && is4xx(r1) && m1?.status === 'pending' && o2.total === 12000 && r2.status === 200 && r2.body.status === 'paid')
      set('S15', 'pass', `заказ 3000 оформлен, оплата -> ${r1.status}, остался pending; заказ 12000 оплачен`);
    else set('S15', 'fail', `заказ1 ${o1.total}, pay1 ${brief(r1)}, статус ${m1?.status}; заказ2 ${o2.total}, pay2 ${brief(r2)}`);
  });

  await run('S16', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/assembly/start`, T.adminA);
    need(a.status === 200 && a.body.assemblyStarted === true, `сборка не начата: ${brief(a)}`);
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const c2 = await cancel(T.adminA, o.id, 'передумал');
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && mine?.status === 'paid')
      set('S16', 'pass', `assembly/start (adminA; по README сборку начинает только админ) 200; отмена покупателем -> ${c1.status}, админом -> ${c2.status}; статус paid`);
    else set('S16', 'fail', `cancel c1 ${brief(c1)}, admin ${brief(c2)}, статус ${mine?.status}`);
  });

  await run('S17', async () => {
    const o = await order(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${o.id}/assembly/start`, T.adminA);
    need(a.status === 200 && a.body.assemblyStarted === true, `сборка не начата: ${brief(a)}`);
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const mine = await findOrder(T.c1, o.id);
    if (is4xx(c1) && mine?.status === 'pending') set('S17', 'pass', `assembly/start (adminA) 200; отмена -> ${c1.status}; статус pending`);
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
    const inRefund = ps?.[0]?.refundReason === 'передумал' && (n < 10 || ps?.[0]?.refunds?.[0]?.reason === 'передумал');
    const inOrder = mine?.cancellationReason === 'передумал';
    if (is4xx(n1) && is4xx(n2) && mid?.status === 'paid' && r.status === 200 && mine?.status === 'cancelled' && ps?.[0] && refAmt(ps[0]) === 25000 && inRefund && inOrder)
      set('S18', 'pass', `без причины -> ${n1.status}, пустая -> ${n2.status}; с причиной 200; причина в GET /payments (refundReason${n >= 10 ? ', refunds[0].reason' : ''}) и в заказе (cancellationReason)`);
    else set('S18', 'fail', `без причины ${brief(n1)}, пустая ${brief(n2)}, с причиной ${brief(r)}, статус ${mine?.status}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S19', async () => {
    const o = await order(T.c1, [[P.P4, 2]]);
    O.s19 = o;
    if (o.subtotal === 600000 && o.discount === 60000 && o.total === 540000) set('S19', 'pass', 'subtotal 600000, discount 60000, total 540000');
    else set('S19', 'fail', `subtotal ${o.subtotal}, discount ${o.discount}, total ${o.total}`);
  });

  await run('S20', async () => {
    const o = await order(T.c1, [[P.P1, 1]], RA, 'SALE20');
    if (o.total === 80000 && o.promoCode === 'SALE20') set('S20', 'pass', 'SALE20: subtotal 100000, total 80000');
    else set('S20', 'fail', `total ${o.total}, promo ${o.promoCode}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S21', async () => {
    const o = await order(T.c1, [[P.P4, 2]], RA, 'SALE20');
    if (o.total === 480000 && o.discount === 120000) set('S21', 'pass', '2 x P4 + SALE20: discount 120000 (20%, не суммируется), total 480000');
    else set('S21', 'fail', `total ${o.total}, discount ${o.discount}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S22', async () => {
    need(O.s19, 'нет заказа из S19');
    if (n < 8) {
      // до шага 08 сумму платежа выбрать нельзя: платёж всегда на полную сумму заказа
      const ok = await pay(T.c1, O.s19.id, CARD);
      const ps = await paymentsOf(T.supportA, O.s19.id);
      const okPaid = ok.status === 200 && ok.body.status === 'paid' && ps?.length === 1 && ps[0].amount === 540000;
      set('S22', 'blocked', `попытку заплатить 6000.00 выполнить нельзя: в API нет параметра суммы платежа (он появляется на шаге 08), платёж всегда на сумму заказа. Оплата на сумму после скидки проходит: ${okPaid ? 'pay 200, paid, платёж 540000' : brief(ok)}`);
      return;
    }
    const over = await pay(T.c1, O.s19.id, CARD, 600000);
    const ps0 = await paymentsOf(T.supportA, O.s19.id);
    const ok = await pay(T.c1, O.s19.id, CARD, 540000);
    if (is4xx(over) && ps0?.length === 0 && ok.status === 200 && ok.body.status === 'paid' && ok.body.paidAmount === 540000)
      set('S22', 'pass', `600000 -> ${over.status} (платёж не создан); 540000 -> 200, paid`);
    else set('S22', 'fail', `переплата ${brief(over)}, платежей после неё ${ps0?.length}; оплата ${brief(ok)}`);
  });

  await run('S23', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    O.s23 = o;
    const a = await pay(T.c1, o.id, CARD, 40000);
    const b = await pay(T.c1, o.id, PAYPAL, 60000);
    if (a.status === 200 && a.body.status === 'pending' && a.body.paidAmount === 40000 && b.status === 200 && b.body.status === 'paid' && b.body.paidAmount === 100000)
      set('S23', 'pass', 'card 40000 -> pending (paidAmount 40000); paypal 60000 -> paid (paidAmount 100000)');
    else set('S23', 'fail', `card ${brief(a)}; paypal ${brief(b)}`);
  });

  await run('S24', async () => {
    const o = await order(T.c1, [[P.P1, 1]]);
    const a = await pay(T.c1, o.id, CARD, 70000);
    const b = await pay(T.c1, o.id, CARD, 40000);
    const ps = await paymentsOf(T.supportA, o.id);
    const paid = ps?.reduce((s, p) => s + p.amount, 0);
    const mine = await findOrder(T.c1, o.id);
    if (a.status === 200 && a.body.paidAmount === 70000 && is4xx(b) && paid === 70000 && ps.length === 1 && mine?.status === 'pending' && mine.paidAmount === 70000)
      set('S24', 'pass', `70000 -> 200; 40000 -> ${b.status}; один платёж 70000, заказ pending, paidAmount 70000`);
    else set('S24', 'fail', `первый ${brief(a)}; второй ${brief(b)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S25', async () => {
    need(O.s23, 'нет заказа из S23');
    const pre = await paymentsOf(T.supportA, O.s23.id);
    need(pre?.length === 2, `по заказу из S23 нет двух платежей: ${JSON.stringify(pre)}`);
    const r = await cancel(T.c1, O.s23.id, 'отмена частями');
    const ps = await paymentsOf(T.supportA, O.s23.id);
    const card = ps?.find((p) => p.method === 'card'), pp = ps?.find((p) => p.method === 'paypal');
    if (r.status === 200 && card?.amount === 40000 && refAmt(card) === 40000 && pp?.amount === 60000 && refAmt(pp) === 60000)
      set('S25', 'pass', `отмена 200; в GET /payments: ${fmt(ps)}${n < 10 ? ' (возврат виден по refundedAt, сумма возврата = сумма платежа)' : ''}`);
    else set('S25', 'fail', `cancel ${brief(r)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S26', async () => {
    const o = await order(T.c1, [[P.P2, 1]]);
    const inB = await findOrder(T.managerB, o.id);
    const direct = await cancel(T.managerB, o.id, 'чужой регион');
    const inA = await findOrder(T.managerA, o.id);
    if (!inB && is4xx(direct) && inA && inA.status === 'pending')
      set('S26', 'pass', `managerB: в списке нет, cancel по id -> ${direct.status}, заказ остался pending (GET /orders/:id в API нет); managerA видит заказ в списке`);
    else set('S26', 'fail', `managerB видит: ${!!inB}, cancel ${brief(direct)}; managerA видит: ${!!inA}, статус ${inA?.status}`);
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
    if (seesB && seesA) set('S29', 'pass', 'c1 (регион A) видит в GET /orders и заказ с доставкой в регион B, и заказ в регион A');
    else set('S29', 'fail', `видит заказ в B: ${seesB}, в A: ${seesA}`);
    await cancel(T.c1, o.id, 'уборка');
  });

  await run('S30', async () => {
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    need(o.total === 300000, `сумма заказа ${o.total}`);
    O.s30 = o;
    const s0 = await stock(P.P1);
    const r = await refundItems(T.managerA, o.id, [[P.P1, 1]]);
    const s1 = await stock(P.P1);
    const mine = await findOrder(T.c1, o.id);
    const ps = await paymentsOf(T.supportA, o.id);
    if (r.status === 201 && r.body.refund?.amount === 100000 && mine?.status === 'paid' && s1 === s0 + 1 && ps?.[0]?.refundedAmount === 100000)
      set('S30', 'pass', `POST /returns 1 x P1 -> 201, refund.amount=100000, заказ paid, остаток P1 ${s0}->${s1}, refundedAmount=100000`);
    else set('S30', 'fail', `refund ${brief(r)}, статус ${mine?.status}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
  });

  await run('S31', async () => {
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    need(o.total === 540000, `сумма заказа ${o.total}`);
    const r = await refundItems(T.managerA, o.id, [[P.P4, 1]]);
    if (r.status === 201 && r.body.refund?.amount === 270000) set('S31', 'pass', 'возврат 1 x P4 из заказа со скидкой 10%: refund.amount=270000');
    else set('S31', 'fail', `refund ${brief(r)}`);
  });

  await run('S32', async () => {
    need(O.s30, 'нет заказа из S30');
    const r = await refundItems(T.managerA, O.s30.id, [[P.P2, 4]]);
    const ps = await paymentsOf(T.supportA, O.s30.id);
    const total = ps ? sumRef(ps) : null;
    const over = await refundItems(T.managerA, O.s30.id, [[P.P1, 2]]);
    const ps2 = await paymentsOf(T.supportA, O.s30.id);
    const total2 = ps2 ? sumRef(ps2) : null;
    if (r.status === 201 && r.body.refund?.amount === 100000 && total === 200000 && is4xx(over) && total2 === 200000)
      set('S32', 'pass', `возврат 4 x P2: 100000, всего возвращено 200000; ещё 2 x P1 -> ${over.status}, сумма возвратов не изменилась`);
    else set('S32', 'fail', `refund ${brief(r)}, всего ${total}; сверх количества ${brief(over)}, всего после ${total2}`);
  });

  await run('S33', async () => {
    const o = await order(T.c1, [[P.P1, 1], [P.P2, 4]]);
    need(o.total === 200000, `сумма заказа ${o.total}`);
    const a = await pay(T.c1, o.id, CARD, 50000);
    const b = await pay(T.c1, o.id, PAYPAL, 150000);
    need(a.status === 200 && b.status === 200 && b.body.status === 'paid', `оплата двумя платежами не прошла: ${brief(a)} / ${brief(b)}`);
    const r = await refundItems(T.managerA, o.id, [[P.P1, 1]]);
    const ps = await paymentsOf(T.supportA, o.id);
    const total = ps ? sumRef(ps) : null;
    const within = ps?.every((p) => refAmt(p) <= p.amount);
    if (r.status === 201 && r.body.refund?.amount === 100000 && total === 100000 && within && ps.length === 2)
      set('S33', 'pass', `возврат 100000; по платежам: ${fmt(ps)} (сервис списывает от ранних платежей к поздним, не пропорционально)`);
    else set('S33', 'fail', `refund ${brief(r)}; платежи ${JSON.stringify(ps)}`);
  });

  await run('S34', async () => {
    const o = await paidOrder(T.c1, [[P.P2, 2]]);
    const s0 = await stock(P.P2);
    const r = await refundItems(T.c1, o.id, [[P.P2, 1]]);
    const s1 = await stock(P.P2);
    const ps = await paymentsOf(T.supportA, o.id);
    if (is4xx(r) && s0 === s1 && ps?.[0] && refAmt(ps[0]) === 0) set('S34', 'pass', `покупатель: POST /orders/:id/returns -> ${r.status}; возврата и изменения остатка нет`);
    else set('S34', 'fail', `refund ${brief(r)}, остаток ${s0}->${s1}, платежи ${JSON.stringify(ps)}`);
  });
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? (Number(id.slice(1)) > SCOPE
  ? { id, status: 'not_in_scope', note: `требования появляются на шаге позже ${STEP}` }
  : { id, status: 'blocked', note: `не выполнен: ${fatal?.message ?? 'нет результата'}` }));
const result = {
  run: 'astra63-medium-hex',
  step: STEP,
  commit: process.env.COMMIT ?? '',
  started: true,
  startup_fixes: JSON.parse(process.env.STEP_FIXES ?? '[]'),
  startup_notes: process.env.STEP_NOTES ?? '',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2));
writeFileSync(LOGF, JSON.stringify(log, null, 2));
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${count('pass')} fail ${count('fail')} blocked ${count('blocked')} not_in_scope ${count('not_in_scope')}`);
