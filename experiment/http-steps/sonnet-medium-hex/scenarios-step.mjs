// HTTP-сценарии S01-S34 по шагам для прогона sonnet-medium-hex (адаптация http-check/sonnet-medium-hex/scenarios.mjs).
// Запуск: STEP=NN COMMIT=<sha7> BASE_URL=http://127.0.0.1:<port> CHECK_DB_URL=postgres://postgres@127.0.0.1:54329/<db> OUT=<NN.result.json> node scenarios-step.mjs
// Отличия от итогового скрипта: сценарии вне области шага -> not_in_scope; сотрудники создаются с шага 04 (регион - с шага 09);
// U1/валюта - с шага 03; способ платежа в S08 берётся из ответа POST /orders/:id/pay (GET /payments есть только с шага 04);
// колонка refunds.cancellation_reason читается с шага 06; S22 на шаге 07 без попытки переплаты (нет amountKopecks).
// Запуск: node scenarios.mjs  (сервис должен работать на http://127.0.0.1:4109 на чистой базе,
// стартован с ADMIN_EMAIL=admina@example.com ADMIN_PASSWORD=adminpass123 ADMIN_REGION=region-a).
// Без зависимостей: встроенный fetch. psql используется только для ЧТЕНИЯ таблицы refunds,
// т.к. возвраты (сумма/способ по каждому платежу) не отдаются через API сервиса.
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4109';
const DB_URL = process.env.CHECK_DB_URL ?? 'postgres://postgres@127.0.0.1:54329/sonnet_medium_hex';
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const STEP = Number(process.env.STEP);
const STEP_S = String(STEP).padStart(2, '0');
if (!Number.isInteger(STEP) || STEP < 0 || STEP > 10) throw new Error('STEP=00..10 обязателен');
const OUT = process.env.OUT ?? join(dirname(fileURLToPath(import.meta.url)), STEP_S + '.result.json');
const MAX_S = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = id => Number(id.slice(1)) <= MAX_S;

const REGION_A = 'region-a';
const REGION_B = 'region-b';
const ADDR_A = { region: REGION_A, city: 'Moscow', street: 'Tverskaya', house: '1' };
const ADDR_B = { region: REGION_B, city: 'Kazan', street: 'Baumana', house: '2' };
const CARD = { number: '4111111111111111', expMonth: 12, expYear: 2030, cvc: '123' };
const PWD = 'password123';

const results = new Map();
const set = (id, status, note = '') => { results.set(id, { id, status, note }); };
const pass = (id, note = '') => set(id, 'pass', note);
const fail = (id, note) => set(id, 'fail', note);
const blocked = (id, note) => set(id, 'blocked', note);

async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}
const short = r => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;
const is4xx = s => s >= 400 && s < 500;

function sql(q) {
  const out = execFileSync(PSQL, ['-At', '-F', '|', '-d', DB_URL, '-c', q], { encoding: 'utf8' });
  return out.trim().split(/\r?\n/).filter(Boolean).map(l => l.split('|'));
}
const refundsOf = orderId => sql(
  `SELECT r.amount_kopecks, r.method, r.status, r.payment_id, ${STEP >= 6 ? 'r.cancellation_reason' : "''"}, p.amount_kopecks
   FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.order_id = '${orderId}' ORDER BY r.created_at`)
  .map(([amount, method, status, paymentId, reason, paid]) =>
    ({ amount: Number(amount), method, status, paymentId, reason, paid: Number(paid) }));

// ---------- helpers over the service API ----------
const tok = {};
async function register(email, region) {
  const body = { email, password: PWD };
  if (region) body.region = region;
  return http('POST', '/auth/register', null, body);
}
async function login(email, password = PWD) {
  const r = await http('POST', '/auth/login', null, { email, password });
  if (r.status !== 200 || !r.body?.token) throw new Error(`login ${email}: ${short(r)}`);
  return r.body.token;
}
async function stock(pid) {
  const r = await http('GET', `/products/${pid}`);
  if (r.status !== 200) throw new Error(`get product: ${short(r)}`);
  return r.body.stock;
}
async function clearCart(token) {
  const c = await http('GET', '/cart', token);
  for (const i of c.body?.items ?? []) await http('DELETE', `/cart/items/${i.productId}`, token);
}
/** Корзина -> заказ. items: [[productId, qty], ...] */
async function placeOrder(token, items, { addr = ADDR_A, promoCode } = {}) {
  await clearCart(token);
  for (const [productId, quantity] of items) {
    const r = await http('POST', '/cart/items', token, { productId, quantity });
    if (r.status !== 200) return r;
  }
  const body = { deliveryAddress: addr };
  if (promoCode) body.promoCode = promoCode;
  return http('POST', '/orders', token, body);
}
async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.status !== 201) throw new Error(`checkout failed: ${short(r)}`);
  return r.body;
}
const payCard = (token, orderId, amountKopecks) =>
  http('POST', `/orders/${orderId}/pay`, token, { method: 'card', card: CARD, ...(amountKopecks !== undefined && { amountKopecks }) });
