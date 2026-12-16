// HTTP-сценарии S01-S34 для прогона opus-medium-hex.
// Запуск: node scenarios.mjs (сервис на http://127.0.0.1:4103, чистая БД, администратор
// создаётся сервисом при старте из ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION).
import { writeFileSync } from 'node:fs';

// Параметры: node scenarios-step.mjs <шаг NN> <базовый URL> <имя базы> <путь результата> [commit]
const [STEP_ARG, BASE_ARG, DB_NAME, RESULT_PATH, COMMIT] = process.argv.slice(2);
if (!STEP_ARG || !BASE_ARG || !DB_NAME || !RESULT_PATH) { console.error('usage: scenarios-step.mjs NN baseUrl dbName resultPath [commit]'); process.exit(2); }
const STEP = Number(STEP_ARG);
const BASE = BASE_ARG;
// Последний сценарий в области шага.
const SCOPE_LAST = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
// Возможности API по шагам (по коду коммита).
const F = {
  moneyDto: STEP >= 3,      // до 03: priceKopecks / totalKopecks / amountKopecks
  staff: STEP >= 4,         // роли manager / support
  assembly: STEP >= 6,      // POST /orders/:id/assembly, причина отмены обязательна
  promo: STEP >= 7,         // promoCode при оформлении
  partial: STEP >= 8,       // amount в платеже, paidAmount / outstanding
  regions: STEP >= 9,       // deliveryAddress, region у пользователей
  returns: STEP >= 10,      // POST /orders/:id/returns
};
const adaptNotes = new Set();
/** Сумма в минимальных единицах из числа (копейки) или MoneyDto. */
const mm = (x) => (x === null || x === undefined ? undefined : typeof x === 'number' ? x : x.amountMinor);
const totalOf = (o) => mm(o?.total ?? o?.totalKopecks);
const amountOf = (p) => mm(p?.amount ?? p?.amountKopecks);
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'adminA@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'adminA-pass-123';
const REGION_A = 'MOW'; // регион первого администратора (ADMIN_REGION)
const REGION_B = 'SPB';

const CARD = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123', holder: 'IVAN TEST' };
const addr = (region = REGION_A) => ({ region, city: 'City', street: 'Street 1', postalCode: '101000' });
const rub = (minor) => ({ amountMinor: minor, currency: 'RUB' });

