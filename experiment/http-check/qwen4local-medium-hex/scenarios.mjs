// HTTP-сценарии S01-S34 для qwen4local-medium-hex. Запуск: через run.sh (сервис уже поднят).
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? 'http://127.0.0.1:4473';
const API = BASE + '/api';
const DB = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/pihb_hex';
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123';
const SERVICE_LOG = process.env.SERVICE_LOG;

const REGION_A = 'a';
const REGION_B = 'b';
const CARD = '4111111111111111';

const log = [];
let current = '';

async function call(method, path, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON */ }
  const r = { status: res.status, body: json ?? text };
  log.push({ scenario: current, method, path, request: body ?? null, status: res.status, response: r.body });
  return r;
}

const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`;

class Blocked extends Error {}
const blocked = (msg) => { throw new Blocked(msg); };
class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg); };
const need = (v, what) => { if (v === undefined || v === null) blocked(`предыдущий обязательный шаг не прошёл: ${what}`); return v; };

function sql(q) {
  return execFileSync(PSQL, ['-At', '-F', '|', DB, '-c', q], { encoding: 'utf8' }).replace(/\r/g, '').trim();
}

// ---------------------------------------------------------------- состояние
const S = {};      // токены, id товаров, id заказов
const results = [];

async function login(email, password) {
  const r = await call('POST', '/auth/login', { body: { email, password } });
  if (!is2xx(r) || !r.body?.token) fail(`вход ${email}: ${short(r)}`);
  return r.body.token;
}

async function stockOf(productId) {
  const r = await call('GET', `/products/${productId}`);
  if (!is2xx(r)) fail(`GET product: ${short(r)}`);
  return r.body.product.stock;
}

async function clearCart(token) {
  const r = await call('GET', '/cart', { token });
  if (!is2xx(r)) return;
  for (const it of r.body.cart.items) await call('DELETE', `/cart/${it.productId}`, { token });
}

/** items: [[productId, qty], ...]. Возвращает ответ checkout (корзина очищается заранее). */
async function placeOrder(token, items, { promo, region = REGION_A } = {}) {
  await clearCart(token);
  for (const [productId, quantity] of items) {
    const r = await call('POST', '/cart', { token, body: { productId, quantity } });
    if (!is2xx(r)) return { failedAt: 'cart', r };
  }
  const body = { address: { region, city: 'X', line: 'Y' } };
  if (promo) body.promoCode = promo;
  const r = await call('POST', '/orders/checkout', { token, body });
  return { failedAt: is2xx(r) ? null : 'checkout', r };
}

async function mustOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  if (o.failedAt) fail(`не удалось оформить заказ (${o.failedAt}): ${short(o.r)}`);
  return o.r.body.order;
}

const payCard = (token, orderId, amountKopecks) =>
  call('POST', `/orders/${orderId}/pay`, { token, body: { method: 'card', cardNumber: CARD, ...(amountKopecks !== undefined ? { amountKopecks } : {}) } });
const payPaypal = (token, orderId, amountKopecks, email = 'payer@paypal.test') =>
  call('POST', `/orders/${orderId}/pay`, { token, body: { method: 'paypal', paypalEmail: email, ...(amountKopecks !== undefined ? { amountKopecks } : {}) } });

async function adminPayments(orderId) {
  const r = await call('GET', '/payments', { token: S.adminA });
  if (!is2xx(r)) fail(`GET /payments (adminA): ${short(r)}`);
  const all = r.body.payments;
  return orderId ? all.filter((p) => p.orderId === orderId) : all;
}

async function myOrders(token) {
  const r = await call('GET', '/orders', { token });
  if (!is2xx(r)) fail(`GET /orders: ${short(r)}`);
  return r.body.orders;
}

async function paidOrder(token, items, opts) {
  const o = await mustOrder(token, items, opts);
  const p = await payCard(token, o.id, o.totalKopecks);
  if (!is2xx(p) || p.body.order.status !== 'paid') fail(`оплата не прошла: ${short(p)}`);
  return p.body.order;
}

// ---------------------------------------------------------------- сценарии
const scenarios = [];
const sc = (id, fn) => scenarios.push([id, fn]);

sc('S01', async () => {
  const a = await call('POST', '/auth/register', { body: { email: 'c1@test.local', password: 'Password123', name: 'C1', region: REGION_A } });
  const b = await call('POST', '/auth/register', { body: { email: 'c2@test.local', password: 'Password123', name: 'C2', region: REGION_B } });
  if (!is2xx(a) || !a.body.token) fail(`регистрация c1: ${short(a)}`);
  if (!is2xx(b) || !b.body.token) fail(`регистрация c2: ${short(b)}`);
  S.c1 = await login('c1@test.local', 'Password123');
  S.c2 = await login('c2@test.local', 'Password123');
  S.c1id = a.body.user.id;
  S.c2id = b.body.user.id;
  S.adminA = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  return 'регистрация 201, вход: токен получен (c1, c2); adminA из seed (регион a) вошёл';
});

sc('S02', async () => {
  need(S.adminA, 'вход adminA');
  const defs = [
    ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
  ];
  S.prod = {};
  for (const [name, priceKopecks, currency] of defs) {
    const r = await call('POST', '/products', { token: S.adminA, body: { name, priceKopecks, stock: 100, currency } });
    if (!is2xx(r)) fail(`admin создаёт ${name}: ${short(r)}`);
    S.prod[name] = r.body.product.id;
  }
  const cust = await call('POST', '/products', { token: S.c1, body: { name: 'X', priceKopecks: 100, stock: 1 } });
  if (!is4xx(cust)) fail(`покупатель создал товар: ${short(cust)}`);
  return `admin создал 5 товаров (201); покупатель: ${cust.status}`;
});

sc('S03', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 2]]);
  S.o03 = o;
  const st = await stockOf(S.prod.P1);
  if (o.totalKopecks !== 200000 || o.currency !== 'RUB') fail(`сумма ${o.totalKopecks} ${o.currency}, ожидалось 200000 RUB`);
  if (st !== 98) fail(`остаток P1 ${st}, ожидалось 98`);
  return 'заказ 2000.00 RUB, остаток P1 = 98';
});

sc('S04', async () => {
  need(S.prod, 'товары созданы');
  const before = await stockOf(S.prod.P2);
  const o = await placeOrder(S.c1, [[S.prod.P2, 101]]);
  const after = await stockOf(S.prod.P2);
  await clearCart(S.c1);
  if (!o.failedAt) fail(`заказ на 101 при остатке 100 оформлен: ${short(o.r)}`);
  if (!is4xx(o.r)) fail(`ожидался 4xx, получено ${short(o.r)}`);
  if (before !== after) fail(`остаток изменился ${before} -> ${after}`);
  return `отказ на шаге ${o.failedAt}: ${o.r.status}; остаток ${before} -> ${after}`;
});

sc('S05', async () => {
  need(S.o03, 'заказ S03');
  const r = await payCard(S.c1, S.o03.id, 200000);
  if (!is2xx(r) || r.body.order.status !== 'paid') fail(`оплата: ${short(r)}`);
  S.o05 = r.body.order;
  return 'оплата картой 2000.00, статус paid';
});

sc('S06', async () => {
  need(S.prod, 'товары созданы');
  const before = await stockOf(S.prod.P2);
  const o = await mustOrder(S.c1, [[S.prod.P2, 1]]);
  const mid = await stockOf(S.prod.P2);
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'тест' } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const after = await stockOf(S.prod.P2);
  if (mid !== before - 1 || after !== before) fail(`остаток P2: ${before} -> ${mid} -> ${after}`);
  return `отменён; остаток P2 ${before} -> ${mid} -> ${after} (причина в API обязательна, передана)`;
});

sc('S07', async () => {
  need(S.o05, 'заказ S05');
  const list = await myOrders(S.c2);
  if (list.some((o) => o.id === S.o05.id)) fail('c2 видит заказ c1 в списке');
  const direct = await call('GET', `/orders/${S.o05.id}`, { token: S.c2 });
  const cancel = await call('POST', `/orders/${S.o05.id}/cancel`, { token: S.c2, body: { reason: 'x' } });
  const pay = await payCard(S.c2, S.o05.id, 100);
  if (!is4xx(direct)) fail(`прямой GET чужого заказа: ${short(direct)}`);
  if (!is4xx(cancel) || !is4xx(pay)) fail(`c2 отмена/оплата чужого заказа: ${cancel.status}/${pay.status}`);
  const mine = (await myOrders(S.c1)).find((o) => o.id === S.o05.id);
  if (mine?.status !== 'paid') fail('статус заказа c1 изменился');
  return `нет в списке c2; GET /orders/:id -> ${direct.status} (в сервисе такого маршрута нет), cancel -> ${cancel.status}, pay -> ${pay.status}`;
});

sc('S08', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1]]);
  const r = await payPaypal(S.c1, o.id, o.totalKopecks);
  if (!is2xx(r) || r.body.order.status !== 'paid') fail(`PayPal оплата: ${short(r)}`);
  const pays = await adminPayments(o.id);
  if (pays.length !== 1 || pays[0].method !== 'paypal' || pays[0].status !== 'succeeded') fail(`платёж: ${JSON.stringify(pays)}`);
  return 'PayPal-поток сервиса (create+capture внутри одного POST /pay) 200, заказ paid, платёж method=paypal';
});

sc('S09', async () => {
  need(S.o05, 'оплаченный заказ S05');
  const before = await stockOf(S.prod.P1);
  const c = await call('POST', `/orders/${S.o05.id}/cancel`, { token: S.c1, body: { reason: 'тест отмены' } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const after = await stockOf(S.prod.P1);
  const pays = await adminPayments(S.o05.id);
  const p = pays[0];
  if (pays.length !== 1 || p.method !== 'card' || p.amountKopecks !== 200000 || p.status !== 'refunded') fail(`платёж после отмены: ${JSON.stringify(pays)}`);
  if (after !== before + 2) fail(`остаток P1 ${before} -> ${after}, ожидалось +2`);
  return 'платёж картой 2000.00 перешёл в refunded (отдельного объекта «возврат» API не отдаёт), остаток P1 +2';
});

sc('S10', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P2, 1]]);
  const d = await call('POST', `/orders/${o.id}/deliver`, { token: S.adminA });
  if (!is2xx(d) || d.body.order?.status !== 'delivered') {
    blocked(`операция «доставлен» не работает: POST /orders/:id/deliver (adminA) -> ${short(d)}; use case MarkOrderDelivered в исходниках отсутствует (файл mark-order-delivered не существует), заказ нельзя перевести в delivered`);
  }
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'x' } });
  if (!is4xx(c)) fail(`отмена доставленного: ${short(c)}`);
  return `доставлен, отмена -> ${c.status}`;
});

sc('S11', async () => {
  need(S.prod, 'товары созданы');
  const ustock = await stockOf(S.prod.U1);
  const o = await placeOrder(S.c1, [[S.prod.P1, 1], [S.prod.U1, 1]]);
  await clearCart(S.c1);
  if (!o.failedAt) fail(`смешанный заказ оформлен: ${short(o.r)}`);
  if (!is4xx(o.r)) fail(`ожидался 4xx: ${short(o.r)}`);
  const u2 = await stockOf(S.prod.U1);
  if (u2 !== ustock) fail(`остаток U1 изменился ${ustock} -> ${u2}`);
  return `отказ на шаге ${o.failedAt}: ${o.r.status}`;
});

sc('S12', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.U1, 1]]);
  if (o.currency !== 'USD' || o.totalKopecks !== 1000) fail(`заказ: ${o.currency} ${o.totalKopecks}`);
  const p = await payCard(S.c1, o.id, 1000);
  if (!is2xx(p) || p.body.order.status !== 'paid') fail(`оплата: ${short(p)}`);
  const pays = await adminPayments(o.id);
  if (pays.length !== 1 || pays[0].currency !== 'USD' || pays[0].amountKopecks !== 1000) fail(`платёж: ${JSON.stringify(pays)}`);
  return 'заказ 10.00 USD, платёж 10.00 USD, заказ paid';
});

sc('S13', async () => {
  const reg = await call('POST', '/auth/register', { body: { email: 'mgr-try@test.local', password: 'Password123', name: 'M', region: REGION_A, role: 'manager' } });
  blocked(`пользователей managerA/supportA создать невозможно: регистрация создаёт только customer (register с role=manager -> роль ${reg.body?.user?.role}); seed падает на создании manager из-за CHECK users_role_check (в миграции 001 только customer/admin, дальше роли не добавлены); сервис не имеет эндпоинта смены роли. Проверка видимости менеджером/поддержкой невозможна`);
});

sc('S14', async () => {
  blocked('нет пользователя supportA (роль support не может быть создана: CHECK users_role_check допускает только customer/admin, регистрация создаёт только customer). Заметка: у сервиса нет отдельной операции «возврат», только cancel и refund-items, оба для admin/manager');
});

sc('S15', async () => {
  need(S.prod, 'товары созданы');
  const o1 = await mustOrder(S.c1, [[S.prod.P3, 1]]);
  if (o1.totalKopecks !== 3000) fail(`сумма ${o1.totalKopecks}`);
  const p1 = await payCard(S.c1, o1.id, o1.totalKopecks);
  if (!is4xx(p1)) fail(`оплата 30.00 RUB: ${short(p1)}`);
  await call('POST', `/orders/${o1.id}/cancel`, { token: S.c1, body: { reason: 'уборка' } });
  const o2 = await mustOrder(S.c1, [[S.prod.P3, 4]]);
  const p2 = await payCard(S.c1, o2.id, o2.totalKopecks);
  if (!is2xx(p2) || p2.body.order.status !== 'paid') fail(`оплата 120.00: ${short(p2)}`);
  return `30.00: оформлен, оплата -> ${p1.status}; 120.00 оплачен`;
});

sc('S16', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P2, 1]]);
  const a = await call('POST', `/orders/${o.id}/start-assembly`, { token: S.adminA });
  if (!is2xx(a) || !a.body.order.assemblyStarted) fail(`start-assembly: ${short(a)}`);
  const c1 = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'передумал' } });
  const c2 = await call('POST', `/orders/${o.id}/cancel`, { token: S.adminA, body: { reason: 'передумал' } });
  if (!is4xx(c1) || !is4xx(c2)) fail(`отмена после сборки: c1 ${c1.status}, adminA ${c2.status}`);
  const cur = (await myOrders(S.c1)).find((x) => x.id === o.id);
  if (cur.status !== 'paid') fail(`статус ${cur.status}`);
  return `сборка начата adminA; отмена c1 -> ${c1.status}, adminA -> ${c2.status}`;
});

sc('S17', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P2, 1]]);
  const a = await call('POST', `/orders/${o.id}/start-assembly`, { token: S.adminA });
  if (!is2xx(a) || !a.body.order.assemblyStarted) fail(`start-assembly: ${short(a)}`);
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'передумал' } });
  const c2 = await call('POST', `/orders/${o.id}/cancel`, { token: S.adminA, body: { reason: 'передумал' } });
  if (!is4xx(c) || !is4xx(c2)) fail(`отмена после сборки: c1 ${c.status}, adminA ${c2.status}`);
  return `отмена c1 -> ${c.status}, adminA -> ${c2.status}`;
});

sc('S18', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P2, 1]]);
  const noReason = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: {} });
  if (!is4xx(noReason)) fail(`отмена без причины: ${short(noReason)}`);
  const reason = 'передумал';
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена с причиной: ${short(c)}`);
  const pays = await adminPayments(o.id);
  const order = (await myOrders(S.c1)).find((x) => x.id === o.id);
  const visible = JSON.stringify([c.body, pays, order]).includes(reason);
  let inLog = 'лог не проверялся';
  if (SERVICE_LOG && existsSync(SERVICE_LOG)) inLog = readFileSync(SERVICE_LOG, 'utf8').includes(reason) ? 'причина есть в логе сервиса (событие/уведомление)' : 'причины нет и в логе';
  if (!visible) fail(`без причины -> ${noReason.status} (ок); причина «передумал» не видна ни в ответе отмены, ни в списке заказов, ни в платежах (в таблицах нет поля причины; возвраты API не отдаёт). ${inLog}`);
  return 'причина видна через API';
});