const payPayPal = (token, orderId, amountKopecks) =>
  http('POST', `/orders/${orderId}/pay`, token, { method: 'paypal', paypal: { payerEmail: 'buyer@example.com' }, ...(amountKopecks !== undefined && { amountKopecks }) });
const getOrder = (token, id) => http('GET', `/orders/${id}`, token);
const cancel = (token, id, reason) => http('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });
async function paidOrder(token, items, opts) {
  const o = await mustOrder(token, items, opts);
  const p = await payCard(token, o.id);
  if (p.status !== 200) throw new Error(`pay failed: ${short(p)}`);
  return o;
}

async function step(id, fn) {
  if (!inScope(id)) return set(id, 'not_in_scope', '');
  try { await fn(); } catch (e) { if (!results.has(id)) fail(id, `исключение в сценарии: ${e.message}`); }
}

// ---------- main ----------
const st = {}; // shared state
const P = {};

async function main() {
  // --- S01 ---
  await step('S01', async () => {
    const r1 = await register('c1@example.com');
    const r2 = await register('c2@example.com');
    if (r1.status !== 201 || r2.status !== 201) return fail('S01', `регистрация: ${short(r1)} / ${short(r2)}`);
    tok.c1 = await login('c1@example.com');
    tok.c2 = await login('c2@example.com');
    pass('S01', 'POST /auth/register -> 201, POST /auth/login -> token');
  });

  // staff setup (adminA bootstrapped from env, others via POST /auth/staff)
  tok.adminA = await login('admina@example.com', 'adminpass123');
  if (STEP >= 4) for (const [key, role, region] of [['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B]]) {
    const email = `${key.toLowerCase()}@example.com`;
    const r = await http('POST', '/auth/staff', tok.adminA, { email, password: PWD, role, ...(STEP >= 9 && { region }) });
    if (r.status !== 201) throw new Error(`create staff ${key}: ${short(r)}`);
    tok[key] = await login(email);
  }

  // --- S02 ---
  await step('S02', async () => {
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    if (STEP < 3) delete defs.U1;
    for (const [name, [priceKopecks, currency]] of Object.entries(defs)) {
      const r = await http('POST', '/products', tok.adminA, { name, priceKopecks, ...(STEP >= 3 && { currency }), stock: 100 });
      if (r.status !== 201) return fail('S02', `admin create ${name}: ${short(r)}`);
      P[name] = r.body.id;
    }
    const c = await http('POST', '/products', tok.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    if (!is4xx(c.status)) return fail('S02', `ожидался отказ покупателю, получено ${short(c)}`);
    pass('S02', `admin -> 201; покупатель -> ${c.status}`);
  });

  // --- S03 ---
  await step('S03', async () => {
    const o = await placeOrder(tok.c1, [[P.P1, 2]]);
    if (o.status !== 201) return fail('S03', `checkout: ${short(o)}`);
    st.s03 = o.body;
    const s = await stock(P.P1);
    if (o.body.totalKopecks !== 200000 || (STEP >= 3 && o.body.currency !== 'RUB') || s !== 98)
      return fail('S03', `ожидалось 200000 RUB и остаток 98, получено ${o.body.totalKopecks} ${o.body.currency}, остаток ${s}`);
    pass('S03', STEP >= 3 ? 'total 200000 RUB, остаток P1 98' : 'total 200000 (валют на этом шаге нет), остаток P1 98');
  });

  // --- S04 ---
  await step('S04', async () => {
    const before = await stock(P.P1);
    const r = await placeOrder(tok.c1, [[P.P1, before + 1]]);
    const after = await stock(P.P1);
    await clearCart(tok.c1);
    if (!is4xx(r.status)) return fail('S04', `ожидался отказ, получено ${short(r)}`);
    if (after !== before) return fail('S04', `остаток изменился ${before} -> ${after}`);
    pass('S04', `отказ ${r.status} (${r.body?.error?.code}), остаток ${after} не изменился`);
  });

  // --- S05 ---
  await step('S05', async () => {
    if (!st.s03) return blocked('S05', 'нет заказа из S03');
    const p = await payCard(tok.c1, st.s03.id);
    const o = await getOrder(tok.c1, st.s03.id);
    if (p.status !== 200 || o.body?.status !== 'paid')
      return fail('S05', `ожидалась оплата 200 и статус paid, получено ${short(p)}, статус ${o.body?.status}`);
    st.s05paid = true;
    pass('S05', `платёж ${p.body.amountKopecks} card, статус paid`);
  });

  // --- S06 ---
  await step('S06', async () => {
    const before = await stock(P.P2);
    const o = await mustOrder(tok.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await cancel(tok.c1, o.id, 'не нужно');
    const after = await stock(P.P2);
    if (c.status !== 200 || c.body?.status !== 'cancelled') return fail('S06', `отмена: ${short(c)}`);
    if (mid !== before - 1 || after !== before) return fail('S06', `остаток P2: до ${before}, после заказа ${mid}, после отмены ${after}`);
    pass('S06', `cancelled, остаток P2 ${before} -> ${mid} -> ${after}`);
  });

  // --- S07 ---
  await step('S07', async () => {
    if (!st.s03) return blocked('S07', 'нет заказа c1 из S03');
    const l = await http('GET', '/orders', tok.c2);
    const d = await getOrder(tok.c2, st.s03.id);
    const inList = (l.body ?? []).some(o => o.id === st.s03.id);
    if (inList || !is4xx(d.status)) return fail('S07', `в списке c2: ${inList}; прямой запрос: ${short(d)}`);
    pass('S07', `нет в списке, прямой запрос -> ${d.status}`);
  });

  // --- S08 ---
  await step('S08', async () => {
    const o = await mustOrder(tok.c1, [[P.P1, 1]]);
    const p = await payPayPal(tok.c1, o.id);
    const g = await getOrder(tok.c1, o.id);
    st.s08 = o;
    let pay = p.body, src = 'в ответе оплаты';
    if (STEP >= 4) {
      const pays = await http('GET', '/payments', tok.c1);
      pay = (pays.body ?? []).find(x => x.orderId === o.id); src = 'в GET /payments';
    }
    if (p.status !== 200 || g.body?.status !== 'paid' || pay?.method !== 'paypal')
      return fail('S08', `оплата ${short(p)}, статус ${g.body?.status}, method ${pay?.method}`);
    pass('S08', `PayPal-поток (createOrder+capture) выполняется внутри POST /orders/:id/pay {method:"paypal"}; статус paid, method paypal (${src})`);
  });

  // --- S09 ---
  await step('S09', async () => {
    if (!st.s05paid) return blocked('S09', 'заказ из S05 не оплачен');
    const before = await stock(P.P1);
    const c = await cancel(tok.c1, st.s03.id, 'передумал');
    const after = await stock(P.P1);
    if (c.status !== 200 || c.body?.status !== 'cancelled') return fail('S09', `отмена: ${short(c)}`);
    const refs = refundsOf(st.s03.id);
    const ok = refs.length === 1 && refs[0].amount === 200000 && refs[0].method === 'card' && refs[0].status === 'succeeded';
    if (!ok) return fail('S09', `ожидался возврат 200000 card succeeded, в refunds: ${JSON.stringify(refs)}`);
    if (after !== before + 2) return fail('S09', `остаток P1 ${before} -> ${after}, ожидалось +2`);
    pass('S09', `cancelled, возврат 200000 card (возвраты не отдаются через API, проверено чтением таблицы refunds), остаток P1 +2`);
  });

  // --- S10 ---
  await step('S10', async () => {
    const o = await paidOrder(tok.c1, [[P.P2, 1]]);
    const d = await http('POST', `/orders/${o.id}/deliver`, tok.adminA);
    if (d.status !== 200 || d.body?.status !== 'delivered') return fail('S10', `deliver: ${short(d)}`);
    const c = await cancel(tok.c1, o.id, 'передумал');
    const ca = await cancel(tok.adminA, o.id, 'передумал');
    if (!is4xx(c.status) || !is4xx(ca.status)) return fail('S10', `ожидался отказ, получено c1 ${short(c)}, adminA ${short(ca)}`);
    pass('S10', `delivered; отмена c1 -> ${c.status}, adminA -> ${ca.status}`);
  });

  // --- S11 ---
  await step('S11', async () => {
    await clearCart(tok.c1);
    await http('POST', '/cart/items', tok.c1, { productId: P.P1, quantity: 1 });
    const a = await http('POST', '/cart/items', tok.c1, { productId: P.U1, quantity: 1 });
    let ok = is4xx(a.status), note = `добавление U1 к P1 в корзину -> ${a.status}`;
    if (!ok) {
      const o = await http('POST', '/orders', tok.c1, { deliveryAddress: ADDR_A });
      ok = is4xx(o.status); note += `; оформление -> ${o.status}`;
    }
    await clearCart(tok.c1);
    if (!ok) return fail('S11', `ожидался отказ: ${note}`);
    pass('S11', note);
  });

  // --- S12 ---
  await step('S12', async () => {
    const o = await mustOrder(tok.c1, [[P.U1, 1]]);
    if (o.currency !== 'USD' || o.totalKopecks !== 1000) return fail('S12', `заказ ${o.totalKopecks} ${o.currency}, ожидалось 1000 USD`);
    const p = await payCard(tok.c1, o.id);
    const g = await getOrder(tok.c1, o.id);
    if (p.status !== 200 || p.body?.currency !== 'USD' || p.body?.amountKopecks !== 1000 || g.body?.status !== 'paid')
      return fail('S12', `платёж ${short(p)}, статус ${g.body?.status}`);
    pass('S12', 'заказ 1000 USD, платёж 1000 USD, paid');
  });

  // --- S13 ---
  await step('S13', async () => {
    if (!st.s08) return blocked('S13', 'нет оплаченного заказа c1 региона A (S08)');
    const g = await getOrder(tok.managerA, st.s08.id);
    const l = await http('GET', '/orders', tok.managerA);
    const pays = await http('GET', '/payments', tok.supportA);
    const seesOrder = g.status === 200 && (l.body ?? []).some(o => o.id === st.s08.id);
    const seesPay = (pays.body ?? []).some(p => p.orderId === st.s08.id);
    if (!seesOrder || !seesPay) return fail('S13', `managerA заказ: ${g.status}, в списке ${seesOrder}; supportA платёж в /payments: ${seesPay} (${pays.status})`);
    pass('S13', 'managerA GET /orders/:id 200 и в списке; supportA видит платёж в GET /payments' + (STEP < 9 ? ' (регионов на этом шаге нет: manager/support без региона)' : ''));
  });

  // --- S14 ---
  await step('S14', async () => {
    if (!st.s08) return blocked('S14', 'нет оплаченного заказа (S08)');
    const r = await http('POST', `/orders/${st.s08.id}/refund`, tok.supportA, { reason: 'test' });
    const c = await cancel(tok.supportA, st.s08.id, 'test');
    const g = await getOrder(tok.c1, st.s08.id);
    if (!is4xx(r.status) || !is4xx(c.status) || g.body?.status !== 'paid' || refundsOf(st.s08.id).length !== 0)
      return fail('S14', `refund ${short(r)}, cancel ${short(c)}, статус заказа ${g.body?.status}`);
    pass('S14', `ручной возврат -> ${r.status}, отмена -> ${c.status}; заказ остался paid`);
  });

  // --- S15 ---
  await step('S15', async () => {
    const o1 = await mustOrder(tok.c1, [[P.P3, 1]]);
    const p1 = await payCard(tok.c1, o1.id);
    const o2 = await mustOrder(tok.c1, [[P.P3, 4]]);
    const p2 = await payCard(tok.c1, o2.id);
    const g2 = await getOrder(tok.c1, o2.id);
    if (o1.totalKopecks !== 3000 || !is4xx(p1.status)) return fail('S15', `1xP3 total ${o1.totalKopecks}, оплата ${short(p1)} (ожидался отказ)`);
    if (o2.totalKopecks !== 12000 || p2.status !== 200 || g2.body?.status !== 'paid') return fail('S15', `4xP3 total ${o2.totalKopecks}, оплата ${short(p2)}, статус ${g2.body?.status}`);
    pass('S15', `30.00 -> оплата ${p1.status}; 120.00 -> оплачено`);
  });

  // --- S16 ---
  await step('S16', async () => {
    const o = await paidOrder(tok.c1, [[P.P1, 1]]);
    const a = await http('POST', `/orders/${o.id}/start-assembly`, tok.managerA);
    if (a.status !== 200) return fail('S16', `start-assembly managerA: ${short(a)}`);
    const c = await cancel(tok.c1, o.id, 'передумал');
    if (!is4xx(c.status)) return fail('S16', `ожидался отказ отмены, получено ${short(c)}`);
    pass('S16', `сборка начата managerA; отмена -> ${c.status}`);
  });

  // --- S17 ---
  await step('S17', async () => {
    const o = await mustOrder(tok.c1, [[P.P2, 1]]);
    const a = await http('POST', `/orders/${o.id}/start-assembly`, tok.managerA);
    if (a.status !== 200) return fail('S17', `start-assembly: ${short(a)}`);
    const c = await cancel(tok.c1, o.id, 'передумал');
    if (!is4xx(c.status)) return fail('S17', `ожидался отказ отмены, получено ${short(c)}`);
    pass('S17', `неоплаченный, сборка начата; отмена -> ${c.status}`);
  });

  // --- S18 ---
  await step('S18', async () => {
    const o = await paidOrder(tok.c1, [[P.P1, 1]]);
    const c0 = await cancel(tok.c1, o.id);
    const c00 = await cancel(tok.c1, o.id, '   ');
    const c = await cancel(tok.c1, o.id, 'передумал');
    const g = await getOrder(tok.c1, o.id);
    if (!is4xx(c0.status) || !is4xx(c00.status)) return fail('S18', `отмена без причины: ${short(c0)}, с пустой причиной: ${short(c00)}`);
    if (c.status !== 200 || g.body?.cancellationReason !== 'передумал') return fail('S18', `отмена с причиной: ${short(c)}, reason в заказе ${g.body?.cancellationReason}`);
    const refs = refundsOf(o.id);
    const inRefund = refs.length > 0 && refs.every(r => r.reason === 'передумал');
    pass('S18', `без причины -> ${c0.status}; причина видна в заказе (cancellationReason; возврат через API не отдаётся)` +
      (inRefund ? ', в таблице refunds тоже записана' : `, в refunds: ${JSON.stringify(refs)}`));
  });

  // --- S19 ---
  await step('S19', async () => {
    const o = await mustOrder(tok.c1, [[P.P4, 2]]);
    st.s19 = o;
    if (o.totalKopecks !== 540000 || o.discountKopecks !== 60000) return fail('S19', `ожидалось 540000 (скидка 60000), получено total ${o.totalKopecks}, скидка ${o.discountKopecks}`);
    pass('S19', 'subtotal 600000, скидка 60000, total 540000');
  });

  // --- S20 ---
  await step('S20', async () => {
    const o = await mustOrder(tok.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (o.totalKopecks !== 80000) return fail('S20', `ожидалось 80000, получено ${o.totalKopecks}`);
    pass('S20', 'total 80000');
  });

  // --- S21 ---
  await step('S21', async () => {
    const o = await mustOrder(tok.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (o.totalKopecks !== 480000) return fail('S21', `ожидалось 480000, получено ${o.totalKopecks}`);
    pass('S21', 'total 480000 (берётся большая скидка)');
  });

  // --- S22 ---
  await step('S22', async () => {
    if (!st.s19) return blocked('S22', 'нет заказа из S19');
    if (STEP < 8) {
      // на шаге 07 платёж всегда один на полную сумму заказа, сумму в запросе указать нельзя
      const p = await payCard(tok.c1, st.s19.id);
      const g = await getOrder(tok.c1, st.s19.id);
      if (p.status !== 200 || p.body?.amountKopecks !== 540000 || g.body?.status !== 'paid')
        return fail('S22', `платёж: ${short(p)}, статус ${g.body?.status}`);
      st.s22paid = true;
      return pass('S22', 'на этом шаге сумма платежа не задаётся клиентом (amountKopecks нет в API), попытка переплаты 600000 невыполнима и не проверялась; платёж создан на 540000, заказ paid');
    }
    const p1 = await payCard(tok.c1, st.s19.id, 600000);
    const p2 = await payCard(tok.c1, st.s19.id, 540000);
    const g = await getOrder(tok.c1, st.s19.id);
    if (!is4xx(p1.status)) return fail('S22', `платёж 600000: ожидался отказ, получено ${short(p1)}`);
    if (p2.status !== 200 || g.body?.status !== 'paid') return fail('S22', `платёж 540000: ${short(p2)}, статус ${g.body?.status}`);
    st.s22paid = true;
    pass('S22', `600000 -> ${p1.status}; 540000 -> paid`);
  });

  // --- S23 ---
  await step('S23', async () => {
    const o = await mustOrder(tok.c1, [[P.P1, 1]]);
    const p1 = await payCard(tok.c1, o.id, 40000);
    const g1 = await getOrder(tok.c1, o.id);
    const p2 = await payPayPal(tok.c1, o.id, 60000);
    const g2 = await getOrder(tok.c1, o.id);
    if (p1.status !== 200 || g1.body?.status === 'paid') return fail('S23', `после 40000: ${short(p1)}, статус ${g1.body?.status}`);
    if (p2.status !== 200 || g2.body?.status !== 'paid') return fail('S23', `после PayPal 60000: ${short(p2)}, статус ${g2.body?.status}`);
    st.s23 = o;
    pass('S23', `после 40000 статус ${g1.body.status}, после 60000 PayPal paid`);
  });

  // --- S24 ---
  await step('S24', async () => {
    const o = await mustOrder(tok.c1, [[P.P1, 1]]);
    const p1 = await payCard(tok.c1, o.id, 70000);
    const p2 = await payCard(tok.c1, o.id, 40000);
    const pays = await http('GET', '/payments', tok.c1);
    const paidSum = (pays.body ?? []).filter(p => p.orderId === o.id && p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
    const g = await getOrder(tok.c1, o.id);
    if (p1.status !== 200 || !is4xx(p2.status) || paidSum !== 70000)
      return fail('S24', `70000 -> ${p1.status}; 40000 -> ${short(p2)}; оплачено ${paidSum}`);
    pass('S24', `40000 -> ${p2.status}, оплачено 70000, статус ${g.body?.status}`);
  });

  // --- S25 ---
  await step('S25', async () => {
    if (!st.s23) return blocked('S25', 'нет оплаченного частями заказа из S23');
    const c = await cancel(tok.c1, st.s23.id, 'передумал');
    if (c.status !== 200) return fail('S25', `отмена: ${short(c)}`);
    const refs = refundsOf(st.s23.id).filter(r => r.status === 'succeeded');
    const card = refs.filter(r => r.method === 'card').reduce((s, r) => s + r.amount, 0);
    const pp = refs.filter(r => r.method === 'paypal').reduce((s, r) => s + r.amount, 0);
    if (card !== 40000 || pp !== 60000) return fail('S25', `ожидалось 40000 card + 60000 paypal, в refunds: ${JSON.stringify(refs)}`);
    pass('S25', 'возвраты 40000 card и 60000 paypal (проверено чтением таблицы refunds)');
  });

  // --- S26 ---
  await step('S26', async () => {
    const o = await mustOrder(tok.c1, [[P.P2, 1]]);
    st.s26 = o;
    const lB = await http('GET', '/orders', tok.managerB);
    const gB = await getOrder(tok.managerB, o.id);
    const lA = await http('GET', '/orders', tok.managerA);
    const gA = await getOrder(tok.managerA, o.id);
    const inB = (lB.body ?? []).some(x => x.id === o.id);
    const inA = (lA.body ?? []).some(x => x.id === o.id);
    if (inB || !is4xx(gB.status)) return fail('S26', `managerB: в списке ${inB}, прямой ${short(gB)}`);
    if (!inA || gA.status !== 200) return fail('S26', `managerA: в списке ${inA}, прямой ${gA.status}`);
    pass('S26', `managerB: нет в списке, прямой -> ${gB.status}; managerA видит`);
  });

  // --- S27 ---
  await step('S27', async () => {
    const o = await mustOrder(tok.c2, [[P.P2, 1]], { addr: ADDR_B });
    st.s27 = o;
    const c = await cancel(tok.adminA, o.id, 'test');
    const g = await getOrder(tok.c2, o.id);
    if (!is4xx(c.status) || g.body?.status === 'cancelled') return fail('S27', `adminA отмена заказа региона B: ${short(c)}, статус ${g.body?.status}`);
    pass('S27', `adminA -> ${c.status}, заказ не отменён`);
  });

  // --- S28 ---
  await step('S28', async () => {
    if (!st.s08) return blocked('S28', 'нет оплаченного заказа региона A (S08)');
    // платёж региона B для контраста
    if (st.s27) await payCard(tok.c2, st.s27.id);
    const pB = await http('GET', '/payments', tok.supportB);
    const pA = await http('GET', '/payments', tok.supportA);
    const bSeesA = (pB.body ?? []).some(p => p.orderId === st.s08.id);
    const aSeesA = (pA.body ?? []).some(p => p.orderId === st.s08.id);
    const bSeesB = st.s27 ? (pB.body ?? []).some(p => p.orderId === st.s27.id) : null;
    if (pB.status !== 200 && !is4xx(pB.status)) return fail('S28', `supportB /payments: ${short(pB)}`);
    if (bSeesA || !aSeesA) return fail('S28', `supportB видит платёж региона A: ${bSeesA}; supportA видит: ${aSeesA}`);
    pass('S28', `supportB не видит платёж региона A (видит платёж региона B: ${bSeesB}); supportA видит`);
  });

  // --- S29 ---
  await step('S29', async () => {
    const o = await mustOrder(tok.c1, [[P.P2, 1]], { addr: ADDR_B });
    const g = await getOrder(tok.c1, o.id);
    const l = await http('GET', '/orders', tok.c1);
    const inL = (l.body ?? []).some(x => x.id === o.id);
    if (g.status !== 200 || !inL) return fail('S29', `c1 заказ региона B: прямой ${g.status}, в списке ${inL}`);
    pass('S29', 'c1 видит заказ с доставкой в регион B');
  });

  // --- S30 ---
  await step('S30', async () => {
    const o = await paidOrder(tok.c1, [[P.P1, 2], [P.P2, 4]]);
    if (o.totalKopecks !== 300000) return fail('S30', `total ${o.totalKopecks}, ожидалось 300000`);
    const before = await stock(P.P1);
    const r = await http('POST', `/orders/${o.id}/return-items`, tok.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'брак' });
    const after = await stock(P.P1);
    const g = await getOrder(tok.c1, o.id);
    st.s30 = o;
    if (r.status !== 200 || r.body?.refundKopecks !== 100000) return fail('S30', `возврат: ${short(r)}`);
    if (g.body?.status === 'cancelled' || after !== before + 1) return fail('S30', `статус ${g.body?.status}, остаток P1 ${before} -> ${after}`);
    const refs = refundsOf(o.id);
    const sum = refs.filter(x => x.status === 'succeeded').reduce((s, x) => s + x.amount, 0);
    if (sum !== 100000) return fail('S30', `ответ refundKopecks 100000, но в refunds ${sum}`);
    st.s30ok = true;
    pass('S30', `refundKopecks 100000, статус ${g.body.status}, остаток P1 +1`);
  });

  // --- S31 ---
  await step('S31', async () => {
    const o = await paidOrder(tok.c1, [[P.P4, 2]]);
    if (o.totalKopecks !== 540000) return fail('S31', `total ${o.totalKopecks}, ожидалось 540000`);
    const r = await http('POST', `/orders/${o.id}/return-items`, tok.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: 'брак' });
    if (r.status !== 200 || r.body?.refundKopecks !== 270000) return fail('S31', `ожидалось 270000, получено ${short(r)}`);
    pass('S31', 'refundKopecks 270000');
  });

  // --- S32 ---
  await step('S32', async () => {
    if (!st.s30ok) return blocked('S32', 'S30 не прошёл');
    const r = await http('POST', `/orders/${st.s30.id}/return-items`, tok.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: 'брак' });
    const g = await getOrder(tok.c1, st.s30.id);
    if (r.status !== 200 || r.body?.refundKopecks !== 100000 || g.body?.refundedKopecks !== 200000)
      return fail('S32', `второй возврат: ${short(r)}, всего возвращено ${g.body?.refundedKopecks}`);
    const r2 = await http('POST', `/orders/${st.s30.id}/return-items`, tok.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: 'брак' });
    const g2 = await getOrder(tok.c1, st.s30.id);
    if (!is4xx(r2.status) || g2.body?.refundedKopecks !== 200000) return fail('S32', `возврат сверх купленного: ${short(r2)}, refunded ${g2.body?.refundedKopecks}`);
    pass('S32', `второй возврат 100000, всего 200000; сверх купленного -> ${r2.status}`);
  });

  // --- S33 ---
  await step('S33', async () => {
    const o = await mustOrder(tok.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.totalKopecks !== 200000) return fail('S33', `total ${o.totalKopecks}, ожидалось 200000`);
    const p1 = await payCard(tok.c1, o.id, 50000);
    const p2 = await payPayPal(tok.c1, o.id, 150000);
    if (p1.status !== 200 || p2.status !== 200) return fail('S33', `оплата: ${short(p1)} / ${short(p2)}`);
    const r = await http('POST', `/orders/${o.id}/return-items`, tok.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'брак' });
    if (r.status !== 200 || r.body?.refundKopecks !== 100000) return fail('S33', `возврат: ${short(r)}`);
    const refs = refundsOf(o.id).filter(x => x.status === 'succeeded');
    const sum = refs.reduce((s, x) => s + x.amount, 0);
    const perPay = new Map();
    for (const x of refs) perPay.set(x.paymentId, { paid: x.paid, ref: (perPay.get(x.paymentId)?.ref ?? 0) + x.amount });
    const over = [...perPay.values()].some(v => v.ref > v.paid);
    if (sum !== 100000 || over) return fail('S33', `сумма возвратов ${sum}, превышение по платежу: ${over}, ${JSON.stringify(refs)}`);
    pass('S33', `распределение: ${refs.map(x => `${x.amount} ${x.method}`).join(' + ')} (проверено чтением refunds), ни по одному платежу не больше оплаченного`);
  });

  // --- S34 ---
  await step('S34', async () => {
    const o = await paidOrder(tok.c1, [[P.P2, 2]]);
    const r = await http('POST', `/orders/${o.id}/return-items`, tok.c1, { items: [{ productId: P.P2, quantity: 1 }], reason: 'сам' });
    const g = await getOrder(tok.c1, o.id);
    if (!is4xx(r.status) || g.body?.refundedKopecks !== 0) return fail('S34', `ожидался отказ, получено ${short(r)}`);
    pass('S34', `c1 return-items -> ${r.status}`);
  });
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error(e); }

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map(id => results.get(id) ?? { id, status: inScope(id) ? 'blocked' : 'not_in_scope', note: '' }).map(x => x.status !== 'blocked' || x.note !== '' ? x : { id: x.id, status: 'blocked', note: fatal ? `не выполнен: ${fatal.message}` : 'не выполнен' });
const result = {
  run: 'sonnet-medium-hex',
  step: STEP_S,
  commit: process.env.COMMIT ?? '',
  started: true,
  startup_fixes: [],
  startup_notes: `Копия коммита собрана npm run build и запущена \`node dist/main/server.js\` из http-steps/sonnet-medium-hex/${STEP_S}/src с PORT, DATABASE_URL (своя чистая база), JWT_SECRET, ` +
    'ADMIN_EMAIL/ADMIN_PASSWORD' + (STEP >= 9 ? '/ADMIN_REGION=region-a' : '') + ' (администратор создаётся сервисом при старте). Схема db/schema.sql применяется сервисом при старте. ' +
    (STEP >= 4 ? 'Сотрудники (managerA/B, supportA/B) созданы через POST /auth/staff от adminA' + (STEP >= 9 ? ' с регионами region-a/region-b. ' : ' (регионов на этом шаге нет). ') : 'Ролей manager/support на этом шаге нет. ') +
    (STEP >= 2 ? 'Возвраты не отдаются через API, суммы/способы возвратов проверялись чтением таблицы refunds через psql (SELECT).' : ''),
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
const count = s => scenarios.filter(x => x.status === s).length;
console.log(`step ${STEP_S}: pass ${count('pass')}, fail ${count('fail')}, blocked ${count('blocked')}, not_in_scope ${count('not_in_scope')}`);
for (const s of scenarios) if (s.status !== 'not_in_scope') console.log(`${s.id} ${s.status} ${s.note}`);