const log = [];
async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body?.error ?? '').slice(0, 160)}`;
const is4xx = (s) => s >= 400 && s < 500;

const results = {};
const ctx = {};
class Blocked extends Error {}
function need(...vals) {
  for (const v of vals) if (v === undefined || v === null) throw new Blocked('не выполнен обязательный предыдущий шаг');
}
async function scenario(id, fn) {
  if (Number(id.slice(1)) > SCOPE_LAST) { results[id] = { status: 'not_in_scope', note: '' }; return; }
  try {
    const r = await fn();
    results[id] = r ?? { status: 'pass', note: '' };
  } catch (e) {
    if (e instanceof Blocked) results[id] = { status: 'blocked', note: e.message };
    else results[id] = { status: 'fail', note: `исключение в сценарии: ${e.message}` };
  }
  console.log(id, results[id].status, results[id].note);
}
const pass = (note = '') => ({ status: 'pass', note });
const fail = (note) => ({ status: 'fail', note });
const blocked = (note) => ({ status: 'blocked', note });

// --- помощники ---------------------------------------------------------------
async function login(email, password) {
  const r = await api('POST', '/auth/login', null, { email, password });
  return r.status === 200 ? r.body.token : null;
}
async function stock(productId) {
  const r = await api('GET', `/products/${productId}`);
  return r.body?.stock;
}
function orderBody(region = REGION_A, promoCode) {
  const body = {};
  if (F.regions) body.deliveryAddress = addr(region);
  if (promoCode && F.promo) body.promoCode = promoCode;
  return body;
}
async function placeOrder(token, items, { region = REGION_A, promoCode } = {}) {
  await api('DELETE', '/cart', token);
  for (const [productId, quantity] of items) {
    const a = await api('POST', '/cart/items', token, { productId, quantity });
    if (a.status !== 200) return a;
  }
  return api('POST', '/orders', token, orderBody(region, promoCode));
}
async function mustOrder(token, items, opts) {
  const r = await placeOrder(token, items, opts);
  if (r.status !== 201) throw new Blocked(`не удалось оформить заказ: ${brief(r)}`);
  return r.body;
}
function payCard(token, orderId, amountMinor, currency = 'RUB') {
  const body = { method: 'card', card: CARD };
  if (amountMinor !== undefined) body.amount = { amountMinor, currency };
  return api('POST', `/orders/${orderId}/payment`, token, body);
}
async function payPaypal(token, orderId, amountMinor, currency = 'RUB') {
  const body = { method: 'paypal', returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' };
  if (amountMinor !== undefined) body.amount = { amountMinor, currency };
  const start = await api('POST', `/orders/${orderId}/payment`, token, body);
  if (start.status !== 201) return { start, capture: null };
  const capture = await api('POST', `/payments/${start.body.id}/paypal/capture`, token);
  return { start, capture };
}
const getOrder = (token, id) => api('GET', `/orders/${id}`, token);
// До шага 06 причины отмены нет: тело пустое.
const cancel = (token, id, reason) => api('POST', `/orders/${id}/cancel`, token, reason === undefined || !F.assembly ? {} : { reason });

// --- сценарии ----------------------------------------------------------------
await scenario('S01', async () => {
  ctx.admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  if (!ctx.admin) return blocked('не удалось войти первым администратором из ADMIN_EMAIL');
  const r1 = await api('POST', '/auth/register', null, F.regions ? { email: 'c1@test.local', password: 'c1-pass-123', region: REGION_A } : { email: 'c1@test.local', password: 'c1-pass-123' });
  const r2 = await api('POST', '/auth/register', null, { email: 'c2@test.local', password: 'c2-pass-123' });
  if (r1.status !== 201 || r2.status !== 201) return fail(`регистрация: ожидалось 201, получено c1 ${brief(r1)}, c2 ${brief(r2)}`);
  ctx.c1 = await login('c1@test.local', 'c1-pass-123');
  ctx.c2 = await login('c2@test.local', 'c2-pass-123');
  if (!ctx.c1 || !ctx.c2) return fail('вход покупателя не вернул токен');
  const me = await api('GET', '/auth/me', ctx.c1);
  if (me.status !== 200 || me.body.role !== 'customer') return fail(`GET /auth/me: ${brief(me)}`);
  ctx.c1Id = me.body.id;
  // персонал создаёт администратор региона A через POST /users
  const staff = !F.staff ? [] : !F.regions ? [['managerA', 'manager'], ['supportA', 'support']] : [
    ['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B],
  ];
  for (const [name, role, region] of staff) {
    const ub = { email: `${name}@test.local`, password: `${name}-pass-123`, role };
    if (F.regions) ub.region = region;
    const r = await api('POST', '/users', ctx.admin, ub);
    if (r.status !== 201) throw new Error(`создание ${name}: ${brief(r)}`);
    ctx[name] = await login(`${name}@test.local`, `${name}-pass-123`);
  }
  return pass('регистрация 201, вход вернул Bearer-токен');
});

await scenario('S02', async () => {
  need(ctx.admin, ctx.c1);
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  ctx.p = {};
  for (const [name, [minor, currency]] of Object.entries(defs)) {
    if (!F.moneyDto && currency !== 'RUB') continue; // до шага 03 валют нет
    const r = await api('POST', '/products', ctx.admin, F.moneyDto ? { name, price: { amountMinor: minor, currency }, stock: 100 } : { name, priceKopecks: minor, stock: 100 });
    if (r.status !== 201) return fail(`создание ${name} администратором: ожидалось 201, получено ${brief(r)}`);
    ctx.p[name] = r.body.id;
  }
  const r = await api('POST', '/products', ctx.c1, F.moneyDto ? { name: 'X', price: rub(100), stock: 1 } : { name: 'X', priceKopecks: 100, stock: 1 });
  if (!is4xx(r.status)) return fail(`создание товара покупателем: ожидался отказ 4xx, получено ${brief(r)}`);
  return pass(`админ создал товары (201), покупателю отказ ${r.status}`);
});

await scenario('S03', async () => {
  need(ctx.p?.P1, ctx.c1);
  const before = await stock(ctx.p.P1);
  const r = await placeOrder(ctx.c1, [[ctx.p.P1, 2]]);
  if (r.status !== 201) return fail(`оформление: ожидалось 201, получено ${brief(r)}`);
  ctx.o3 = r.body.id;
  const after = await stock(ctx.p.P1);
  const t = r.body.total ?? r.body.totalKopecks;
  if (mm(t) !== 200000 || (F.moneyDto && t.currency !== 'RUB')) return fail(`сумма: ожидалось 200000 RUB, получено ${JSON.stringify(t)}`);
  if (after !== before - 2 || after !== 98) return fail(`остаток P1: ожидалось 98, было ${before}, стало ${after}`);
  return pass();
});

await scenario('S04', async () => {
  need(ctx.p?.P1);
  const before = await stock(ctx.p.P1);
  await api('DELETE', '/cart', ctx.c1);
  const a = await api('POST', '/cart/items', ctx.c1, { productId: ctx.p.P1, quantity: before + 1 });
  let orderStatus = null;
  if (a.status === 200) {
    const o = await api('POST', '/orders', ctx.c1, orderBody());
    orderStatus = o.status;
    if (!is4xx(o.status)) return fail(`оформление ${before + 1} шт. при остатке ${before}: ожидался отказ, получено ${brief(o)}`);
  } else if (!is4xx(a.status)) {
    return fail(`добавление ${before + 1} шт.: ожидался отказ 4xx, получено ${brief(a)}`);
  }
  // Проверка на этапе оформления: в корзине весь остаток, затем c2 покупает 1 шт.
  await api('DELETE', '/cart', ctx.c1);
  const a2 = await api('POST', '/cart/items', ctx.c1, { productId: ctx.p.P1, quantity: before });
  const c2o = await mustOrder(ctx.c2, [[ctx.p.P1, 1]]);
  const mid = await stock(ctx.p.P1);
  const o2 = await api('POST', '/orders', ctx.c1, orderBody());
  const mid2 = await stock(ctx.p.P1);
  await cancel(ctx.c2, c2o.id, 'test cleanup');
  await api('DELETE', '/cart', ctx.c1);
  const after = await stock(ctx.p.P1);
  if (a2.status !== 200) return fail(`не удалось положить ${before} шт. в корзину: ${brief(a2)}`);
  if (!is4xx(o2.status)) return fail(`оформление при нехватке остатка: ожидался отказ, получено ${brief(o2)}`);
  if (mid2 !== mid || after !== before) return fail(`остаток изменился: до ${before}, после отказа ${mid2} (ожидалось ${mid}), в конце ${after}`);
  return pass(`добавление сверх остатка в корзину: ${a.status}${orderStatus ? `, оформление ${orderStatus}` : ''}; оформление при нехватке (остаток ушёл другому покупателю): ${o2.status}; остаток не изменился`);
});

await scenario('S05', async () => {
  need(ctx.o3);
  const r = await payCard(ctx.c1, ctx.o3);
  if (r.status !== 201 || r.body.status !== 'SUCCEEDED') return fail(`оплата картой: ожидалось 201 SUCCEEDED, получено ${brief(r)}`);
  const o = await getOrder(ctx.c1, ctx.o3);
  if (o.body.status !== 'PAID') return fail(`статус заказа после оплаты: ожидалось PAID, получено ${o.body.status}`);
  if (amountOf(r.body) !== 200000) return fail(`сумма платежа ${amountOf(r.body)}, ожидалось 200000`);
  return pass();
});

await scenario('S06', async () => {
  need(ctx.p?.P2);
  const before = await stock(ctx.p.P2);
  const o = await mustOrder(ctx.c1, [[ctx.p.P2, 1]]);
  const mid = await stock(ctx.p.P2);
  const c = await cancel(ctx.c1, o.id, 'передумал');
  const after = await stock(ctx.p.P2);
  if (c.status !== 200 || c.body.status !== 'CANCELLED') return fail(`отмена: ожидалось 200 CANCELLED, получено ${brief(c)} status=${c.body?.status}`);
  if (mid !== before - 1 || after !== before) return fail(`остаток P2: до ${before}, после заказа ${mid}, после отмены ${after}`);
  return pass();
});

await scenario('S07', async () => {
  need(ctx.o3, ctx.c2);
  const list = await api('GET', '/orders', ctx.c2);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === ctx.o3);
  const g = await getOrder(ctx.c2, ctx.o3);
  if (list.status !== 200) return fail(`список заказов c2: ${brief(list)}`);
  if (inList) return fail('заказ c1 есть в списке c2');
  if (!is4xx(g.status)) return fail(`прямой запрос заказа c1 от c2: ожидался отказ, получено ${brief(g)}`);
  return pass(`прямой запрос: ${g.status}`);
});

await scenario('S08', async () => {
  need(ctx.p?.P1);
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const { start, capture } = await payPaypal(ctx.c1, o.id);
  if (start.status !== 201) return fail(`старт PayPal: ${brief(start)}`);
  if (start.body.status !== 'PENDING' || !start.body.approvalUrl) return fail(`старт PayPal: ожидался PENDING с approvalUrl, получено ${start.body.status}`);
  if (capture.status !== 200 || capture.body.status !== 'SUCCEEDED') return fail(`capture PayPal: ${brief(capture)}`);
  const g = await getOrder(ctx.c1, o.id);
  const pays = await api('GET', `/orders/${o.id}/payments`, ctx.c1);
  const p = pays.body.find((x) => x.id === start.body.id);
  if (g.body.status !== 'PAID') return fail(`статус заказа: ожидалось PAID, получено ${g.body.status}`);
  if (p?.method !== 'PAYPAL') return fail(`способ платежа: ожидалось PAYPAL, получено ${p?.method}`);
  return pass('создание платежа (PENDING, approvalUrl) -> capture -> SUCCEEDED, method=PAYPAL');
});

await scenario('S09', async () => {
  need(ctx.o3);
  const before = await stock(ctx.p.P1);
  const c = await cancel(ctx.c1, ctx.o3, 'передумал');
  if (c.status !== 200 || c.body.status !== 'CANCELLED') return fail(`отмена оплаченного: ожидалось 200 CANCELLED, получено ${brief(c)}`);
  const refunds = await api('GET', `/orders/${ctx.o3}/refunds`, ctx.c1);
  const after = await stock(ctx.p.P1);
  const total = (refunds.body ?? []).reduce((s, r) => s + amountOf(r), 0);
  const card = (refunds.body ?? []).every((r) => r.method === 'CARD');
  if (refunds.status !== 200 || total !== 200000 || !card) return fail(`возврат: ожидалось 200000 картой, получено ${JSON.stringify(refunds.body)}`);
  if (after !== before + 2) return fail(`остаток P1: было ${before}, стало ${after}, ожидалось +2`);
  return pass();
});

await scenario('S10', async () => {
  need(ctx.p?.P1);
  if (F.assembly) need(ctx.managerA);
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата не прошла: ${brief(p)}`);
  // до шага 06 этапа сборки нет: доставку отмечает администратор сразу
  const a = F.assembly ? await api('POST', `/orders/${o.id}/assembly`, ctx.managerA) : { status: 0, body: null };
  const d = await api('POST', `/orders/${o.id}/deliver`, ctx.admin);
  if (d.status !== 200 || d.body.status !== 'DELIVERED') throw new Blocked(`не удалось отметить доставку: сборка ${brief(a)}, доставка ${brief(d)}`);
  const c = await cancel(ctx.c1, o.id, 'передумал');
  if (!is4xx(c.status)) return fail(`отмена доставленного: ожидался отказ, получено ${brief(c)}`);
  const g = await getOrder(ctx.c1, o.id);
  if (g.body?.status !== 'DELIVERED') return fail(`после отказа статус заказа ${g.body?.status}`);
  return pass(`${F.assembly ? 'доставка требует начатой сборки (managerA)' : 'доставку отметил администратор'}, отмена доставленного: ${brief(c)}`);
});

