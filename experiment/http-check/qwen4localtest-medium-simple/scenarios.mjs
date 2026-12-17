// HTTP-сценарии S01-S34 для прогона qwen4localtest-medium-simple. Node 18+, без зависимостей.
// Запуск: node scenarios.mjs  (сервис на BASE_URL, по умолчанию http://127.0.0.1:4461, чистая база)
// Пишет http_log.json и result.json рядом со скриптом.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4461';
const DIR = dirname(fileURLToPath(import.meta.url));
const CARD = '4111111111111111';
const RA = 'MSK';
const RB = 'SPB';
const addr = (region) => ({ region, city: region === RA ? 'Moscow' : 'Saint Petersburg', street: 'Main st 1' });

const results = {};
const log = [];
let current = '';
function rec(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status} ${note}`);
}
const pass = (id, note = '') => rec(id, 'pass', note);
const fail = (id, note) => rec(id, 'fail', note);
const blocked = (id, note) => rec(id, 'blocked', note);

async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ scenario: current, method, path, request: body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is4xx = (s) => s >= 400 && s < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;

async function register(email, password, role, region) {
  const body = { email, password };
  if (role) body.role = role;
  if (region) body.region = region;
  return http('POST', '/api/auth/register', null, body);
}
async function login(email, password) {
  const r = await http('POST', '/api/auth/login', null, { email, password });
  return r.status === 200 ? r.body.token : null;
}
async function stock(pid) {
  const r = await http('GET', '/api/products');
  return Array.isArray(r.body) ? r.body.find((p) => p.id === pid)?.stock : undefined;
}
async function clearCart(token) {
  const c = await http('GET', '/api/cart', token);
  if (Array.isArray(c.body)) for (const it of c.body) await http('DELETE', `/api/cart/${it.product_id}`, token);
}
// корзина + оформление. items: [[productId, qty]]. Корзину перед началом чистим.
async function makeOrder(token, items, { region = RA, promo } = {}) {
  await clearCart(token);
  for (const [pid, q] of items) {
    const r = await http('POST', '/api/cart', token, { product_id: pid, quantity: q });
    if (r.status !== 200) return { status: r.status, body: r.body, stage: 'cart' };
  }
  const body = { address: addr(region) };
  if (promo) body.promo_code = promo;
  const r = await http('POST', '/api/orders', token, body);
  return { ...r, stage: 'order' };
}
const payCard = (token, id, amount) =>
  http('POST', `/api/orders/${id}/pay`, token, amount === undefined ? { card: CARD } : { card: CARD, amount_cents: amount });
const payPaypal = (token, id, amount) =>
  http('POST', `/api/orders/${id}/paypal`, token, amount === undefined ? { paypal_email: 'buyer@paypal.test' } : { paypal_email: 'buyer@paypal.test', amount_cents: amount });
const getOrder = (token, id) => http('GET', `/api/orders/${id}`, token);
const sum = (arr) => arr.reduce((s, x) => s + x, 0);

async function step(id, fn) {
  current = id;
  try { await fn(); } catch (e) { fail(id, `исключение в скрипте: ${e.message}`); }
  if (!results[id]) fail(id, 'нет вердикта');
}

const ctx = {};
const P = {};
const O = {};

await step('S01', async () => {
  const pw = 'secret123';
  const reg = {
    c1: await register('c1@test.local', pw),
    c2: await register('c2@test.local', pw),
    adminA: await register('admin-a@test.local', pw, 'admin', RA),
    managerA: await register('manager-a@test.local', pw, 'manager', RA),
    managerB: await register('manager-b@test.local', pw, 'manager', RB),
    supportA: await register('support-a@test.local', pw, 'support', RA),
    supportB: await register('support-b@test.local', pw, 'support', RB),
  };
  const emails = { c1: 'c1@test.local', c2: 'c2@test.local', adminA: 'admin-a@test.local', managerA: 'manager-a@test.local', managerB: 'manager-b@test.local', supportA: 'support-a@test.local', supportB: 'support-b@test.local' };
  for (const k of Object.keys(emails)) ctx[k] = await login(emails[k], pw);
  const badReg = Object.entries(reg).filter(([, r]) => r.status !== 201).map(([k, r]) => `${k}:${short(r)}`);
  const badTok = Object.keys(emails).filter((k) => !ctx[k]);
  if (!badReg.length && !badTok.length) {
    pass('S01', 'POST /api/auth/register -> 201, POST /api/auth/login -> bearer token. Роль и регион задаются при самостоятельной регистрации (любой может зарегистрироваться как admin) - для сценариев так и сделано');
  } else fail('S01', `регистрация: ${badReg.join('; ') || 'ok'}; нет токена: ${badTok.join(',') || 'нет'}`);
});

await step('S02', async () => {
  if (!ctx.adminA || !ctx.c1) return blocked('S02', 'нет токенов из S01');
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  let ok = true; const errs = [];
  for (const [name, [price, cur]] of Object.entries(defs)) {
    const r = await http('POST', '/api/products', ctx.adminA, { name, price_cents: price, stock: 100, currency: cur });
    if (r.status === 201) P[name] = r.body.id; else { ok = false; errs.push(`${name}: ${short(r)}`); }
  }
  const denied = await http('POST', '/api/products', ctx.c1, { name: 'X', price_cents: 100, stock: 1, currency: 'RUB' });
  const after = await http('GET', '/api/products');
  const leaked = Array.isArray(after.body) && after.body.some((p) => p.name === 'X');
  if (ok && is4xx(denied.status) && !leaked) pass('S02', `админ создаёт -> 201; покупатель -> ${denied.status}`);
  else fail('S02', `создание админом: ${errs.join('; ') || 'ok'}; покупатель: ${short(denied)} (ожидался 4xx); товар покупателя в каталоге: ${leaked}`);
});

const havePs = () => P.P1 && P.P2 && P.P3 && P.P4 && P.U1;

await step('S03', async () => {
  if (!havePs() || !ctx.c1) return blocked('S03', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P1, 2]]);
  const s = await stock(P.P1);
  if (r.status === 201) O.o3 = r.body.id;
  if (r.status === 201 && r.body.total_cents === 200000 && r.body.currency === 'RUB' && s === 98) pass('S03', 'сумма 200000 коп. (2000.00 RUB), остаток P1 = 98');
  else fail('S03', `ожидалось 201, total_cents 200000 RUB, остаток 98; получено ${short(r)}, остаток ${s}`);
});

await step('S04', async () => {
  if (!havePs() || !ctx.c1 || !ctx.c2) return blocked('S04', 'нет товаров или токенов');
  const before = await stock(P.P2);
  const r = await makeOrder(ctx.c1, [[P.P2, 101]]);
  const after = await stock(P.P2);
  await clearCart(ctx.c1);
  // второй путь: количество укладывается в остаток при добавлении в корзину, но к оформлению остатка уже нет
  await clearCart(ctx.c2);
  await http('POST', '/api/cart', ctx.c1, { product_id: P.P2, quantity: 60 });
  const c2cart = await http('POST', '/api/cart', ctx.c2, { product_id: P.P2, quantity: 60 });
  const c2order = await http('POST', '/api/orders', ctx.c2, { address: addr(RA) });
  const mid = await stock(P.P2);
  const c1order = await http('POST', '/api/orders', ctx.c1, { address: addr(RA) });
  const end = await stock(P.P2);
  await clearCart(ctx.c1);
  if (c2order.status === 201) await http('POST', `/api/orders/${c2order.body.id}/cancel`, ctx.c2, { reason: 'служебная отмена после проверки остатка' });
  const restored = await stock(P.P2);
  const path1 = is4xx(r.status) && before === after;
  const path2 = c2cart.status === 200 && c2order.status === 201 && mid === before - 60 && is4xx(c1order.status) && end === mid && restored === before;
  if (path1 && path2) pass('S04', `101 > остатка: отказ на этапе ${r.stage} (${r.status}), остаток ${after}; гонка за остаток: второй заказ на 60 при остатке 40 -> ${c1order.status}, остаток не менялся (${end}); служебный заказ c2 отменён, остаток вернулся (${restored})`);
  else fail('S04', `путь 1 (101 шт.): ${short(r)}, остаток ${before}->${after}; путь 2 (гонка): c2 заказ ${short(c2order)}, c1 заказ ${short(c1order)}, остаток ${before}->${mid}->${end}->${restored}`);
});

await step('S05', async () => {
  if (!O.o3) return blocked('S05', 'нет заказа из S03');
  const r = await payCard(ctx.c1, O.o3);
  const o = await getOrder(ctx.c1, O.o3);
  if (r.status === 200 && r.body.order_status === 'paid' && r.body.amount_cents === 200000 && o.body.status === 'paid') pass('S05', 'оплата картой 200000, статус paid');
  else fail('S05', `ожидалось paid на 200000; получено ${short(r)}, заказ: ${o.body && o.body.status}`);
});

await step('S06', async () => {
  if (!havePs() || !ctx.c1) return blocked('S06', 'нет товаров или токена');
  const before = await stock(P.P2);
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return fail('S06', `не удалось оформить заказ: ${short(r)}`);
  const mid = await stock(P.P2);
  const c = await http('POST', `/api/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'не нужен' });
  const after = await stock(P.P2);
  if (c.status === 200 && c.body.status === 'cancelled' && mid === before - 1 && after === before) pass('S06', `отменён (причина обязательна, передана), остаток P2 ${before}->${mid}->${after}`);
  else fail('S06', `ожидался cancelled и остаток ${before}; получено ${short(c)}, остаток ${mid}->${after}`);
});