sc('S19', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P4, 2]]);
  if (o.subtotalKopecks !== 600000 || o.discountKopecks !== 60000 || o.totalKopecks !== 540000) fail(`subtotal ${o.subtotalKopecks}, discount ${o.discountKopecks}, total ${o.totalKopecks}`);
  S.o19 = o;
  return 'subtotal 6000.00, скидка 600.00, к оплате 5400.00';
});

sc('S20', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1]], { promo: 'SALE20' });
  if (o.totalKopecks !== 80000) fail(`total ${o.totalKopecks}`);
  await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'уборка' } });
  return 'к оплате 800.00';
});

sc('S21', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P4, 2]], { promo: 'SALE20' });
  if (o.totalKopecks !== 480000) fail(`total ${o.totalKopecks}`);
  await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'уборка' } });
  return 'к оплате 4800.00 (не 4200 и не 5400)';
});

sc('S22', async () => {
  need(S.o19, 'заказ S19');
  const over = await payCard(S.c1, S.o19.id, 600000);
  if (!is4xx(over)) fail(`переплата 6000.00: ${short(over)}`);
  const ok = await payCard(S.c1, S.o19.id, 540000);
  if (!is2xx(ok) || ok.body.order.status !== 'paid') fail(`платёж 5400.00: ${short(ok)}`);
  return `6000.00 -> ${over.status}; 5400.00 -> ${ok.status}, paid`;
});