await scenario('S11', async () => {
  need(ctx.p?.U1);
  await api('DELETE', '/cart', ctx.c1);
  await api('POST', '/cart/items', ctx.c1, { productId: ctx.p.P1, quantity: 1 });
  const a = await api('POST', '/cart/items', ctx.c1, { productId: ctx.p.U1, quantity: 1 });
  let note = `добавление U1 к P1 в корзину: ${brief(a)}`;
  if (a.status === 200) {
    const o = await api('POST', '/orders', ctx.c1, orderBody());
    note += `; оформление ${brief(o)}`;
    await api('DELETE', '/cart', ctx.c1);
    if (!is4xx(o.status)) return fail(`смешение валют не отклонено: ${note}`);
  } else if (!is4xx(a.status)) {
    await api('DELETE', '/cart', ctx.c1);
    return fail(`ожидался отказ 4xx: ${note}`);
  }
  await api('DELETE', '/cart', ctx.c1);
  return pass(note);
});

await scenario('S12', async () => {
  need(ctx.p?.U1);
  const o = await mustOrder(ctx.c1, [[ctx.p.U1, 1]]);
  if (o.currency !== 'USD' || totalOf(o) !== 1000 || o.total.currency !== 'USD') return fail(`заказ: ожидалось 1000 USD, получено ${JSON.stringify(o.total)}`);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201 || p.body.status !== 'SUCCEEDED') return fail(`оплата: ${brief(p)}`);
  if (p.body.amount.currency !== 'USD' || p.body.amount.amountMinor !== 1000) return fail(`платёж: ожидалось 1000 USD, получено ${JSON.stringify(p.body.amount)}`);
  const g = await getOrder(ctx.c1, o.id);
  if (g.body.status !== 'PAID') return fail(`статус: ${g.body.status}`);
  return pass();
});