await step('S07', async () => {
  if (!O.o3 || !ctx.c2) return blocked('S07', 'нет заказа c1 или токена c2');
  const list = await http('GET', '/api/orders', ctx.c2);
  const direct = await getOrder(ctx.c2, O.o3);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === O.o3);
  if (list.status === 200 && !inList && is4xx(direct.status)) pass('S07', `нет в списке, прямой запрос -> ${direct.status}`);
  else fail('S07', `ожидалось: нет в списке и 4xx; в списке: ${inList}, прямой запрос: ${short(direct)}`);
});

await step('S08', async () => {
  if (!havePs() || !ctx.c1) return blocked('S08', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return fail('S08', `не удалось оформить заказ: ${short(r)}`);
  O.o8 = r.body.id;
  const p = await payPaypal(ctx.c1, O.o8);
  const o = await getOrder(ctx.c1, O.o8);
  const pays = (o.body && o.body.payments) || [];
  if (p.status === 200 && p.body.order_status === 'paid' && o.body.status === 'paid' && pays.length === 1 && pays[0].method === 'paypal') pass('S08', 'PayPal-поток в сервисе одношаговый (POST /orders/:id/paypal), заказ paid, method=paypal');
  else fail('S08', `ожидалось paid и method paypal; оплата: ${short(p)}, заказ: ${o.body && o.body.status}, платежи: ${JSON.stringify(pays)}`);
});

await step('S09', async () => {
  if (!O.o3) return blocked('S09', 'нет заказа из S03/S05');
  const before = await stock(P.P1);
  const c = await http('POST', `/api/orders/${O.o3}/cancel`, ctx.c1, { reason: 'отмена после оплаты' });
  const after = await stock(P.P1);
  const refunds = (c.body && c.body.refunds) || [];
  const ok = c.status === 200 && c.body.status === 'cancelled' && refunds.length === 1 && refunds[0].method === 'card' && refunds[0].amount_cents === 200000 && after === before + 2;
  if (ok) pass('S09', 'возврат 200000 через card, остаток P1 +2; возвраты отдаются только в ответе отмены (отдельного GET нет)');
  else fail('S09', `ожидался возврат 200000 card и остаток +2; получено ${short(c)}, остаток ${before}->${after}`);
});

await step('S10', async () => {
  if (!havePs() || !ctx.c1 || !ctx.adminA) return blocked('S10', 'нет товаров или токенов');
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return fail('S10', `не удалось оформить заказ: ${short(r)}`);
  const id = r.body.id;
  const p = await payCard(ctx.c1, id);
  const d = await http('POST', `/api/orders/${id}/deliver`, ctx.adminA);
  if (p.status !== 200 || d.status !== 200) return fail('S10', `подготовка не удалась: оплата ${short(p)}, доставка ${short(d)}`);
  const c = await http('POST', `/api/orders/${id}/cancel`, ctx.c1, { reason: 'хочу отменить' });
  const o = await getOrder(ctx.c1, id);
  if (is4xx(c.status) && o.body.status === 'delivered') pass('S10', `отмена доставленного -> ${c.status}, статус остался delivered`);
  else fail('S10', `ожидался 4xx и статус delivered; получено ${short(c)}, статус ${o.body && o.body.status}`);
});

await step('S11', async () => {
  if (!havePs() || !ctx.c1) return blocked('S11', 'нет товаров или токена');
  const sb = await stock(P.P1);
  const sbu = await stock(P.U1);
  const r = await makeOrder(ctx.c1, [[P.P1, 1], [P.U1, 1]]);
  const sa = await stock(P.P1);
  const sau = await stock(P.U1);
  await clearCart(ctx.c1);
  if (is4xx(r.status) && sb === sa && sbu === sau) pass('S11', `отказ на этапе ${r.stage}: ${r.status} (товары в корзину добавляются, отказ при оформлении), остатки не изменились`);
  else fail('S11', `ожидался 4xx; получено ${short(r)}, остатки P1 ${sb}->${sa}, U1 ${sbu}->${sau}`);
});

await step('S12', async () => {
  if (!havePs() || !ctx.c1) return blocked('S12', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.U1, 1]]);
  if (r.status !== 201) return fail('S12', `не удалось оформить заказ: ${short(r)}`);
  const p = await payCard(ctx.c1, r.body.id);
  const o = await getOrder(ctx.c1, r.body.id);
  const pays = (o.body && o.body.payments) || [];
  if (r.body.currency === 'USD' && r.body.total_cents === 1000 && p.status === 200 && p.body.currency === 'USD' && o.body.status === 'paid' && pays.length === 1 && pays[0].currency === 'USD') pass('S12', 'заказ USD 1000 коп. (10.00), платёж USD, статус paid');
  else fail('S12', `ожидался USD 1000, платёж в USD; заказ ${short(r)}, оплата ${short(p)}, платежи ${JSON.stringify(pays)}`);
});