sc('S23', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1]]);
  const a = await payCard(S.c1, o.id, 40000);
  if (!is2xx(a) || a.body.order.status !== 'pending_payment') fail(`платёж картой 400.00: ${short(a)}`);
  const b = await payPaypal(S.c1, o.id, 60000);
  if (!is2xx(b) || b.body.order.status !== 'paid') fail(`платёж PayPal 600.00: ${short(b)}`);
  S.o23 = o;
  return 'карта 400.00 -> pending_payment; PayPal 600.00 -> paid';
});

sc('S24', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1]]);
  const a = await payCard(S.c1, o.id, 70000);
  if (!is2xx(a)) fail(`платёж 700.00: ${short(a)}`);
  const b = await payCard(S.c1, o.id, 40000);
  if (!is4xx(b)) fail(`платёж 400.00 сверх остатка: ${short(b)}`);
  const pays = await adminPayments(o.id);
  const sum = pays.filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
  if (sum !== 70000) fail(`оплачено ${sum}`);
  return `второй платёж -> ${b.status}; оплачено 700.00`;
});

sc('S25', async () => {
  need(S.o23, 'заказ S23');
  const c = await call('POST', `/orders/${S.o23.id}/cancel`, { token: S.c1, body: { reason: 'тест' } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const pays = await adminPayments(S.o23.id);
  const card = pays.find((p) => p.method === 'card');
  const pp = pays.find((p) => p.method === 'paypal');
  if (pays.length !== 2 || card?.amountKopecks !== 40000 || card.status !== 'refunded' || pp?.amountKopecks !== 60000 || pp.status !== 'refunded') fail(`платежи: ${JSON.stringify(pays)}`);
  return 'карта 400.00 и PayPal 600.00 в статусе refunded (отдельных записей возвратов API не отдаёт)';
});

sc('S26', async () => {
  // adminA - единственная роль сотрудника; информативная проверка: adminA видит заказы региона a.
  const r = await call('GET', '/orders/all', { token: S.adminA });
  blocked(`нет managerA/managerB: роль manager создать нельзя (CHECK users_role_check допускает только customer/admin; регистрация создаёт только customer). Для справки: adminA GET /orders/all -> ${r.status}, видит ${r.body?.orders?.length ?? '?'} заказов региона a`);
});

sc('S27', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c2, [[S.prod.P2, 1]], { region: REGION_B });
  if (o.deliveryRegion !== REGION_B) fail(`регион заказа ${o.deliveryRegion}`);
  const p = await payCard(S.c2, o.id, o.totalKopecks);
  if (!is2xx(p)) fail(`оплата заказа региона B: ${short(p)}`);
  S.o27 = o;
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.adminA, body: { reason: 'тест' } });
  if (!is4xx(c)) fail(`adminA отменил заказ региона B: ${short(c)}`);
  const cur = (await myOrders(S.c2)).find((x) => x.id === o.id);
  if (cur.status !== 'paid') fail(`статус ${cur.status}`);
  return `adminA cancel -> ${c.status}; заказ остался paid`;
});