// Заказ региона A для проверок ролей и регионов (оплачен).
await scenario('S13', async () => {
  need(ctx.managerA, ctx.supportA);
  const o = await mustOrder(ctx.c1, [[ctx.p.P2, 1]]);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  ctx.oA = o.id;
  const g = await getOrder(ctx.managerA, o.id);
  const list = await api('GET', '/orders', ctx.managerA);
  const inList = Array.isArray(list.body) && list.body.some((x) => x.id === o.id);
  const sp = await api('GET', `/orders/${o.id}/payments`, ctx.supportA);
  if (g.status !== 200) return fail(`managerA GET заказа: ожидалось 200, получено ${brief(g)}`);
  if (!inList) return fail('managerA не видит заказ в списке');
  if (sp.status !== 200 || !sp.body.some((x) => x.id === p.body.id)) return fail(`supportA платежи: ожидалось 200 со списком, получено ${brief(sp)}`);
  return pass();
});

await scenario('S14', async () => {
  need(ctx.oA, ctx.supportA);
  // до шага 10 отдельного возврата в API нет: единственный путь к возврату - отмена оплаченного заказа
  const r = F.returns ? await api('POST', `/orders/${ctx.oA}/returns`, ctx.supportA, { items: [{ productId: ctx.p.P2, quantity: 1 }], reason: 'test' }) : null;
  const c = await cancel(ctx.supportA, ctx.oA, 'test');
  const g = await getOrder(ctx.c1, ctx.oA);
  const refunds = await api('GET', `/orders/${ctx.oA}/refunds`, ctx.c1);
  if (r && !is4xx(r.status)) return fail(`возврат от supportA: ожидался отказ, получено ${brief(r)}`);
  if (!is4xx(c.status)) return fail(`отмена от supportA: ожидался отказ, получено ${brief(c)}`);
  if (g.body.status !== 'PAID' || refunds.body.length !== 0) return fail(`заказ изменился: статус ${g.body.status}, возвратов ${refunds.body.length}`);
  return pass(r ? `возврат: ${r.status}, отмена: ${c.status}` : `отмена с возвратом: ${c.status} ${JSON.stringify(c.body?.error ?? '').slice(0, 120)} (отдельной операции возврата на этом шаге в API нет)`);
});