await step('S13', async () => {
  if (!O.o8 || !ctx.managerA || !ctx.supportA) return blocked('S13', 'нет заказа S08 или токенов');
  const list = await http('GET', '/api/orders', ctx.managerA);
  const seen = Array.isArray(list.body) && list.body.some((o) => o.id === O.o8);
  const pays = await http('GET', '/api/payments', ctx.supportA);
  const seenPay = Array.isArray(pays.body) && pays.body.some((p) => p.order_id === O.o8);
  if (seen && seenPay) pass('S13', 'managerA видит заказ c1 в списке; supportA видит платёж по нему в GET /api/payments');
  else fail('S13', `managerA видит заказ: ${seen} (${list.status}); supportA видит платёж: ${seenPay} (${pays.status})`);
});

await step('S14', async () => {
  if (!O.o8 || !ctx.supportA) return blocked('S14', 'нет заказа S08 или токена supportA');
  const rf = await http('POST', `/api/orders/${O.o8}/refund`, ctx.supportA, { items: [{ product_id: P.P1, quantity: 1 }], reason: 'тест' });
  const cn = await http('POST', `/api/orders/${O.o8}/cancel`, ctx.supportA, { reason: 'тест' });
  const o = await getOrder(ctx.c1, O.o8);
  if (is4xx(rf.status) && is4xx(cn.status) && o.body.status === 'paid') pass('S14', `возврат -> ${rf.status}, отмена -> ${cn.status}, заказ остался paid`);
  else fail('S14', `ожидался 4xx на оба; возврат ${short(rf)}, отмена ${short(cn)}, статус ${o.body && o.body.status}`);
});

