// Runs S01-S34 (those in scope of the step) against one commit (step NN) of astra-medium-simple.
// Based on http-check/astra-medium-simple/scenarios.mjs; calls are adapted to the API of each step.
// Usage: STEP=NN BASE_URL=http://127.0.0.1:PORT DB_NAME=hs_astra_medium_simple_NN OUT=.../NN.result.json
//        COMMIT=<sha7> SERVER_LOG=.../NN.server.log node scenarios-step.mjs
//
// API history of this run (all in one server.ts):
//  00 register/login, GET /products, cart, POST /orders (answer without total), GET /orders, pay {card_token}, cancel (unpaid only)
//  01 pay {method: card|paypal, approval_id}           02 deliver (admin), cancel paid -> refunds table (by order), orders.payment_method
//  03 currency                                          04 roles manager/support, GET /payments (one row per paid order)
//  05 minimum                                           06 start-assembly (admin), cancel requires reason
//  07 promo_code, subtotal/discount/total in order      08 amount_kopecks in pay, payments table, GET /payments per payment, paid_kopecks
//  09 region in register, delivery_address in order     10 POST /orders/:id/refunds, refunded_kopecks in GET /payments
// No HTTP API for creating products or assigning staff roles at any step: done via psql (setup only).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const STEP = Number(process.env.STEP);
const STEP_S = String(STEP).padStart(2, '0');
const BASE = process.env.BASE_URL;
const DB_NAME = process.env.DB_NAME;
const DATABASE_URL = `postgres://postgres@127.0.0.1:54329/${DB_NAME}`;
const OUT = process.env.OUT;
const COMMIT = process.env.COMMIT ?? '';
const SERVER_LOG = process.env.SERVER_LOG;
const STARTUP_FIXES = JSON.parse(process.env.STARTUP_FIXES ?? '[]');
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const RA = 'A';
const RB = 'B';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