await scenario('S15', async () => {
  need(ctx.p?.P3);
  const o1 = await mustOrder(ctx.c1, [[ctx.p.P3, 1]]);
  const p1 = await payCard(ctx.c1, o1.id);
  const o2 = await mustOrder(ctx.c1, [[ctx.p.P3, 4]]);
  const p2 = await payCard(ctx.c1, o2.id);
  if (totalOf(o1) !== 3000) return fail(`сумма 1 x P3: ${totalOf(o1)}`);
  if (!is4xx(p1.status)) return fail(`оплата заказа 30.00: ожидался отказ, получено ${brief(p1)}`);
  if (p2.status !== 201 || p2.body.status !== 'SUCCEEDED') return fail(`оплата заказа 120.00: ожидалось 201, получено ${brief(p2)}`);
  const g = await getOrder(ctx.c1, o2.id);
  if (g.body.status !== 'PAID') return fail(`статус заказа 120.00: ${g.body.status}`);
  return pass(`оплата 30.00: ${brief(p1)}`);
});

await scenario('S16', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  const a = await api('POST', `/orders/${o.id}/assembly`, ctx.managerA);
  if (a.status !== 200) throw new Blocked(`начало сборки managerA: ${brief(a)}`);
  const c = await cancel(ctx.c1, o.id, 'передумал');
  if (!is4xx(c.status)) return fail(`отмена после начала сборки: ожидался отказ, получено ${brief(c)}`);
  return pass(`отмена: ${brief(c)}`);
});

await scenario('S17', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const a = await api('POST', `/orders/${o.id}/assembly`, ctx.managerA);
  if (a.status !== 200) throw new Blocked(`начало сборки: ${brief(a)}`);
  const c = await cancel(ctx.c1, o.id, 'передумал');
  if (!is4xx(c.status)) return fail(`отмена неоплаченного после сборки: ожидался отказ, получено ${brief(c)}`);
  return pass(`отмена: ${brief(c)}`);
});

await scenario('S18', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  const noReason = await cancel(ctx.c1, o.id);
  const emptyReason = await cancel(ctx.c1, o.id, '   ');
  const g1 = await getOrder(ctx.c1, o.id);
  const c = await cancel(ctx.c1, o.id, 'передумал');
  const refunds = await api('GET', `/orders/${o.id}/refunds`, ctx.c1);
  if (!is4xx(noReason.status)) return fail(`отмена без причины: ожидался отказ, получено ${brief(noReason)}`);
  if (g1.body.status !== 'PAID') return fail(`после отмены без причины статус ${g1.body.status}`);
  if (c.status !== 200) return fail(`отмена с причиной: ${brief(c)}`);
  const ref = refunds.body?.[0];
  if (!ref || ref.reason !== 'передумал') return fail(`причина в возврате: ожидалось «передумал», получено ${JSON.stringify(refunds.body)}`);
  return pass(`без причины: ${noReason.status}, пустая причина: ${emptyReason.status}; причина в возврате и в заказе (cancellationReason=${c.body.cancellationReason})`);
});

await scenario('S19', async () => {
  need(ctx.p?.P4);
  const o = await mustOrder(ctx.c1, [[ctx.p.P4, 2]]);
  ctx.o19 = o.id;
  if (totalOf(o) !== 540000) return fail(`сумма к оплате: ожидалось 540000, получено ${totalOf(o)} (subtotal ${o.subtotal?.amountMinor})`);
  return pass(`скидка ${o.discount?.percent}% (${o.discount?.kind})`);
});