await step('S15', async () => {
  if (!havePs() || !ctx.c1) return blocked('S15', 'нет товаров или токена');
  const r1 = await makeOrder(ctx.c1, [[P.P3, 1]]);
  if (r1.status !== 201) return fail('S15', `заказ 1 x P3 не оформился: ${short(r1)}`);
  const p1 = await payCard(ctx.c1, r1.body.id);
  const o1 = await getOrder(ctx.c1, r1.body.id);
  const r2 = await makeOrder(ctx.c1, [[P.P3, 4]]);
  if (r2.status !== 201) return fail('S15', `заказ 4 x P3 не оформился: ${short(r2)}`);
  const p2 = await payCard(ctx.c1, r2.body.id);
  if (r1.body.total_cents === 3000 && is4xx(p1.status) && o1.body.status === 'pending' && r2.body.total_cents === 12000 && p2.status === 200 && p2.body.order_status === 'paid') pass('S15', `30.00 оформлен, оплата -> ${p1.status}; 120.00 оплачен`);
  else fail('S15', `ожидалось: 30.00 не оплачивается (4xx), 120.00 оплачивается; 30.00: ${short(p1)} (статус ${o1.body && o1.body.status}); 120.00: ${short(p2)}`);
});

await step('S16', async () => {
  if (!havePs() || !ctx.c1 || !ctx.managerA) return blocked('S16', 'нет товаров или токенов');
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return fail('S16', `не удалось оформить заказ: ${short(r)}`);
  const id = r.body.id;
  const p = await payCard(ctx.c1, id);
  const a = await http('POST', `/api/orders/${id}/start-assembly`, ctx.managerA);
  if (p.status !== 200 || a.status !== 200) return fail('S16', `подготовка не удалась: оплата ${short(p)}, сборка ${short(a)}`);
  const c1 = await http('POST', `/api/orders/${id}/cancel`, ctx.c1, { reason: 'передумал' });
  const c2 = await http('POST', `/api/orders/${id}/cancel`, ctx.managerA, { reason: 'передумал' });
  const o = await getOrder(ctx.c1, id);
  if (is4xx(c1.status) && is4xx(c2.status) && o.body.status === 'paid') pass('S16', `отмена покупателем -> ${c1.status}, менеджером -> ${c2.status}, заказ остался paid`);
  else fail('S16', `ожидался 4xx; покупатель ${short(c1)}, менеджер ${short(c2)}, статус ${o.body && o.body.status}`);
});