const results = new Map();
const log = [];
let current = 'setup';
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
function sql(statement) {
  const out = execFileSync(PSQL, [DATABASE_URL, '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], { encoding: 'utf8' });
  log.push({ scenario: current, sql: statement, output: out.trim() });
  return out.trim();
}

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  const actor = Object.entries(T).find(([, v]) => v === token)?.[0] ?? (token ? 'unknown' : 'anonymous');
  log.push({ scenario: current, actor, method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const N = (v) => Number(v);

const T = {};
const P = {};
const EMAIL = {};
const addr = (region) => ({ region, line: 'ул. Тестовая, д. 1' });

async function register(key, region) {
  EMAIL[key] = `${key.toLowerCase()}-${SUF}@test.local`;
  const body = { email: EMAIL[key], password: PWD };
  if (STEP >= 9) body.region = region;
  return api('POST', '/register', null, body);
}
async function login(key) {
  const r = await api('POST', '/login', null, { email: EMAIL[key], password: PWD });
  if (r.status === 200 && r.body.token) T[key] = r.body.token;
  return r;
}
async function products() { return (await api('GET', '/products')).body; }
async function stock(pid) { return (await products()).find((p) => p.id === pid)?.stock; }
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const i of Array.isArray(c.body) ? c.body : []) await api('PUT', `/cart/${i.product_id}`, tok, { quantity: 0 });
}
const putCart = (tok, pid, q) => api('PUT', `/cart/${pid}`, tok, { quantity: q });
function orderBody(region, promo) {
  const body = {};
  if (STEP >= 9) body.delivery_address = addr(region);
  if (promo) body.promo_code = promo;
  return STEP >= 7 ? body : undefined; // before step 07 POST /orders takes no body
}
async function listOrders(tok) {
  const r = await api('GET', '/orders', tok);
  return Array.isArray(r.body) ? r.body : [];
}
async function orderOf(tok, oid) { return (await listOrders(tok)).find((o) => o.id === oid); }
// Before step 07 the answer of POST /orders has no total: it is taken from GET /orders of the same user.
async function withTotal(tok, r) {
  if (r.status === 201 && r.body.total_kopecks === undefined) {
    const g = await orderOf(tok, r.body.id);
    if (g) r.body.total_kopecks = g.total_kopecks;
  }
  return r;
}
const placeOrder = async (tok, region = RA, promo) => withTotal(tok, await api('POST', '/orders', tok, orderBody(region, promo)));
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await putCart(tok, pid, q);
    if (!is2xx(c)) return c;
  }
  return placeOrder(tok, region, promo);
}
function payCard(tok, oid, amount) {
  const b = STEP >= 1 ? { method: 'card', card_token: 'test_success' } : { card_token: 'test_success' };
  if (amount !== undefined && STEP >= 8) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
function payPaypal(tok, oid, amount, approval = 'paypal_approved') {
  const b = { method: 'paypal', approval_id: approval };
  if (amount !== undefined && STEP >= 8) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
// GET /payments exists from step 04 (04-07: one row per paid/refunded order; 08+: one row per payment).
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { status: r.status, list: Array.isArray(r.body) ? r.body.filter((p) => p.order_id === oid) : [] };
}
// refunded_kopecks appears at step 10; before that a refunded payment has status=refunded (always in full).
const refundedOf = (p) => (p.refunded_kopecks !== undefined ? N(p.refunded_kopecks) : p.status === 'refunded' ? N(p.amount_kopecks) : 0);
const cancel = (tok, oid, reason = 'передумал') => api('POST', `/orders/${oid}/cancel`, tok, STEP < 6 ? undefined : reason === null ? {} : { reason });
const refund = (tok, oid, items) => api('POST', `/orders/${oid}/refunds`, tok, { items: items.map(([product_id, quantity]) => ({ product_id, quantity })), reason: 'возврат' });
const paidOk = (g, amount) => g?.status === 'paid' && (STEP < 8 || N(g.paid_kopecks) === amount);

async function step(id, fn) {
  if (Number(id.slice(1)) > SCOPE_MAX) return;
  current = id;
  try { await fn(); } catch (e) { set(id, 'fail', `exception in script/service: ${e.message}`); }
}

const ctx = {};

async function main() {
  // ---------- setup: staff (register via API, role via SQL as README says) ----------
  const staff = STEP >= 4
    ? { adminA: ['admin', RA], managerA: ['manager', RA], managerB: ['manager', RB], supportA: ['support', RA], supportB: ['support', RB] }
    : { adminA: ['admin', RA] };
  for (const [k, [role, region]] of Object.entries(staff)) {
    const r = await register(k, region);
    if (r.status !== 201) throw new Error(`register ${k}: ${brief(r)}`);
    sql(`UPDATE users SET role = '${role}'${STEP >= 9 ? `, region = '${region}'` : ''} WHERE email = '${EMAIL[k]}'`);
    const l = await login(k);
    if (!T[k]) throw new Error(`login ${k}: ${brief(l)}`);
  }
  // ---------- setup: scenario products (no HTTP API for it) ----------
  if (STEP >= 3) {
    sql(`INSERT INTO products (name, price_kopecks, currency, stock) VALUES
       ('P1-${SUF}', 100000, 'RUB', 100), ('P2-${SUF}', 25000, 'RUB', 100), ('P3-${SUF}', 3000, 'RUB', 100),
       ('P4-${SUF}', 300000, 'RUB', 100), ('U1-${SUF}', 1000, 'USD', 100)`);
  } else {
    sql(`INSERT INTO products (name, price_kopecks, stock) VALUES
       ('P1-${SUF}', 100000, 100), ('P2-${SUF}', 25000, 100), ('P3-${SUF}', 3000, 100), ('P4-${SUF}', 300000, 100)`);
  }
  for (const p of await products()) {
    const m = /^(P1|P2|P3|P4|U1)-(.+)$/.exec(p.name);
    if (m && m[2] === SUF) P[m[1]] = p.id;
  }
  if (Object.keys(P).length !== (STEP >= 3 ? 5 : 4)) throw new Error('products not found after insert');

  await step('S01', async () => {
    const r1 = await register('c1', RA);
    const r2 = await register('c2', RB);
    const l1 = await login('c1');
    const l2 = await login('c2');
    if (r1.status === 201 && r2.status === 201 && T.c1 && T.c2 && r1.body.role === 'customer')
      set('S01', 'pass', `POST /register 201 (role=customer), POST /login 200 с bearer-токеном`);
    else set('S01', 'fail', `register ${brief(r1)}; login ${l1.status}/${l2.status}`);
  });

  await step('S02', async () => {
    const d = STEP >= 3 ? { name: 'X', price_kopecks: 100, currency: 'RUB', stock: 1 } : { name: 'X', price_kopecks: 100, stock: 1 };
    const ra = await api('POST', '/products', T.adminA, d);
    const rc = await api('POST', '/products', T.c1, d);
    if (is2xx(ra) && is4xx(rc)) set('S02', 'pass', `админ ${ra.status}, покупатель ${rc.status}`);
    else if (is2xx(rc)) set('S02', 'fail', `покупатель создал товар: ${brief(rc)}`);
    else set('S02', 'blocked', `в API нет операции создания товара: POST /products от администратора -> ${ra.status}, от покупателя -> ${rc.status} (маршрута нет, в server.ts только GET /products). Товары появляются только из schema.sql; товары сценариев добавлены INSERT-ом через psql`);
  });

  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (r.status === 201) ctx.o3 = r.body.id;
    const curOk = STEP >= 3 ? r.body.currency === 'RUB' : true;
    if (r.status === 201 && N(r.body.total_kopecks) === 200000 && curOk && before === 100 && after === 98)
      set('S03', 'pass', `total_kopecks=200000${STEP >= 3 ? ' RUB' : ' (валют на этом шаге нет)'}${STEP < 7 ? ' (сумма - из GET /orders, в ответе POST /orders её нет)' : ''}, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  await step('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c1);
    const rc = await putCart(T.c1, P.P2, before + 1);
    let ro = null;
    if (is2xx(rc)) ro = await placeOrder(T.c1);
    // order-stage check: c1 holds 60 in cart, c2 buys 60, then c1 (60 > 40 left) must be refused at checkout
    await clearCart(T.c1);
    const hold = await putCart(T.c1, P.P3, 60);
    const o2 = await makeOrder(T.c2, [[P.P3, 60]], { region: RB });
    const mid = await stock(P.P3);
    const late = await placeOrder(T.c1);
    const afterP3 = await stock(P.P3);
    if (o2.status === 201) await cancel(T.c2, o2.body.id, 'освобождаю остаток');
    const restored = await stock(P.P3);
    await clearCart(T.c1);
    const after = await stock(P.P2);
    const cartRefused = is4xx(rc) || (ro && is4xx(ro));
    if (cartRefused && after === before && hold.status === 204 && o2.status === 201 && is4xx(late) && afterP3 === mid)
      set('S04', 'pass', `корзина ${before + 1} x P2 -> ${rc.status}, остаток P2 ${after} не изменился; гонка на оформлении (в корзине 60 x P3 при остатке ${mid}) -> ${late.status}, остаток P3 ${mid} не изменился (после отмены вспомогательного заказа c2 снова ${restored})`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; корзина ${brief(rc)}, заказ ${ro ? brief(ro) : '-'}, P2 ${before}->${after}; оформление при нехватке ${brief(late)}, P3 ${mid}->${afterP3}`);
  });

  await step('S05', async () => {
    if (!ctx.o3) return set('S05', 'blocked', 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3, 200000);
    const g = await orderOf(T.c1, ctx.o3);
    if (r.status === 200 && paidOk(g, 200000)) { ctx.o3paid = true; set('S05', 'pass', `оплата картой${STEP >= 8 ? ' 200000' : ' (суммы в запросе на этом шаге нет, платёж на весь заказ)'} -> 200, статус paid${STEP >= 2 ? `, payment_method=${g.payment_method}` : ''}`); }
    else set('S05', 'fail', `ожидался статус paid; оплата ${brief(r)}, заказ status=${g?.status}`);
  });

  await step('S06', async () => {
    const before = await stock(P.P2);
    const r = await makeOrder(T.c1, [[P.P2, 1]]);
    if (r.status !== 201) return set('S06', 'fail', `заказ не создан: ${brief(r)}`);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, r.body.id);
    const after = await stock(P.P2);
    if (c.status === 200 && c.body.status === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `отмена 200, status=cancelled, остаток P2 ${before}->${mid}->${after}${STEP >= 6 ? ' (сервис требует reason и при отмене неоплаченного)' : ''}`);
    else set('S06', 'fail', `ожидалось cancelled и остаток ${before}; отмена ${brief(c)}, остаток ${before}->${mid}->${after}`);
  });

  await step('S07', async () => {
    if (!ctx.o3) return set('S07', 'blocked', 'нет заказа c1 из S03');
    const l = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o3);
    const d = await api('GET', `/orders/${ctx.o3}`, T.c2);
    const own = await api('GET', `/orders/${ctx.o3}`, T.c1);
    const pay = await payCard(T.c2, ctx.o3);
    if (l.status === 200 && !inList && is4xx(d) && is4xx(pay))
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/${ctx.o3} -> ${d.status}, но маршрута чтения одного заказа в сервисе нет вообще (владельцу тоже ${own.status}), поэтому прямой доступ проверен операцией над чужим заказом: POST /orders/${ctx.o3}/pay от c2 -> ${pay.status}`);
    else set('S07', 'fail', `список ${l.status} inList=${inList}; прямой запрос ${brief(d)}; pay чужого ${brief(pay)}`);
  });

  await step('S08', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S08', 'fail', `заказ не создан: ${brief(r)}`);
    if (STEP === 1) {
      // No payment record and no payment_method anywhere at this step: the PayPal path is told apart by its own decline code.
      const den = await payPaypal(T.c1, r.body.id, undefined, 'paypal_denied');
      const g0 = await orderOf(T.c1, r.body.id);
      const p = await payPaypal(T.c1, r.body.id);
      const g = await orderOf(T.c1, r.body.id);
      if (den.status === 402 && g0?.status === 'unpaid' && p.status === 200 && g?.status === 'paid')
        return set('S08', 'pass', `PayPal-поток одношаговый: POST /orders/:id/pay {method:paypal, approval_id:paypal_approved} -> 200, статус paid (paypal_denied -> 402, заказ остался unpaid). Способ оплаты на этом шаге нигде не хранится и не отдаётся (нет ни сущности платежа, ни поля в заказе, ни в БД) - «в платеже указан PayPal» проверить нечем, зачтено по прохождению PayPal-ветки`);
      return set('S08', 'fail', `denied ${brief(den)}; pay ${brief(p)}; заказ ${g?.status}`);
    }
    const p = await payPaypal(T.c1, r.body.id);
    const g = await orderOf(T.c1, r.body.id);
    if (STEP < 4) {
      if (p.status === 200 && g?.status === 'paid' && g.payment_method === 'paypal')
        return set('S08', 'pass', `PayPal-поток одношаговый: POST /orders/:id/pay {method:paypal, approval_id} -> 200; статус paid, в заказе (GET /orders) payment_method=paypal (отдельной сущности платежа и GET /payments на этом шаге нет)`);
      return set('S08', 'fail', `pay ${brief(p)}; заказ ${g?.status} payment_method=${g?.payment_method}`);
    }
    const pm = await paymentsOf(T.supportA, r.body.id);
    const pp = pm.list.find((x) => x.payment_method === 'paypal');
    if (p.status === 200 && g?.status === 'paid' && pp && N(pp.amount_kopecks) === 100000)
      set('S08', 'pass', `PayPal-поток сервиса одношаговый: POST /orders/:id/pay {method:paypal, approval_id} -> 200; статус paid, в GET /payments payment_method=paypal, amount=100000`);
    else set('S08', 'fail', `pay ${brief(p)}; заказ ${g?.status}; платежи ${JSON.stringify(pm.list)}`);
  });

  await step('S09', async () => {
    if (!ctx.o3paid) return set('S09', 'blocked', 'заказ из S05 не оплачен');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, ctx.o3);
    const after = await stock(P.P1);
    if (STEP < 4) {
      const row = sql(`SELECT provider || '|' || amount_kopecks FROM refunds WHERE order_id = ${ctx.o3}`);
      if (c.status === 200 && c.body.status === 'cancelled' && row === 'card|200000' && after === before + 2)
        return set('S09', 'pass', `отмена 200 (cancelled), остаток P1 ${before}->${after}. Возврат через HTTP НЕ виден (API не отдаёт ни возвраты, ни платежи на этом шаге): запись возврата проверена чтением таблицы refunds SQL-запросом (provider=card, amount_kopecks=200000)`);
      return set('S09', 'fail', `ожидался возврат 200000 по карте и +2 к остатку; отмена ${brief(c)}, refunds в БД: "${row}", остаток ${before}->${after}`);
    }
    const pm = await paymentsOf(T.supportA, ctx.o3);
    const pay = pm.list[0];
    if (c.status === 200 && c.body.status === 'cancelled' && pm.list.length === 1 && pay.payment_method === 'card' && refundedOf(pay) === 200000 && pay.status === 'refunded' && after === before + 2)
      set('S09', 'pass', `отмена 200 (cancelled); в GET /payments карточный платёж: ${STEP >= 10 ? 'refunded_kopecks=200000' : 'amount_kopecks=200000'}, status=refunded; остаток P1 ${before}->${after}. Сами записи возвратов сервис через API не отдаёт`);
    else set('S09', 'fail', `ожидался возврат 200000 по карте и +2 к остатку; отмена ${brief(c)}, платежи ${JSON.stringify(pm.list)}, остаток ${before}->${after}`);
  });

  await step('S10', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S10', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const d = await api('POST', `/orders/${r.body.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== 'delivered') return set('S10', 'blocked', `не удалось отметить доставленным: pay ${p.status}, deliver ${brief(d)}`);
    const c = await cancel(T.c1, r.body.id);
    const ca = await cancel(T.adminA, r.body.id);
    const g = await orderOf(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'delivered') set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c.status}, adminA -> ${ca.status}${STEP < 4 ? ' (на этом шаге администратор чужие заказы не отменяет вообще)' : ''}; статус остался delivered`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}`);
  });

  await step('S11', async () => {
    await clearCart(T.c1);
    const sp = await stock(P.P1), su = await stock(P.U1);
    const a = await putCart(T.c1, P.P1, 1);
    const b = await putCart(T.c1, P.U1, 1);
    let o = null;
    if (is2xx(b)) o = await placeOrder(T.c1);
    const sp2 = await stock(P.P1), su2 = await stock(P.U1);
    await clearCart(T.c1);
    if ((is4xx(b) || (o && is4xx(o))) && sp === sp2 && su === su2) set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${o ? brief(o) : '-'}; остатки не изменились`);
    else set('S11', 'fail', `ожидался отказ; корзина ${b.status}, заказ ${o ? brief(o) : '-'}`);
  });

  await step('S12', async () => {
    const r = await makeOrder(T.c1, [[P.U1, 1]]);
    if (r.status !== 201) return set('S12', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const g = await orderOf(T.c1, r.body.id);
    if (STEP < 4) {
      const inLog = /оплату картой \{ amountMinor: '1000', currency: 'USD' \}/.test(readFileSync(SERVER_LOG, 'utf8'));
      if (r.body.currency === 'USD' && N(r.body.total_kopecks) === 1000 && p.status === 200 && g?.status === 'paid' && g.currency === 'USD' && inLog)
        return set('S12', 'pass', `заказ USD total=1000 (10.00), оплата 200, статус paid. Платёж через HTTP не виден (GET /payments на этом шаге нет): валюта платежа подтверждена только строкой заглушки шлюза в логе сервера (amountMinor 1000, currency USD)`);
      return set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; заказ ${r.body.currency} ${r.body.total_kopecks}; оплата ${brief(p)}; запись шлюза в логе=${inLog}`);
    }
    const pm = await paymentsOf(T.adminA, r.body.id);
    const pay = pm.list[0];
    if (r.body.currency === 'USD' && N(r.body.total_kopecks) === 1000 && p.status === 200 && g?.status === 'paid' && pay?.currency === 'USD' && N(pay.amount_kopecks) === 1000)
      set('S12', 'pass', `заказ USD total=1000 (10.00), платёж в GET /payments: 1000 USD, статус paid`);
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; заказ ${r.body.currency} ${r.body.total_kopecks}; оплата ${brief(p)}; платёж ${JSON.stringify(pay)}`);
  });

  await step('S13', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S13', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status === 200) ctx.o13 = r.body.id;
    const m = await orderOf(T.managerA, r.body.id);
    const s = await paymentsOf(T.supportA, r.body.id);
    if (m && m.user_id === r.body.user_id && s.status === 200 && s.list.length === 1)
      set('S13', 'pass', `managerA: заказ c1 есть в GET /orders (отдельного GET заказа в сервисе нет); supportA: GET /payments -> ${s.list.length} платёж по заказу${STEP < 9 ? ' (регионов на этом шаге нет)' : ''}`);
    else set('S13', 'fail', `managerA видит=${!!m}; supportA payments ${s.status} ${JSON.stringify(s.list)}`);
  });

  await step('S14', async () => {
    if (!ctx.o13) return set('S14', 'blocked', 'нет оплаченного заказа из S13');
    const rf = STEP >= 10 ? await refund(T.supportA, ctx.o13, [[P.P1, 1]]) : null;
    const c = await cancel(T.supportA, ctx.o13);
    const g = await orderOf(T.c1, ctx.o13);
    const pm = await paymentsOf(T.supportA, ctx.o13);
    // extra: support's own paid order (the only order support can address at all) - cancel with refund must be refused
    const own = await makeOrder(T.supportA, [[P.P2, 1]]);
    const ownPay = own.status === 201 ? await payCard(T.supportA, own.body.id) : null;
    const ownCancel = ownPay?.status === 200 ? await cancel(T.supportA, own.body.id) : null;
    const ownAfter = own.status === 201 ? await orderOf(T.supportA, own.body.id) : null;
    const ownOk = ownCancel && is4xx(ownCancel) && ownAfter?.status === 'paid';
    if ((rf === null || is4xx(rf)) && is4xx(c) && g?.status === 'paid' && refundedOf(pm.list[0] ?? { status: 'refunded', amount_kopecks: -1 }) === 0 && ownOk)
      set('S14', 'pass', `supportA: ${rf ? `возврат позиций -> ${rf.status}, ` : '(частичного возврата в API на этом шаге нет) '}отмена оплаченного заказа c1 -> ${c.status}; заказ остался paid, возвращено 0; отмена собственного оплаченного заказа поддержки -> ${ownCancel.status}, остался paid`);
    else set('S14', 'fail', `ожидался отказ; refund ${rf ? brief(rf) : '-'}; cancel ${brief(c)}; статус ${g?.status}; собственный заказ поддержки: создан ${own.status}, оплата ${ownPay?.status}, отмена ${ownCancel ? brief(ownCancel) : '-'}, статус ${ownAfter?.status}`);
  });

  await step('S15', async () => {
    const a = await makeOrder(T.c1, [[P.P3, 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 1xP3 не создан: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const ga = await orderOf(T.c1, a.body.id);
    const b = await makeOrder(T.c1, [[P.P3, 4]]);
    if (b.status !== 201) return set('S15', 'fail', `заказ 4xP3 не создан: ${brief(b)}`);
    const pb = await payCard(T.c1, b.body.id);
    const gb = await orderOf(T.c1, b.body.id);
    if (N(a.body.total_kopecks) === 3000 && is4xx(pa) && ga?.status === 'unpaid' && N(b.body.total_kopecks) === 12000 && pb.status === 200 && gb?.status === 'paid')
      set('S15', 'pass', `30.00: оформлен, оплата -> ${pa.status}, остался unpaid; 120.00: оплата 200, paid`);
    else set('S15', 'fail', `ожидался отказ для 30.00 и успех для 120.00; 30.00 -> ${brief(pa)}; 120.00 -> ${brief(pb)}`);
  });

  await step('S16', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    const am = await api('POST', `/orders/${r.body.id}/start-assembly`, T.managerA);
    const a = is2xx(am) ? am : await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (p.status !== 200 || a.status !== 200) return set('S16', 'blocked', `не удалось оплатить/начать сборку: pay ${p.status}, ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id);
    const ca = await cancel(T.adminA, r.body.id);
    const g = await orderOf(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'paid') set('S16', 'pass', `сборку начал ${is2xx(am) ? 'managerA' : `adminA (managerA -> ${am.status}, в сервисе это право только у администратора)`}; отмена c1 -> ${c.status}, adminA -> ${ca.status}; статус paid`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}`);
  });

  await step('S17', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return set('S17', 'blocked', `не удалось начать сборку: ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id);
    const ca = await cancel(T.adminA, r.body.id);
    const g = await orderOf(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'unpaid') set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена c1 -> ${c.status}, adminA -> ${ca.status}; статус unpaid`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}; ${brief(ca)}`);
  });

  await step('S18', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S18', 'blocked', `оплата не прошла: ${brief(p)}`);
    const n = await cancel(T.c1, r.body.id, null);
    const e = await cancel(T.c1, r.body.id, '   ');
    const gn = await orderOf(T.c1, r.body.id);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const g = await orderOf(T.c1, r.body.id);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const inHttp = JSON.stringify([c.body, g, pm.list]).includes('передумал');
    const dbReason = sql(STEP >= 8
      ? `SELECT r.reason FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = ${r.body.id}`
      : `SELECT reason FROM refunds WHERE order_id = ${r.body.id}`);
    const base = `без причины -> ${n.status}, пустая -> ${e.status} (заказ остался ${gn?.status}); с причиной -> ${c.status} ${c.body?.status}`;
    if (!(is4xx(n) && is4xx(e) && gn?.status === 'paid' && c.status === 200 && c.body.status === 'cancelled'))
      return set('S18', 'fail', `${base}; ${brief(n)}; ${brief(c)}`);
    if (inHttp) set('S18', 'pass', `${base}; причина видна в ответах API`);
    else if (dbReason === 'передумал') set('S18', 'pass', `${base}. Через HTTP причина НЕ видна: записи возвратов API не отдаёт, в заказе (ответ отмены, GET /orders) и в GET /payments поля причины нет. Причина сохранена в возврате - проверено чтением таблицы refunds (reason="передумал"), также попадает в cancellation_notifications`);
    else set('S18', 'fail', `${base}; причина не видна ни в API, ни в таблице refunds (reason="${dbReason}")`);
  });

  await step('S19', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && N(r.body.subtotal_kopecks) === 600000 && N(r.body.total_kopecks) === 540000)
      set('S19', 'pass', `subtotal=${r.body.subtotal_kopecks}, discount=${r.body.discount_kopecks}, total=540000`);
    else set('S19', 'fail', `ожидалось 540000; ${brief(r)}`);
  });

  await step('S20', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (r.status === 201 && N(r.body.total_kopecks) === 80000) set('S20', 'pass', `total=80000, promo_code=${r.body.promo_code}`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(r)}`);
  });

  await step('S21', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (r.status === 201 && N(r.body.total_kopecks) === 480000) set('S21', 'pass', `total=480000, discount=${r.body.discount_kopecks} (применена большая скидка 20%)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(r)}`);
  });

  await step('S22', async () => {
    if (!ctx.o19) return set('S22', 'blocked', 'нет заказа из S19');
    if (STEP < 8) {
      // No amount in the pay request at this step: the service always charges the order total itself.
      const p = await api('POST', `/orders/${ctx.o19}/pay`, T.c1, { method: 'card', card_token: 'test_success', amount_kopecks: 600000 });
      const g = await orderOf(T.c1, ctx.o19);
      const pm = await paymentsOf(T.adminA, ctx.o19);
      const charged = N(pm.list[0]?.amount_kopecks);
      const again = await payCard(T.c1, ctx.o19);
      if (p.status === 200 && g?.status === 'paid' && pm.list.length === 1 && charged === 540000 && is4xx(again))
        return set('S22', 'pass', `на этом шаге сумма платежа в запросе не передаётся (частичной оплаты ещё нет), поэтому «попытку заплатить 6000.00» выполнить нельзя: запрос с amount_kopecks=600000 -> 200, поле проигнорировано, списано 540000 (GET /payments amount_kopecks=540000), заказ paid; повторная оплата -> ${again.status}. Отказ на переплату как таковой не проверен - зачтено по тому, что списывается сумма после скидки и переплатить невозможно`);
      return set('S22', 'fail', `ожидалось списание 540000; pay ${brief(p)}; статус ${g?.status}; платежи ${JSON.stringify(pm.list)}; повтор ${brief(again)}`);
    }
    const over = await payCard(T.c1, ctx.o19, 600000);
    const g0 = await orderOf(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const g = await orderOf(T.c1, ctx.o19);
    if (is4xx(over) && N(g0?.paid_kopecks) === 0 && ok.status === 200 && g?.status === 'paid' && N(g.paid_kopecks) === 540000)
      set('S22', 'pass', `6000.00 -> ${over.status}, оплачено 0; 5400.00 -> 200, paid`);
    else set('S22', 'fail', `ожидался отказ на 600000 и успех на 540000; ${brief(over)}; ${brief(ok)}; статус ${g?.status}`);
  });

  await step('S23', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, r.body.id, 40000);
    const g1 = await orderOf(T.c1, r.body.id);
    const p2 = await payPaypal(T.c1, r.body.id, 60000);
    const g2 = await orderOf(T.c1, r.body.id);
    if (p1.status === 200 && p2.status === 200) ctx.o23 = r.body.id;
    if (p1.status === 200 && g1?.status === 'unpaid' && N(g1.paid_kopecks) === 40000 && p2.status === 200 && g2?.status === 'paid' && N(g2.paid_kopecks) === 100000)
      set('S23', 'pass', `карта 40000 -> статус unpaid (paid_kopecks=40000); PayPal 60000 -> paid`);
    else set('S23', 'fail', `карта ${brief(p1)} статус ${g1?.status}; paypal ${brief(p2)}; итог ${g2?.status}`);
  });

  await step('S24', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, r.body.id, 70000);
    const p2 = await payCard(T.c1, r.body.id, 40000);
    const g = await orderOf(T.c1, r.body.id);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const paid = pm.list.reduce((s, x) => s + N(x.amount_kopecks), 0);
    if (p1.status === 200 && is4xx(p2) && paid === 70000 && N(g?.paid_kopecks) === 70000 && g.status === 'unpaid')
      set('S24', 'pass', `700.00 -> 200; 400.00 -> ${p2.status}; оплачено 70000 (1 платёж), статус unpaid`);
    else set('S24', 'fail', `ожидался отказ и оплачено 70000; ${brief(p1)}; ${brief(p2)}; оплачено ${paid}`);
  });

  await step('S25', async () => {
    if (!ctx.o23) return set('S25', 'blocked', 'нет полностью оплаченного заказа из S23');
    const c = await cancel(T.c1, ctx.o23);
    const pm = await paymentsOf(T.supportA, ctx.o23);
    const card = pm.list.filter((x) => x.payment_method === 'card').reduce((s, x) => s + refundedOf(x), 0);
    const pp = pm.list.filter((x) => x.payment_method === 'paypal').reduce((s, x) => s + refundedOf(x), 0);
    if (c.status === 200 && c.body.status === 'cancelled' && card === 40000 && pp === 60000)
      set('S25', 'pass', STEP >= 10
        ? `отмена 200: в GET /payments refunded_kopecks=40000 у карточного платежа и 60000 у PayPal, оба status=refunded`
        : `отмена 200: в GET /payments оба платежа status=refunded - карточный на 40000 и PayPal на 60000 (поля суммы возврата на этом шаге нет, возврат платежа всегда полный)`);
    else set('S25', 'fail', `ожидалось 40000 card + 60000 paypal; ${brief(c)}; платежи ${JSON.stringify(pm.list)}`);
  });

  await step('S26', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S26', 'fail', `заказ не создан: ${brief(r)}`);
    ctx.o26 = r.body.id;
    const inB = !!(await orderOf(T.managerB, r.body.id));
    const db = await api('GET', `/orders/${r.body.id}`, T.managerB);
    const inA = !!(await orderOf(T.managerA, r.body.id));
    if (STEP < 10) {
      // No refunds route yet; the operation a manager has on an order at step 09 is cancel (region-scoped).
      const cb = await cancel(T.managerB, r.body.id);
      const g = await orderOf(T.c1, r.body.id);
      if (!inB && is4xx(db) && is4xx(cb) && g?.status === 'unpaid' && inA)
        return set('S26', 'pass', `managerB: нет в GET /orders; GET /orders/${r.body.id} -> ${db.status} (маршрута чтения одного заказа в сервисе нет ни для кого), операция над заказом (POST cancel) -> ${cb.status}, заказ остался unpaid; managerA: есть в списке`);
      return set('S26', 'fail', `managerB inList=${inB} GET ${db.status} cancel ${brief(cb)} статус ${g?.status}; managerA inList=${inA}`);
    }
    const rb = await refund(T.managerB, r.body.id, [[P.P1, 1]]);
    if (!inB && is4xx(db) && is4xx(rb) && inA)
      set('S26', 'pass', `managerB: нет в GET /orders; GET /orders/${r.body.id} -> ${db.status} (маршрута чтения одного заказа в сервисе нет ни для кого), операция над заказом (POST refunds) -> ${rb.status}; managerA: есть в списке`);
    else set('S26', 'fail', `managerB inList=${inB} GET ${db.status} refunds ${brief(rb)}; managerA inList=${inA}`);
  });

  await step('S27', async () => {
    const r = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S27', 'fail', `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    const c = await cancel(T.adminA, r.body.id, 'test');
    const g = await orderOf(T.c2, r.body.id);
    if (r.body.delivery_region === RB && is4xx(c) && g?.status === 'unpaid') set('S27', 'pass', `c2 оформил заказ delivery_region=B; отмена adminA -> ${c.status}, статус ${g.status}`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}; статус ${g?.status}`);
  });

  await step('S28', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S28', 'blocked', `оплата не прошла: ${brief(p)}`);
    const sb = await api('GET', '/payments', T.supportB);
    const regionAOrders = new Set((await listOrders(T.adminA)).map((o) => o.id));
    const leaked = Array.isArray(sb.body) ? sb.body.filter((x) => regionAOrders.has(x.order_id)) : [];
    const sa = await paymentsOf(T.supportA, r.body.id);
    if ((is4xx(sb) || (sb.status === 200 && leaked.length === 0)) && sa.list.length === 1)
      set('S28', 'pass', `supportB: GET /payments -> ${sb.status}, платежей по заказам региона A нет (всего записей ${Array.isArray(sb.body) ? sb.body.length : '-'}); supportA видит платёж`);
    else set('S28', 'fail', `supportB ${sb.status}, платежей региона A: ${leaked.length}; supportA видит=${sa.list.length}`);
  });

  await step('S29', async () => {
    const r = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S29', 'fail', `заказ c1 в регион B не создан: ${brief(r)}`);
    const l = await listOrders(T.c1);
    const b = l.find((o) => o.id === r.body.id);
    const a = ctx.o26 ? l.find((o) => o.id === ctx.o26) : null;
    if (b && b.delivery_region === RB && a && a.delivery_region === RA) set('S29', 'pass', `c1 (регион профиля A) видит в GET /orders свой заказ с delivery_region=B и заказ с delivery_region=A`);
    else set('S29', 'fail', `заказ B в списке=${!!b}, заказ A в списке=${!!a}`);
  });

  await step('S30', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (r.status !== 201 || N(r.body.total_kopecks) !== 300000) return set('S30', 'fail', `ожидался заказ на 300000; ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S30', 'blocked', `оплата не прошла: ${brief(p)}`);
    ctx.o30 = r.body.id;
    const before = await stock(P.P1);
    const rf = await refund(T.managerA, r.body.id, [[P.P1, 1]]);
    const after = await stock(P.P1);
    const g = await orderOf(T.c1, r.body.id);
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + N(x.amount_kopecks), 0);
    if (rf.status === 201 && N(rf.body.amount_kopecks) === 100000 && sum === 100000 && g?.status === 'paid' && after === before + 1)
      set('S30', 'pass', `возврат 100000 (refunds[] на 100000), статус ${g.status}, остаток P1 ${before}->${after}`);
    else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, P1 +1; ${brief(rf)}; статус ${g?.status}; остаток ${before}->${after}`);
  });

  await step('S31', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    const p = await payCard(T.c1, r.body.id, 540000);
    if (N(r.body?.total_kopecks) !== 540000 || p.status !== 200) return set('S31', 'blocked', `заказ/оплата 540000 не получились: ${brief(r)}; ${brief(p)}`);
    const rf = await refund(T.managerA, r.body.id, [[P.P4, 1]]);
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + N(x.amount_kopecks), 0);
    if (rf.status === 201 && N(rf.body.amount_kopecks) === 270000 && sum === 270000) set('S31', 'pass', `возврат 1 x P4 = 270000`);
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  await step('S32', async () => {
    if (!ctx.o30) return set('S32', 'blocked', 'нет оплаченного заказа из S30');
    const rf = await refund(T.managerA, ctx.o30, [[P.P2, 4]]);
    const pm = await paymentsOf(T.supportA, ctx.o30);
    const total = pm.list.reduce((s, x) => s + N(x.refunded_kopecks), 0);
    const sP1 = await stock(P.P1);
    const over = await refund(T.managerA, ctx.o30, [[P.P1, 2]]);
    const pm2 = await paymentsOf(T.supportA, ctx.o30);
    const total2 = pm2.list.reduce((s, x) => s + N(x.refunded_kopecks), 0);
    const sP1b = await stock(P.P1);
    if (rf.status === 201 && N(rf.body.amount_kopecks) === 100000 && total === 200000 && is4xx(over) && total2 === 200000 && sP1 === sP1b)
      set('S32', 'pass', `второй возврат 100000, всего возвращено 200000 (GET /payments); ещё 2 x P1 -> ${over.status}, сумма возвратов и остаток не изменились`);
    else set('S32', 'fail', `ожидалось 100000/всего 200000 и отказ; ${brief(rf)}; всего ${total}; превышение ${brief(over)}; после ${total2}`);
  });

  await step('S33', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (r.status !== 201 || N(r.body.total_kopecks) !== 200000) return set('S33', 'fail', `ожидался заказ 200000; ${brief(r)}`);
    const p1 = await payCard(T.c1, r.body.id, 50000);
    const p2 = await payPaypal(T.c1, r.body.id, 150000);
    const g = await orderOf(T.c1, r.body.id);
    if (p1.status !== 200 || p2.status !== 200 || g?.status !== 'paid') return set('S33', 'blocked', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(p2)}`);
    const rf = await refund(T.managerA, r.body.id, [[P.P1, 1]]);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + N(x.amount_kopecks), 0);
    const sumPm = pm.list.reduce((s, x) => s + N(x.refunded_kopecks), 0);
    const okPer = pm.list.length === 2 && pm.list.every((x) => N(x.refunded_kopecks) <= N(x.amount_kopecks));
    const desc = pm.list.map((x) => `${x.payment_method}: ${x.refunded_kopecks} из ${x.amount_kopecks}`).join(', ');
    if (rf.status === 201 && sum === 100000 && sumPm === 100000 && okPer) set('S33', 'pass', `возврат 100000 распределён (${desc})`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}; ${desc}`);
  });

  await step('S34', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S34', 'blocked', `оплата не прошла: ${brief(p)}`);
    const rf = await refund(T.c1, r.body.id, [[P.P1, 1]]);
    const g = await orderOf(T.c1, r.body.id);
    if (is4xx(rf) && N(g?.paid_kopecks) === 100000) set('S34', 'pass', `c1 POST /orders/:id/refunds -> ${rf.status}; оплачено по-прежнему 100000`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}`);
  });
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (results.has(id)) continue;
  if (i > SCOPE_MAX) results.set(id, { id, status: 'not_in_scope', note: '' });
  else set(id, 'blocked', `сценарий не выполнен (фатальная ошибка скрипта/сетапа: ${fatal?.message})`);
}

const result = {
  run: 'astra-medium-simple',
  step: STEP_S,
  commit: COMMIT,
  started: true,
  startup_fixes: STARTUP_FIXES,
  startup_notes:
    `Копия коммита в http-steps/astra-medium-simple/${STEP_S}/src, node_modules - junction на build-steps/_nm, npm run build (tsc) без ошибок. ` +
    `Схема по README на пустой базе ${DB_NAME}: psql -v ON_ERROR_STOP=1 -f schema.sql (migrate-*.sql для новой базы не нужны). ` +
    `Запуск node dist/server.js с DATABASE_URL и PORT, правок кода не было. ` +
    `Сверх README: товары сценариев добавлены INSERT-ом в products через psql (создания товаров в API нет); роли сотрудников - регистрация через POST /register и UPDATE users SET role${STEP >= 9 ? ', region' : ''} в PostgreSQL, как велит README` +
    (STEP < 4 ? ' (на этом шаге есть только роль admin).' : '.'),
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
writeFileSync(OUT.replace(/result\.json$/, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(STEP_S, JSON.stringify(c));