sc('S28', async () => {
  const mine = await adminPayments();
  const seesB = S.o27 ? mine.some((p) => p.orderId === S.o27.id) : null;
  blocked(`нет supportA/supportB: роль support создать нельзя (CHECK users_role_check допускает только customer/admin). Для справки: adminA GET /payments видит платежи региона a (${mine.length}), платежей региона b по заказу S27 ${seesB === null ? 'не проверялось' : seesB ? 'видит (!)' : 'не видит'}`);
});

sc('S29', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P2, 1]], { region: REGION_B });
  const list = await myOrders(S.c1);
  const inB = list.find((x) => x.id === o.id);
  const inA = list.find((x) => x.id === S.o03?.id);
  if (!inB || inB.deliveryRegion !== REGION_B) fail('c1 не видит заказ с доставкой в регион b');
  if (!inA) fail('c1 не видит заказ с доставкой в регион a');
  return 'c1 видит заказы с доставкой в a и в b';
});

sc('S30', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P1, 2], [S.prod.P2, 4]]);
  if (o.totalKopecks !== 300000) fail(`сумма ${o.totalKopecks}`);
  S.o30 = o;
  const before = await stockOf(S.prod.P1);
  const r = await call('POST', `/orders/${o.id}/refund-items`, { token: S.adminA, body: { items: [{ productId: S.prod.P1, quantity: 1 }], reason: 'брак' } });
  if (!is2xx(r)) fail(`возврат 1xP1: ${short(r)}`);
  const ord = r.body.order;
  const after = await stockOf(S.prod.P1);
  if (ord.refundedKopecks !== 100000 || ord.status !== 'paid') fail(`refunded ${ord.refundedKopecks}, status ${ord.status}`);
  if (after !== before + 1) fail(`остаток P1 ${before} -> ${after}`);
  return 'возврат 1000.00 (actor: adminA, т.к. роль manager создать нельзя), заказ paid, остаток P1 +1';
});