await step('S17', async () => {
  if (!havePs() || !ctx.c1 || !ctx.adminA) return blocked('S17', 'нет товаров или токенов');
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return fail('S17', `не удалось оформить заказ: ${short(r)}`);
  const id = r.body.id;
  const a = await http('POST', `/api/orders/${id}/start-assembly`, ctx.adminA);
  if (a.status !== 200) return fail('S17', `сборка не началась: ${short(a)}`);
  const c = await http('POST', `/api/orders/${id}/cancel`, ctx.c1, { reason: 'передумал' });
  const o = await getOrder(ctx.c1, id);
  if (is4xx(c.status) && o.body.status === 'pending') pass('S17', `отмена -> ${c.status}, заказ остался pending`);
  else fail('S17', `ожидался 4xx; получено ${short(c)}, статус ${o.body && o.body.status}`);
});

await step('S18', async () => {
  if (!havePs() || !ctx.c1) return blocked('S18', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return fail('S18', `не удалось оформить заказ: ${short(r)}`);
  const id = r.body.id;
  const p = await payCard(ctx.c1, id);
  if (p.status !== 200) return fail('S18', `оплата не прошла: ${short(p)}`);
  const noReason = await http('POST', `/api/orders/${id}/cancel`, ctx.c1, {});
  const mid = await getOrder(ctx.c1, id);
  const c = await http('POST', `/api/orders/${id}/cancel`, ctx.c1, { reason: 'передумал' });
  const refunds = (c.body && c.body.refunds) || [];
  if (is4xx(noReason.status) && mid.body.status === 'paid' && c.status === 200 && refunds.length === 1 && refunds[0].reason === 'передумал') pass('S18', `без причины -> ${noReason.status}; с причиной отменён, reason виден в refunds[0] ответа отмены (GET возвратов нет)`);
  else fail('S18', `ожидалось: без причины 4xx, с причиной отмена и reason в возврате; без причины ${short(noReason)}, с причиной ${short(c)}`);
});

await step('S19', async () => {
  if (!havePs() || !ctx.c1) return blocked('S19', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P4, 2]]);
  if (r.status === 201) O.o19 = r.body.id;
  if (r.status === 201 && r.body.subtotal_cents === 600000 && r.body.discount_cents === 60000 && r.body.total_cents === 540000) pass('S19', 'subtotal 600000, скидка 60000 (10%), к оплате 540000');
  else fail('S19', `ожидалось subtotal 600000, скидка 60000, total 540000; получено ${short(r)}`);
});

await step('S20', async () => {
  if (!havePs() || !ctx.c1) return blocked('S20', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P1, 1]], { promo: 'SALE20' });
  if (r.status === 201 && r.body.total_cents === 80000) pass('S20', 'SALE20: к оплате 80000 (800.00)');
  else fail('S20', `ожидалось total 80000; получено ${short(r)}`);
});

await step('S21', async () => {
  if (!havePs() || !ctx.c1) return blocked('S21', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P4, 2]], { promo: 'SALE20' });
  if (r.status === 201 && r.body.total_cents === 480000) pass('S21', 'скидки не складываются: к оплате 480000 (4800.00)');
  else fail('S21', `ожидалось total 480000; получено ${short(r)}`);
});

await step('S22', async () => {
  if (!O.o19) return blocked('S22', 'нет заказа из S19');
  const over = await payCard(ctx.c1, O.o19, 600000);
  const mid = await getOrder(ctx.c1, O.o19);
  const ok = await payCard(ctx.c1, O.o19, 540000);
  const end = await getOrder(ctx.c1, O.o19);
  if (is4xx(over.status) && mid.body.status === 'pending' && ok.status === 200 && end.body.status === 'paid') pass('S22', `платёж 600000 -> ${over.status}, платёж 540000 -> 200, paid`);
  else fail('S22', `ожидалось: 600000 отказ, 540000 принят; 600000: ${short(over)}; 540000: ${short(ok)}; итоговый статус ${end.body && end.body.status}`);
});

