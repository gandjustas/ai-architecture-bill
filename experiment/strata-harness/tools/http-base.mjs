// Базовые HTTP-сценарии шага 00 (S01-S07 из experiment/http-check/SCENARIOS.md) для одного прогона.
// Запуск: node http-base.mjs <адаптер.mjs>   (сервис уже слушает адрес из адаптера, база свежая)
// Адаптер описывает API конкретного сервиса: пути, поля, как получить администратора. Код сервиса не правится.
// Итог: <адаптер>.result.json рядом с адаптером и строки "Sxx pass|fail|blocked - note" в stdout.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const adapterPath = process.argv[2];
const A = (await import(pathToFileURL(adapterPath).href)).default;
const results = {};
const log = [];

export async function call(method, path, { token, body } = {}) {
  const headers = {};
  // токен вида 'sid=...' уходит как cookie (сервисы с сессией в cookie), иначе Bearer
  if (token) { if (token.startsWith('sid=')) headers.cookie = token; else headers.authorization = `Bearer ${token}`; }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(A.base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  log.push({ method, path, body, status: r.status, data: typeof data === 'string' ? data.slice(0, 300) : data });
  return { status: r.status, data, headers: r.headers };
}
const ok2 = r => r.status >= 200 && r.status < 300;
const is4xx = r => r.status >= 400 && r.status < 500;
const short = r => `HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`;
class Blocked extends Error {}
const need = (c, m) => { if (!c) throw new Blocked(m); };
async function scenario(id, fn) {
  try { const [status, note] = await fn(); results[id] = { id, status, note: note ?? '' }; }
  catch (e) { results[id] = { id, status: e instanceof Blocked ? 'blocked' : 'fail', note: e instanceof Blocked ? e.message : 'исключение: ' + String(e?.stack ?? e).split('\n')[0] }; }
  console.log(`${id} ${results[id].status}${results[id].note ? ' - ' + results[id].note : ''}`);
}

const api = { call, ok2, is4xx, short };
if (A.init) await A.init(api);   // например, штатная регистрация администратора, если им становится первый пользователь
let c1, c2, admin;
const prod = {};

await scenario('S01', async () => {
  const r1 = await A.register(api, 'c1@test.local', 'secret123');
  if (!ok2(r1)) return ['fail', 'регистрация: ' + short(r1)];
  c1 = await A.login(api, 'c1@test.local', 'secret123');
  if (!c1) return ['fail', 'вход не дал токен'];
  const r2 = await A.register(api, 'c2@test.local', 'secret123');
  c2 = ok2(r2) ? await A.login(api, 'c2@test.local', 'secret123') : null;
  return ['pass', 'токен получен'];
});

await scenario('S02', async () => {
  admin = await A.admin(api);
  need(admin, 'нет способа получить администратора');
  for (const [k, price, stock] of [['P1', 100000, 100], ['P2', 25000, 100]]) {
    const r = await A.createProduct(api, admin, k, price, stock);
    if (!ok2(r)) return ['fail', `админ не создал ${k}: ` + short(r)];
    prod[k] = A.productId(r);
  }
  // в API нет создания товаров: товары вставлены SQL (adapter.createProduct), сценарий заблокирован
  if (A.noProductApi) return ['blocked', 'в API нет создания товаров; P1, P2 вставлены в таблицу SQL-запросом для следующих сценариев'];
  need(c1, 'нет токена покупателя');
  const r = await A.createProduct(api, c1, 'X', 100, 1);
  return is4xx(r) ? ['pass', `покупателю ${r.status}`] : ['fail', 'покупатель создал товар: ' + short(r)];
});

let order1;
await scenario('S03', async () => {
  need(c1 && prod.P1, 'нет покупателя или товара');
  const r1 = await A.addToCart(api, c1, prod.P1, 2);
  if (!ok2(r1)) return ['fail', 'корзина: ' + short(r1)];
  const r2 = await A.checkout(api, c1);
  if (!ok2(r2)) return ['fail', 'оформление: ' + short(r2)];
  order1 = A.orderId(r2);
  const total = A.orderTotal(r2);
  const stock = await A.stock(api, prod.P1);
  return total === 200000 && stock === 98 ? ['pass', `сумма ${total} коп., остаток ${stock}`] : ['fail', `сумма ${total}, остаток ${stock}`];
});

await scenario('S04', async () => {
  // если из корзины нельзя убрать товар, отказ проверяется на втором покупателе, чтобы не сломать S06 (флаг s04AsC2)
  const u = A.s04AsC2 ? c2 : c1;
  need(u && prod.P2, 'нет покупателя или товара');
  const before = await A.stock(api, prod.P2);
  const r1 = await A.addToCart(api, u, prod.P2, 1000);
  let r2 = null;
  if (ok2(r1)) r2 = await A.checkout(api, u);
  const refused = is4xx(r1) || (r2 && is4xx(r2));
  const after = await A.stock(api, prod.P2);
  if (A.clearCart) await A.clearCart(api, u, prod.P2);
  return refused && after === before ? ['pass', `отказ ${is4xx(r1) ? 'на корзине' : 'на оформлении'} ${is4xx(r1) ? r1.status : r2.status}, остаток ${after}`]
    : ['fail', `ответ ${r2 ? short(r2) : short(r1)}, остаток ${before} -> ${after}`];
});

await scenario('S05', async () => {
  need(order1, 'нет заказа из S03');
  const r = await A.pay(api, c1, order1);
  if (!ok2(r)) return ['fail', 'оплата: ' + short(r)];
  const st = await A.orderStatus(api, c1, order1);
  return /paid/i.test(String(st)) ? ['pass', `статус ${st}`] : ['fail', `статус ${st}`];
});

await scenario('S06', async () => {
  need(c1 && prod.P2, 'нет покупателя или товара');
  const before = await A.stock(api, prod.P2);
  const r1 = await A.addToCart(api, c1, prod.P2, 1);
  const r2 = ok2(r1) ? await A.checkout(api, c1) : r1;
  if (!ok2(r2)) return ['fail', 'оформление: ' + short(r2)];
  const id = A.orderId(r2);
  const mid = await A.stock(api, prod.P2);
  const r3 = await A.cancel(api, c1, id);
  if (!ok2(r3)) return ['fail', 'отмена: ' + short(r3)];
  const after = await A.stock(api, prod.P2);
  const st = await A.orderStatus(api, c1, id);
  return after === before && /cancel/i.test(String(st)) ? ['pass', `остаток ${before} -> ${mid} -> ${after}, статус ${st}`] : ['fail', `остаток ${before} -> ${mid} -> ${after}, статус ${st}`];
});

await scenario('S07', async () => {
  need(c2 && order1, 'нет второго покупателя или заказа');
  const ids = await A.listOrderIds(api, c2);
  if (ids.map(String).includes(String(order1))) return ['fail', 'c2 видит заказ c1 в списке'];
  const r = await A.direct(api, c2, order1);
  return is4xx(r) ? ['pass', `в списке нет; прямой запрос (${A.directNote}) ${r.status}`] : ['fail', `прямой запрос (${A.directNote}): ` + short(r)];
});

writeFileSync(adapterPath.replace(/\.mjs$/, '.result.json'), JSON.stringify({ results, log }, null, 1));