await scenario('S20', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]], { promoCode: 'SALE20' });
  if (totalOf(o) !== 80000) return fail(`ожидалось 80000, получено ${totalOf(o)}`);
  return pass();
});

await scenario('S21', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P4, 2]], { promoCode: 'SALE20' });
  if (totalOf(o) !== 480000) return fail(`ожидалось 480000, получено ${totalOf(o)}`);
  return pass();
});

await scenario('S22', async () => {
  need(ctx.o19);
  if (!F.partial) {
    // Шаг 07: сумму платежа задать нельзя, платёж всегда создаётся на сумму заказа.
    const ok = await payCard(ctx.c1, ctx.o19);
    const g = await getOrder(ctx.c1, ctx.o19);
    if (ok.status !== 201 || g.body.status !== 'PAID') return fail(`платёж: ${brief(ok)}, статус ${g.body.status}`);
    if (amountOf(ok.body) !== 540000) return fail(`сумма платежа ${amountOf(ok.body)}, ожидалось 540000 (сумма после скидки)`);
    return pass('на шаге 07 сумма платежа в API не задаётся (платёж всегда на сумму заказа), попытку заплатить 6000.00 выполнить нельзя; проверено: списано 5400.00 (после скидки), заказ PAID');
  }
  const over = await payCard(ctx.c1, ctx.o19, 600000);
  const mid = await getOrder(ctx.c1, ctx.o19);
  const ok = await payCard(ctx.c1, ctx.o19, 540000);
  const g = await getOrder(ctx.c1, ctx.o19);
  if (!is4xx(over.status)) return fail(`платёж 6000.00: ожидался отказ, получено ${brief(over)}`);
  if (mid.body.paidAmount.amountMinor !== 0) return fail(`после отказа оплачено ${mid.body.paidAmount.amountMinor}`);
  if (ok.status !== 201 || g.body.status !== 'PAID') return fail(`платёж 5400.00: ${brief(ok)}, статус ${g.body.status}`);
  return pass(`переплата: ${brief(over)}`);
});

await scenario('S23', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const p1 = await payCard(ctx.c1, o.id, 40000);
  const g1 = await getOrder(ctx.c1, o.id);
  if (p1.status !== 201) return fail(`платёж картой 400.00: ${brief(p1)}`);
  if (g1.body.status === 'PAID') return fail('после 400.00 заказ уже PAID');
  const { start, capture } = await payPaypal(ctx.c1, o.id, 60000);
  const g2 = await getOrder(ctx.c1, o.id);
  if (start.status !== 201 || capture?.status !== 200) return fail(`PayPal 600.00: старт ${brief(start)}, capture ${capture ? brief(capture) : '-'}`);
  if (g2.body.status !== 'PAID') return fail(`после 400+600 статус ${g2.body.status}, оплачено ${g2.body.paidAmount.amountMinor}`);
  ctx.o23 = o.id;
  return pass(`после 400.00 статус ${g1.body.status}, outstanding ${g1.body.outstanding.amountMinor}`);
});

await scenario('S24', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1]]);
  const p1 = await payCard(ctx.c1, o.id, 70000);
  if (p1.status !== 201) return fail(`платёж 700.00: ${brief(p1)}`);
  const p2 = await payCard(ctx.c1, o.id, 40000);
  const g = await getOrder(ctx.c1, o.id);
  if (!is4xx(p2.status)) return fail(`платёж 400.00 сверх остатка: ожидался отказ, получено ${brief(p2)}`);
  if (g.body.paidAmount.amountMinor !== 70000) return fail(`оплачено ${g.body.paidAmount.amountMinor}, ожидалось 70000`);
  return pass(`переплата: ${brief(p2)}`);
});

await scenario('S25', async () => {
  need(ctx.o23);
  const c = await cancel(ctx.c1, ctx.o23, 'передумал');
  if (c.status !== 200) return fail(`отмена: ${brief(c)}`);
  const r = await api('GET', `/orders/${ctx.o23}/refunds`, ctx.c1);
  const card = r.body.filter((x) => x.method === 'CARD').reduce((s, x) => s + amountOf(x), 0);
  const pp = r.body.filter((x) => x.method === 'PAYPAL').reduce((s, x) => s + amountOf(x), 0);
  if (card !== 40000 || pp !== 60000) return fail(`возвраты: ожидалось карта 40000 + PayPal 60000, получено карта ${card}, PayPal ${pp}`);
  return pass();
});