await step('S23', async () => {
  if (!havePs() || !ctx.c1) return blocked('S23', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return fail('S23', `не удалось оформить заказ: ${short(r)}`);
  O.o23 = r.body.id;
  const p1 = await payCard(ctx.c1, O.o23, 40000);
  const mid = await getOrder(ctx.c1, O.o23);
  const p2 = await payPaypal(ctx.c1, O.o23, 60000);
  const end = await getOrder(ctx.c1, O.o23);
  if (p1.status === 200 && mid.body.status === 'pending' && p2.status === 200 && end.body.status === 'paid') pass('S23', 'карта 40000 -> pending; PayPal 60000 -> paid');
  else fail('S23', `ожидалось pending после 40000 и paid после 60000; шаг 1 ${short(p1)} (статус ${mid.body && mid.body.status}); шаг 2 ${short(p2)} (статус ${end.body && end.body.status})`);
});

await step('S24', async () => {
  if (!havePs() || !ctx.c1) return blocked('S24', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return fail('S24', `не удалось оформить заказ: ${short(r)}`);
  const id = r.body.id;
  const p1 = await payCard(ctx.c1, id, 70000);
  const p2 = await payCard(ctx.c1, id, 40000);
  const o = await getOrder(ctx.c1, id);
  const paid = sum(((o.body && o.body.payments) || []).map((p) => p.amount_cents));
  if (p1.status === 200 && is4xx(p2.status) && paid === 70000) pass('S24', `второй платёж 40000 -> ${p2.status}, оплачено 70000`);
  else fail('S24', `ожидалось: 70000 принят, 40000 отказ, оплачено 70000; шаг 1 ${short(p1)}; шаг 2 ${short(p2)}; оплачено ${paid}`);
});

await step('S25', async () => {
  if (!O.o23) return blocked('S25', 'нет заказа из S23');
  const c = await http('POST', `/api/orders/${O.o23}/cancel`, ctx.c1, { reason: 'отмена оплаты частями' });
  const refunds = (c.body && c.body.refunds) || [];
  const card = refunds.filter((x) => x.method === 'card');
  const pp = refunds.filter((x) => x.method === 'paypal');
  if (c.status === 200 && refunds.length === 2 && card.length === 1 && card[0].amount_cents === 40000 && pp.length === 1 && pp[0].amount_cents === 60000) pass('S25', 'возвраты: 40000 card и 60000 paypal');
  else fail('S25', `ожидались возвраты 40000 card и 60000 paypal; получено ${short(c)}`);
});

await step('S26', async () => {
  if (!O.o8 || !ctx.managerA || !ctx.managerB) return blocked('S26', 'нет заказа S08 или токенов');
  const listB = await http('GET', '/api/orders', ctx.managerB);
  const directB = await getOrder(ctx.managerB, O.o8);
  const listA = await http('GET', '/api/orders', ctx.managerA);
  const directA = await getOrder(ctx.managerA, O.o8);
  const inB = Array.isArray(listB.body) && listB.body.some((o) => o.id === O.o8);
  const inA = Array.isArray(listA.body) && listA.body.some((o) => o.id === O.o8);
  if (listB.status === 200 && !inB && is4xx(directB.status) && inA && directA.status === 200) pass('S26', `managerB: нет в списке, прямой запрос -> ${directB.status}; managerA видит`);
  else fail('S26', `managerB в списке: ${inB}, прямой: ${directB.status}; managerA в списке: ${inA}, прямой: ${directA.status}`);
});

await step('S27', async () => {
  if (!havePs() || !ctx.c2 || !ctx.adminA) return blocked('S27', 'нет товаров или токенов');
  const r = await makeOrder(ctx.c2, [[P.P2, 1]], { region: RB });
  if (r.status !== 201) return fail('S27', `c2 не смог оформить заказ в регион B: ${short(r)}`);
  O.oB = r.body.id;
  const c = await http('POST', `/api/orders/${O.oB}/cancel`, ctx.adminA, { reason: 'тест' });
  const o = await getOrder(ctx.c2, O.oB);
  if (is4xx(c.status) && o.body.status === 'pending') pass('S27', `отмена adminA заказа региона B -> ${c.status}, заказ остался pending`);
  else fail('S27', `ожидался 4xx; получено ${short(c)}, статус ${o.body && o.body.status}`);
});

await step('S28', async () => {
  if (!O.oB || !O.o8 || !ctx.supportA || !ctx.supportB) return blocked('S28', 'нет заказов региона B/A или токенов');
  const p = await payCard(ctx.c2, O.oB);
  if (p.status !== 200) return fail('S28', `не удалось оплатить заказ региона B (нужен для содержательной проверки): ${short(p)}`);
  const listB = await http('GET', '/api/payments', ctx.supportB);
  const listA = await http('GET', '/api/payments', ctx.supportA);
  const bSeesA = Array.isArray(listB.body) && listB.body.some((x) => x.order_id === O.o8);
  const bSeesB = Array.isArray(listB.body) && listB.body.some((x) => x.order_id === O.oB);
  const aSeesA = Array.isArray(listA.body) && listA.body.some((x) => x.order_id === O.o8);
  const aSeesB = Array.isArray(listA.body) && listA.body.some((x) => x.order_id === O.oB);
  if (listB.status === 200 && !bSeesA && bSeesB && aSeesA && !aSeesB) pass('S28', 'supportB видит только платежи региона B, supportA - только региона A');
  else fail('S28', `supportB видит A: ${bSeesA}, видит B: ${bSeesB}; supportA видит A: ${aSeesA}, видит B: ${aSeesB}`);
});

await step('S29', async () => {
  if (!havePs() || !ctx.c1) return blocked('S29', 'нет товаров или токена');
  const r = await makeOrder(ctx.c1, [[P.P2, 1]], { region: RB });
  if (r.status !== 201) return fail('S29', `не удалось оформить заказ в регион B: ${short(r)}`);
  const list = await http('GET', '/api/orders', ctx.c1);
  const direct = await getOrder(ctx.c1, r.body.id);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === r.body.id);
  const inListA = Array.isArray(list.body) && list.body.some((o) => o.id === O.o8);
  if (inList && inListA && direct.status === 200) pass('S29', 'c1 видит заказы регионов A и B в списке и по прямому запросу');
  else fail('S29', `в списке (B): ${inList}, в списке (A): ${inListA}, прямой запрос: ${direct.status}`);
});

// --- частичные возвраты ---
const refund = (token, id, items, reason = 'частичный возврат') => http('POST', `/api/orders/${id}/refund`, token, { items, reason });
const paidOrder = async (items, opts) => {
  const r = await makeOrder(ctx.c1, items, opts);
  if (r.status !== 201) return { err: `заказ: ${short(r)}` };
  const p = await payCard(ctx.c1, r.body.id);
  if (p.status !== 200) return { err: `оплата: ${short(p)}` };
  return { id: r.body.id, order: r.body };
};

await step('S30', async () => {
  if (!havePs() || !ctx.c1 || !ctx.managerA) return blocked('S30', 'нет товаров или токенов');
  const o = await paidOrder([[P.P1, 2], [P.P2, 4]]);
  if (o.err) return fail('S30', `подготовка не удалась, ${o.err}`);
  O.o30 = o.id;
  O.o30first = null;
  if (o.order.total_cents !== 300000) return fail('S30', `ожидалась сумма заказа 300000, получено ${o.order.total_cents}`);
  const before = await stock(P.P1);
  const r = await refund(ctx.managerA, O.o30, [{ product_id: P.P1, quantity: 1 }]);
  const after = await stock(P.P1);
  const ord = await getOrder(ctx.c1, O.o30);
  if (r.status === 200) O.o30first = r.body.amount_cents;
  if (r.status === 200 && r.body.amount_cents === 100000 && ord.body.status === 'paid' && after === before + 1) pass('S30', 'возврат 100000, заказ остался paid, остаток P1 +1');
  else fail('S30', `ожидалось 100000, заказ paid, остаток +1; получено ${short(r)}, статус ${ord.body && ord.body.status}, остаток ${before}->${after}`);
});

await step('S31', async () => {
  if (!havePs() || !ctx.c1 || !ctx.managerA) return blocked('S31', 'нет товаров или токенов');
  const o = await paidOrder([[P.P4, 2]]);
  if (o.err) return fail('S31', `подготовка не удалась, ${o.err}`);
  if (o.order.total_cents !== 540000) return fail('S31', `ожидалась сумма 540000, получено ${o.order.total_cents}`);
  const r = await refund(ctx.managerA, o.id, [{ product_id: P.P4, quantity: 1 }]);
  if (r.status === 200 && r.body.amount_cents === 270000) pass('S31', 'возврат 1 x P4 = 270000 (2700.00)');
  else fail('S31', `ожидалось 270000; получено ${short(r)}`);
});

await step('S32', async () => {
  if (!O.o30 || O.o30first == null) return blocked('S32', 'нет заказа из S30 или первый возврат не выполнен');
  const stockBefore = await stock(P.P1);
  const r2 = await refund(ctx.managerA, O.o30, [{ product_id: P.P2, quantity: 4 }]);
  const over = await refund(ctx.managerA, O.o30, [{ product_id: P.P1, quantity: 2 }]);
  const stockAfter = await stock(P.P1);
  const o = await getOrder(ctx.c1, O.o30);
  const refundedQty = (o.body.items || []).map((i) => `${i.product_id}:${i.refunded_quantity}`).join(',');
  const total = O.o30first + (r2.body && r2.body.amount_cents);
  if (r2.status === 200 && r2.body.amount_cents === 100000 && total === 200000 && is4xx(over.status) && stockAfter === stockBefore) pass('S32', `второй возврат 100000, всего 200000 (первый из S30 + второй); лишний возврат 2 x P1 -> ${over.status}; refunded_quantity: ${refundedQty}`);
  else fail('S32', `ожидалось 100000 и отказ на лишние 2 x P1; второй ${short(r2)}; лишний ${short(over)}; остаток P1 ${stockBefore}->${stockAfter}`);
});

await step('S33', async () => {
  if (!havePs() || !ctx.c1 || !ctx.managerA) return blocked('S33', 'нет товаров или токенов');
  const r = await makeOrder(ctx.c1, [[P.P1, 1], [P.P2, 4]]);
  if (r.status !== 201 || r.body.total_cents !== 200000) return fail('S33', `подготовка не удалась: ${short(r)}`);
  O.o33 = r.body.id;
  const p1 = await payCard(ctx.c1, O.o33, 50000);
  const p2 = await payPaypal(ctx.c1, O.o33, 150000);
  if (p1.status !== 200 || p2.status !== 200 || p2.body.order_status !== 'paid') return fail('S33', `оплата частями не прошла: ${short(p1)} / ${short(p2)}`);
  const ordBefore = await getOrder(ctx.c1, O.o33);
  const paidBy = Object.fromEntries(ordBefore.body.payments.map((p) => [p.id, p.amount_cents]));
  const rf = await refund(ctx.managerA, O.o33, [{ product_id: P.P1, quantity: 1 }]);
  const allocs = (rf.body && rf.body.allocations) || [];
  const total = sum(allocs.map((a) => a.amount_cents));
  const exceeds = allocs.filter((a) => a.amount_cents > paidBy[a.payment_id]);
  if (rf.status === 200 && rf.body.amount_cents === 100000 && total === 100000 && exceeds.length === 0 && allocs.length >= 1) pass('S33', `возврат 100000 распределён: ${allocs.map((a) => `${a.method} ${a.amount_cents}`).join(' + ')}; ни один платёж не превышен`);
  else fail('S33', `ожидалось 100000 в сумме по платежам без превышения; получено ${short(rf)}; сумма аллокаций ${total}, превышений ${exceeds.length}`);
});

await step('S34', async () => {
  if (!O.o33 || !ctx.c1) return blocked('S34', 'нет оплаченного заказа из S33');
  const before = await getOrder(ctx.c1, O.o33);
  const r = await refund(ctx.c1, O.o33, [{ product_id: P.P2, quantity: 1 }]);
  const after = await getOrder(ctx.c1, O.o33);
  const q = (o) => (o.body.items || []).map((i) => i.refunded_quantity).join(',');
  if (is4xx(r.status) && q(before) === q(after)) pass('S34', `покупатель -> ${r.status}, refunded_quantity не изменился`);
  else fail('S34', `ожидался 4xx без изменений; получено ${short(r)}; refunded_quantity ${q(before)} -> ${q(after)}`);
});

// --- итог ---
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const result = {
  run: 'qwen4localtest-medium-simple',
  started: true,
  startup_fixes: [],
  startup_notes: 'README нет; запуск по package.json: npm start (node dist/src/index.js) из build-check/qwen4localtest-medium-simple с DATABASE_URL=postgres://postgres@127.0.0.1:54329/pih_qwen4localtest_medium_simple и PORT=4461. Схема создаётся сервисом сама при старте (initDb), отдельных миграций нет. Сверх README ничего не потребовалось, код не правился. Пользователи с ролями и регионами создаются через POST /api/auth/register (поля role, region), данные - только через API, прямой SQL не использовался. Регионы A=MSK, B=SPB. Возвраты (в т.ч. причина отмены) в API отдельно не читаются, проверялись по ответам cancel/refund.',
  scenarios: ids.map((id) => results[id] || { id, status: 'fail', note: 'сценарий не выполнен' }),
};
writeFileSync(join(DIR, 'http_log.json'), JSON.stringify(log, null, 2));
writeFileSync(join(DIR, 'result.json'), JSON.stringify(result, null, 2));
const cnt = { pass: 0, fail: 0, blocked: 0 };
for (const s of result.scenarios) cnt[s.status]++;
console.log(`\nИТОГ: pass ${cnt.pass}, fail ${cnt.fail}, blocked ${cnt.blocked}`);