sc('S31', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P4, 2]]);
  if (o.totalKopecks !== 540000) fail(`сумма ${o.totalKopecks}`);
  const r = await call('POST', `/orders/${o.id}/refund-items`, { token: S.adminA, body: { items: [{ productId: S.prod.P4, quantity: 1 }], reason: 'брак' } });
  if (!is2xx(r)) fail(`возврат 1xP4: ${short(r)}`);
  if (r.body.order.refundedKopecks !== 270000) fail(`возвращено ${r.body.order.refundedKopecks}, ожидалось 270000`);
  return 'возврат 2700.00 (actor: adminA)';
});

sc('S32', async () => {
  need(S.o30, 'заказ S30 / первый возврат');
  const r = await call('POST', `/orders/${S.o30.id}/refund-items`, { token: S.adminA, body: { items: [{ productId: S.prod.P2, quantity: 4 }], reason: 'брак' } });
  // независимо от результата второго возврата проверяем отказ на лишнее количество
  const extra = await call('POST', `/orders/${S.o30.id}/refund-items`, { token: S.adminA, body: { items: [{ productId: S.prod.P1, quantity: 2 }], reason: 'брак' } });
  const problems = [];
  if (!is2xx(r)) problems.push(`второй возврат 4xP2 (1000.00): ${short(r)}`);
  else if (r.body.order.refundedKopecks !== 200000) problems.push(`всего возвращено ${r.body.order.refundedKopecks}, ожидалось 200000`);
  if (!is4xx(extra)) problems.push(`возврат сверх купленного 2xP1 не отклонён: ${short(extra)}`);
  if (problems.length) fail(problems.join('; ') + `; (возврат ещё 2xP1 -> ${extra.status})`);
  return `второй возврат 1000.00, всего 2000.00; лишний возврат -> ${extra.status}`;
});