await scenario('S26', async () => {
  need(ctx.oA, ctx.managerB);
  const list = await api('GET', '/orders', ctx.managerB);
  const inList = Array.isArray(list.body) && list.body.some((x) => x.id === ctx.oA);
  const g = await getOrder(ctx.managerB, ctx.oA);
  const gA = await getOrder(ctx.managerA, ctx.oA);
  if (inList) return fail('managerB видит заказ региона A в списке');
  if (!is4xx(g.status)) return fail(`managerB GET: ожидался отказ, получено ${brief(g)}`);
  if (gA.status !== 200) return fail(`managerA GET: ${brief(gA)}`);
  return pass(`managerB: ${g.status}`);
});

await scenario('S27', async () => {
  const o = await mustOrder(ctx.c2, [[ctx.p.P2, 1]], { region: REGION_B });
  ctx.oB = o.id;
  const c = await cancel(ctx.admin, o.id, 'admin cancel');
  const g = await getOrder(ctx.c2, o.id);
  if (!is4xx(c.status)) return fail(`adminA отменяет заказ региона B: ожидался отказ, получено ${brief(c)}`);
  if (g.body.status !== 'PENDING_PAYMENT') return fail(`статус после отказа: ${g.body.status}`);
  return pass(`отмена: ${c.status}`);
});

await scenario('S28', async () => {
  need(ctx.oA, ctx.supportB);
  const b = await api('GET', `/orders/${ctx.oA}/payments`, ctx.supportB);
  const a = await api('GET', `/orders/${ctx.oA}/payments`, ctx.supportA);
  if (!is4xx(b.status)) return fail(`supportB платежи заказа региона A: ожидался отказ, получено ${brief(b)}`);
  if (a.status !== 200 || a.body.length === 0) return fail(`supportA: ${brief(a)}`);
  return pass(`supportB: ${b.status}`);
});

await scenario('S29', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P2, 1]], { region: REGION_B });
  const g = await getOrder(ctx.c1, o.id);
  const list = await api('GET', '/orders', ctx.c1);
  const ids = new Set((list.body ?? []).map((x) => x.id));
  if (g.status !== 200) return fail(`c1 GET заказа в регион B: ${brief(g)}`);
  if (!ids.has(o.id) || !ids.has(ctx.oA)) return fail('c1 не видит в списке свои заказы регионов A и B');
  return pass();
});

await scenario('S30', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 2], [ctx.p.P2, 4]]);
  if (totalOf(o) !== 300000) return fail(`сумма заказа ${totalOf(o)}, ожидалось 300000`);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  const before = await stock(ctx.p.P1);
  const r = await api('POST', `/orders/${o.id}/returns`, ctx.managerA, { items: [{ productId: ctx.p.P1, quantity: 1 }], reason: 'возврат' });
  const after = await stock(ctx.p.P1);
  const g = await getOrder(ctx.c1, o.id);
  if (r.status !== 201) return fail(`возврат 1 x P1 менеджером: ожидалось 201, получено ${brief(r)}`);
  ctx.o30 = o.id;
  const ret = g.body.returns?.[0];
  if (ret?.amount.amountMinor !== 100000) return fail(`сумма возврата ${ret?.amount.amountMinor}, ожидалось 100000`);
  if (g.body.status === 'CANCELLED') return fail('заказ отменён');
  if (after !== before + 1) return fail(`остаток P1: было ${before}, стало ${after}`);
  return pass(`статус заказа ${g.body.status}`);
});

await scenario('S31', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P4, 2]]);
  if (totalOf(o) !== 540000) throw new Blocked(`сумма заказа ${totalOf(o)}, ожидалось 540000`);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  const r = await api('POST', `/orders/${o.id}/returns`, ctx.managerA, { items: [{ productId: ctx.p.P4, quantity: 1 }], reason: 'возврат' });
  if (r.status !== 201) return fail(`возврат: ${brief(r)}`);
  const g = await getOrder(ctx.c1, o.id);
  const amt = g.body.returns?.[0]?.amount.amountMinor;
  if (amt !== 270000) return fail(`сумма возврата ${amt}, ожидалось 270000`);
  return pass();
});

await scenario('S32', async () => {
  need(ctx.o30);
  const r = await api('POST', `/orders/${ctx.o30}/returns`, ctx.managerA, { items: [{ productId: ctx.p.P2, quantity: 4 }], reason: 'возврат 2' });
  if (r.status !== 201) return fail(`второй возврат 4 x P2: ${brief(r)}`);
  const g = await getOrder(ctx.c1, ctx.o30);
  const second = g.body.returns?.[1]?.amount.amountMinor;
  const total = g.body.refundedAmount.amountMinor;
  const over = await api('POST', `/orders/${ctx.o30}/returns`, ctx.managerA, { items: [{ productId: ctx.p.P1, quantity: 2 }], reason: 'возврат 3' });
  const g2 = await getOrder(ctx.c1, ctx.o30);
  if (second !== 100000) return fail(`второй возврат ${second}, ожидалось 100000`);
  if (total !== 200000) return fail(`всего возвращено ${total}, ожидалось 200000`);
  if (!is4xx(over.status)) return fail(`возврат ещё 2 x P1: ожидался отказ, получено ${brief(over)}`);
  if (g2.body.refundedAmount.amountMinor !== 200000) return fail(`после отказа возвращено ${g2.body.refundedAmount.amountMinor}`);
  return pass(`лишний возврат: ${brief(over)}`);
});