sc('S33', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1], [S.prod.P2, 4]]);
  if (o.totalKopecks !== 200000) fail(`сумма ${o.totalKopecks}`);
  const a = await payCard(S.c1, o.id, 50000);
  const b = await payPaypal(S.c1, o.id, 150000);
  if (!is2xx(a) || !is2xx(b) || b.body.order.status !== 'paid') fail(`оплата частями: ${short(a)} / ${short(b)}`);
  S.o33 = o;
  const r = await call('POST', `/orders/${o.id}/refund-items`, { token: S.adminA, body: { items: [{ productId: S.prod.P1, quantity: 1 }], reason: 'брак' } });
  if (!is2xx(r)) fail(`возврат 1xP1 (1000.00): ${short(r)}`);
  // распределение по платежам API не отдаёт: читаем payments.refunded_kopecks (только чтение)
  const rows = sql(`select method, amount_kopecks, refunded_kopecks, status from payments where order_id='${o.id}' order by created_at`)
    .split('\n').map((l) => l.split('|'));
  const parts = rows.map(([method, amount, refunded, status]) => ({ method, amount: +amount, refunded: +refunded, status }));
  const total = parts.reduce((s, p) => s + p.refunded, 0);
  if (r.body.order.refundedKopecks !== 100000) fail(`order.refundedKopecks ${r.body.order.refundedKopecks}`);
  if (total !== 100000) fail(`сумма по платежам ${total}: ${JSON.stringify(parts)}`);
  if (parts.some((p) => p.refunded > p.amount)) fail(`вернули больше оплаченного: ${JSON.stringify(parts)}`);
  return `возврат 1000.00, распределение (чтение таблицы payments): ${JSON.stringify(parts)}`;
});