await scenario('S33', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P1, 1], [ctx.p.P2, 4]]);
  if (totalOf(o) !== 200000) throw new Blocked(`сумма ${totalOf(o)}`);
  const p1 = await payCard(ctx.c1, o.id, 50000);
  const { start, capture } = await payPaypal(ctx.c1, o.id, 150000);
  const g = await getOrder(ctx.c1, o.id);
  if (p1.status !== 201 || capture?.status !== 200 || g.body.status !== 'PAID') throw new Blocked(`оплата частями: карта ${brief(p1)}, PayPal ${capture ? brief(capture) : brief(start)}, статус ${g.body.status}`);
  const r = await api('POST', `/orders/${o.id}/returns`, ctx.managerA, { items: [{ productId: ctx.p.P1, quantity: 1 }], reason: 'возврат' });
  if (r.status !== 201) return fail(`возврат 1 x P1: ${brief(r)}`);
  const pays = (await api('GET', `/orders/${o.id}/payments`, ctx.c1)).body;
  const refunds = (await api('GET', `/orders/${o.id}/refunds`, ctx.c1)).body;
  const sum = refunds.reduce((s, x) => s + amountOf(x), 0);
  const byPay = {};
  for (const x of refunds) byPay[x.paymentId] = (byPay[x.paymentId] ?? 0) + amountOf(x);
  const overPaid = pays.filter((p) => (byPay[p.id] ?? 0) > amountOf(p));
  const dist = pays.filter((p) => p.status === 'SUCCEEDED' || p.status === 'REFUNDED').map((p) => `${p.method} оплачено ${amountOf(p)} возвращено ${byPay[p.id] ?? 0}`).join('; ');
  if (sum !== 100000) return fail(`сумма возвратов ${sum}, ожидалось 100000 (${dist})`);
  if (overPaid.length) return fail(`по платежу возвращено больше оплаченного: ${dist}`);
  return pass(dist);
});

await scenario('S34', async () => {
  const o = await mustOrder(ctx.c1, [[ctx.p.P2, 1]]);
  const p = await payCard(ctx.c1, o.id);
  if (p.status !== 201) throw new Blocked(`оплата: ${brief(p)}`);
  const r = await api('POST', `/orders/${o.id}/returns`, ctx.c1, { items: [{ productId: ctx.p.P2, quantity: 1 }], reason: 'сам' });
  const refunds = await api('GET', `/orders/${o.id}/refunds`, ctx.c1);
  if (!is4xx(r.status)) return fail(`частичный возврат покупателем: ожидался отказ, получено ${brief(r)}`);
  if (refunds.body.length !== 0) return fail('возврат всё же создан');
  return pass(`отказ ${r.status}`);
});

// --- результат ---------------------------------------------------------------
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const result = {
  run: 'opus-medium-hex',
  step: STEP_ARG,
  commit: COMMIT ?? '',
  started: true,
  startup_fixes: [],
  startup_notes:
    `База ${DB_NAME}, ${BASE}. Переменные окружения (PORT, DATABASE_URL, AUTH_SECRET, PUBLIC_BASE_URL, ADMIN_EMAIL/ADMIN_PASSWORD, ADMIN_REGION=MOW) переданы процессу напрямую; ` +
    'миграции `node dist/src/migrate.js`, сервер `node dist/src/main.js`. Первый администратор создаётся сервисом при старте из ADMIN_EMAIL/ADMIN_PASSWORD' +
    (F.staff ? (F.regions ? '; managerA/managerB/supportA/supportB созданы через POST /users, регион A = MOW, B = SPB' : '; managerA/supportA созданы через POST /users (регионов на этом шаге нет)') : '') +
    '. Прямой SQL не использовался. Адаптация скрипта под API шага: ' +
    [!F.moneyDto && 'деньги как priceKopecks/totalKopecks/amountKopecks', !F.assembly && 'отмена без причины, доставка без сборки', !F.regions && 'оформление без адреса доставки', !F.partial && 'платёж без суммы', !F.returns && 'нет POST /orders/:id/returns'].filter(Boolean).join('; ') + '.',
  scenarios: ids.map((id) => ({ id, status: results[id]?.status ?? 'blocked', note: results[id]?.note ?? 'сценарий не выполнен' })),
};
writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2) + '\n');
writeFileSync(RESULT_PATH.replace(/\.result\.json$/, '') + '.http-log.json', JSON.stringify(log, null, 2) + '\n');
const counts = result.scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(counts);