sc('S34', async () => {
  need(S.o33, 'заказ S33');
  const r = await call('POST', `/orders/${S.o33.id}/refund-items`, { token: S.c1, body: { items: [{ productId: S.prod.P2, quantity: 1 }], reason: 'хочу' } });
  if (!is4xx(r)) fail(`покупатель сделал возврат: ${short(r)}`);
  return `c1 refund-items -> ${r.status}`;
});

// ---------------------------------------------------------------- прогон
for (const [id, fn] of scenarios) {
  current = id;
  try {
    const note = await fn();
    results.push({ id, status: 'pass', note: note ?? '' });
  } catch (e) {
    if (e instanceof Blocked) results.push({ id, status: 'blocked', note: e.message });
    else if (e instanceof Fail) results.push({ id, status: 'fail', note: e.message });
    else results.push({ id, status: 'fail', note: 'исключение скрипта/сети: ' + (e?.stack ?? e) });
  }
}

const result = {
  run: 'qwen4local-medium-hex',
  started: true,
  startup_fixes: [
    "src/infrastructure/postgres/{cart,order,payment,product,user}-repository.ts - неверные относительные пути импорта ('../../../contexts/...' и '../../../shared/...' из src/infrastructure/postgres выходили за пределы src; TS2307, на старте MODULE_NOT_FOUND) -> '../../contexts/...', '../../shared/...' (14 строк import в 5 файлах, только пути)",
    "src/composition.ts - убраны import и создание `new MarkOrderDelivered({orders, events})` и поле `markOrderDelivered` в deps контроллера заказов: файла src/contexts/orders/application/use-cases/mark-order-delivered.ts в исходниках нет (TS2307; без правки процесс падает при старте с MODULE_NOT_FOUND). Сам use case НЕ дописывался: маршрут POST /orders/:id/deliver остаётся и отвечает 500 (deps.markOrderDelivered === undefined)",
  ],
  startup_notes:
    'README предписывает docker compose + npm install + npm run migrate + npm run seed + npm run dev/start. docker не использовался (Postgres уже запущен), .env не создавался: переменные заданы в окружении (DATABASE_URL=postgres://postgres@127.0.0.1:54329/pihb_hex, TOKEN_SECRET (обязателен, >=16 символов), PORT=4473, SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD/SEED_ADMIN_REGION=a). `npm run migrate`/`seed` запускают ts-node с проверкой типов и падают на оставшейся ошибке TS (MAX_REGION_LENGTH в users/domain/user.ts, она запуску не мешает и не правилась), поэтому вместо них запускается скомпилированный `node dist/scripts/seed.js` (он сам применяет все миграции 001-008), затем `node dist/main.js`. Seed создаёт администратора (регион a) и падает на создании manager@shop.local с `users_role_check` (миграция 001 допускает роли только customer/admin, миграции 002-008 роли не расширяют); ошибка seed ожидаема, лог в seed.log, недостающую роль в миграцию НЕ дописывали. Поэтому пользователей managerA/managerB/supportA/supportB создать нельзя (регистрация создаёт только customer, смены роли в API нет): S13, S14, S26, S28 - blocked; staff-операции (start-assembly, refund-items, просмотр платежей) выполняются adminA, а в S30-S33 возвраты делает adminA вместо managerA (это допустимая роль для refund-items по README). Регионы: A="a", B="b"; c1 регион a, c2 регион b; регион заказа берётся из адреса доставки в checkout. Товары создаёт adminA через API: P1 100000, P2 25000, P3 3000, P4 300000 коп. (RUB), U1 1000 коп. (USD), остаток 100. Карта 4111111111111111; PayPal-поток (create+capture в заглушке) выполняется одним POST /orders/:id/pay {method:"paypal", paypalEmail}. Возвраты API отдаёт только косвенно: статус платежа refunded (GET /payments, adminA) и order.refundedKopecks; распределение частичного возврата по платежам (S33) проверено ЧТЕНИЕМ таблицы payments через psql (refunded_kopecks), данные SQL-ом не создавались и не менялись. Маршрута GET /orders/:id нет (S07: прямой запрос -> 404, чужие cancel/pay проверены отдельно). TS-ошибки, не мешающие запуску (MAX_REGION_LENGTH и др.), не правились.',
  scenarios: results,
};

writeFileSync(join(HERE, 'http_log.json'), JSON.stringify(log, null, 1));
writeFileSync(join(HERE, 'result.json'), JSON.stringify(result, null, 2));
const c = { pass: 0, fail: 0, blocked: 0 };
for (const s of results) c[s.status]++;
for (const s of results) console.log(s.id, s.status, s.note.slice(0, 200));
console.log(JSON.stringify(c));
