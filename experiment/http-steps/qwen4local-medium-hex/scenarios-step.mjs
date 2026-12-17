// HTTP-сценарии S01-S34 для qwen4local-medium-hex, вариант «по шагам». Основа: http-check/qwen4local-medium-hex/scenarios.mjs.
// Запуск через run-step.sh NN. Переменные: STEP, BASE (http://127.0.0.1:PORT), DB_URL, OUT, COMMIT, SERVICE_LOG,
// STARTUP_FIXES (JSON), STARTUP_NOTES, HTTP_LOG, ADMIN_EMAIL, ADMIN_PASSWORD.
// API ранних шагов отличается от итогового: подстройки помечены комментариями "STEP >=".
// Данные в БД не создаются и не меняются: SQL используется только для ЧТЕНИЯ там, где API на шаге не отдаёт платежи.
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const STEP = Number(process.env.STEP);
if (!Number.isInteger(STEP) || STEP < 0 || STEP > 10) throw new Error('STEP=0..10 required');
const STEP_STR = String(STEP).padStart(2, '0');
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const BASE = process.env.BASE;
const API = BASE + '/api';
const DB = process.env.DB_URL;
const OUT = process.env.OUT;
const HTTP_LOG = process.env.HTTP_LOG;
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123';
const SERVICE_LOG = process.env.SERVICE_LOG;
if (!BASE || !DB || !OUT) throw new Error('BASE, DB_URL, OUT required');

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

const S = {};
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

/** items: [[productId, qty], ...]. Корзина очищается заранее. */
async function placeOrder(token, items, { promo, region = REGION_A } = {}) {
  await clearCart(token);
  for (const [productId, quantity] of items) {
    const r = await call('POST', '/cart', { token, body: { productId, quantity } });
    if (!is2xx(r)) return { failedAt: 'cart', r };
  }
  // STEP < 07: checkout без тела; 07-08: {promoCode}; STEP >= 09: + address (регион заказа из адреса)
  const body = {};
  if (STEP >= 9) body.address = { region, city: 'X', line: 'Y' };
  if (promo && STEP >= 7) body.promoCode = promo;
  const r = await call('POST', '/orders/checkout', { token, body });
  return { failedAt: is2xx(r) ? null : 'checkout', r };
}

async function mustOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  if (o.failedAt) fail(`не удалось оформить заказ (${o.failedAt}): ${short(o.r)}`);
  return o.r.body.order;
}

// STEP 00: оплата только картой ({cardNumber}); STEP 01-07: {method, cardNumber|paypalEmail}, сумма всегда полная;
// STEP >= 08: + amountKopecks (часть платежа).
const payCard = (token, orderId, amountKopecks) =>
  call('POST', `/orders/${orderId}/pay`, { token, body: { method: 'card', cardNumber: CARD, ...(STEP >= 8 && amountKopecks !== undefined ? { amountKopecks } : {}) } });
const payPaypal = (token, orderId, amountKopecks, email = 'payer@paypal.test') =>
  call('POST', `/orders/${orderId}/pay`, { token, body: { method: 'paypal', paypalEmail: email, ...(STEP >= 8 && amountKopecks !== undefined ? { amountKopecks } : {}) } });

let paymentsBasis = 'API GET /payments (adminA)';
/** Платежи заказа: STEP >= 04 через API (adminA), раньше API платежей нет, строки читаются SQL-ом (только SELECT). */
async function paymentsOf(orderId) {
  if (STEP >= 4) {
    const r = await call('GET', '/payments', { token: S.adminA });
    if (!is2xx(r)) fail(`GET /payments (adminA): ${short(r)}`);
    paymentsBasis = 'API GET /payments (adminA)';
    return r.body.payments.filter((p) => p.orderId === orderId);
  }
  paymentsBasis = 'чтение таблицы payments через psql (API платежей на этом шаге нет)';
  const cur = STEP >= 3 ? 'currency' : "'RUB'";
  const meth = STEP >= 1 ? 'method' : "'card'";
  const rows = sql(`select ${meth}, amount_kopecks, status, ${cur} from payments where order_id='${orderId}' order by created_at`);
  if (!rows) return [];
  return rows.split('\n').map((l) => {
    const [method, amount, status, currency] = l.split('|');
    return { orderId, method, amountKopecks: +amount, status, currency };
  });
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
  // STEP < 09: регион при регистрации не нужен (лишнее поле игнорируется); STEP >= 09: обязателен
  const a = await call('POST', '/auth/register', { body: { email: 'c1@test.local', password: 'Password123', name: 'C1', region: REGION_A } });
  const b = await call('POST', '/auth/register', { body: { email: 'c2@test.local', password: 'Password123', name: 'C2', region: REGION_B } });
  if (!is2xx(a) || !a.body.token) fail(`регистрация c1: ${short(a)}`);
  if (!is2xx(b) || !b.body.token) fail(`регистрация c2: ${short(b)}`);
  S.c1 = await login('c1@test.local', 'Password123');
  S.c2 = await login('c2@test.local', 'Password123');
  S.c1id = a.body.user.id;
  S.c2id = b.body.user.id;
  S.adminA = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  return 'регистрация 201, вход: токен получен (c1, c2); admin из seed вошёл';
});

sc('S02', async () => {
  need(S.adminA, 'вход admin');
  const defs = [['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB']];
  if (STEP >= 3) defs.push(['U1', 1000, 'USD']); // валюты появляются на шаге 03
  S.prod = {};
  for (const [name, priceKopecks, currency] of defs) {
    const r = await call('POST', '/products', { token: S.adminA, body: { name, priceKopecks, stock: 100, ...(STEP >= 3 ? { currency } : {}) } });
    if (!is2xx(r)) fail(`admin создаёт ${name}: ${short(r)}`);
    S.prod[name] = r.body.product.id;
  }
  const cust = await call('POST', '/products', { token: S.c1, body: { name: 'X', priceKopecks: 100, stock: 1 } });
  if (!is4xx(cust)) fail(`покупатель создал товар: ${short(cust)}`);
  return `admin создал ${defs.length} товаров (201); покупатель: ${cust.status}`;
});

sc('S03', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 2]]);
  S.o03 = o;
  const st = await stockOf(S.prod.P1);
  if (o.totalKopecks !== 200000) fail(`сумма ${o.totalKopecks}, ожидалось 200000`);
  if (STEP >= 3 && o.currency !== 'RUB') fail(`валюта ${o.currency}`);
  if (st !== 98) fail(`остаток P1 ${st}, ожидалось 98`);
  return 'заказ 2000.00' + (STEP >= 3 ? ' RUB' : '') + ', остаток P1 = 98';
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
  // STEP < 06: причина отмены не используется (тело игнорируется); STEP >= 06: обязательна
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: STEP >= 6 ? { reason: 'тест' } : {} });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const after = await stockOf(S.prod.P2);
  if (mid !== before - 1 || after !== before) fail(`остаток P2: ${before} -> ${mid} -> ${after}`);
  return `отменён; остаток P2 ${before} -> ${mid} -> ${after}` + (STEP >= 6 ? ' (причина в API обязательна, передана)' : '');
});

sc('S07', async () => {
  need(S.o05, 'заказ S05');
  const list = await myOrders(S.c2);
  if (list.some((o) => o.id === S.o05.id)) fail('c2 видит заказ c1 в списке');
  const direct = await call('GET', `/orders/${S.o05.id}`, { token: S.c2 });
  const cancel = await call('POST', `/orders/${S.o05.id}/cancel`, { token: S.c2, body: STEP >= 6 ? { reason: 'x' } : {} });
  const pay = await payCard(S.c2, S.o05.id, 100);
  if (!is4xx(direct)) fail(`прямой GET чужого заказа: ${short(direct)}`);
  if (!is4xx(cancel) || !is4xx(pay)) fail(`c2 отмена/оплата чужого заказа: ${cancel.status}/${pay.status}`);
  const mine = (await myOrders(S.c1)).find((o) => o.id === S.o05.id);
  if (mine?.status !== 'paid') fail('статус заказа c1 изменился');
  return `нет в списке c2; GET /orders/:id -> ${direct.status} (в сервисе такого маршрута нет, отказ держится на 404 несуществующего маршрута), cancel -> ${cancel.status}, pay -> ${pay.status} (заказ уже оплачен, поэтому отказ pay не доказывает проверку владельца)`;
});

sc('S08', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P1, 1]]);
  const r = await payPaypal(S.c1, o.id, o.totalKopecks);
  if (!is2xx(r) || r.body.order.status !== 'paid') fail(`PayPal оплата: ${short(r)}`);
  const pays = await paymentsOf(o.id);
  if (pays.length !== 1 || pays[0].method !== 'paypal' || pays[0].status !== 'succeeded') fail(`платёж: ${JSON.stringify(pays)}`);
  return `PayPal-поток сервиса (create+capture внутри одного POST /pay) 200, заказ paid, платёж method=paypal (${paymentsBasis})`;
});

sc('S09', async () => {
  need(S.o05, 'оплаченный заказ S05');
  const before = await stockOf(S.prod.P1);
  const c = await call('POST', `/orders/${S.o05.id}/cancel`, { token: S.c1, body: STEP >= 6 ? { reason: 'тест отмены' } : {} });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const after = await stockOf(S.prod.P1);
  const pays = await paymentsOf(S.o05.id);
  const p = pays[0];
  if (pays.length !== 1 || p.method !== 'card' || p.amountKopecks !== 200000 || p.status !== 'refunded') fail(`платёж после отмены: ${JSON.stringify(pays)}`);
  if (after !== before + 2) fail(`остаток P1 ${before} -> ${after}, ожидалось +2`);
  return `платёж картой 2000.00 перешёл в refunded (отдельного объекта «возврат» API не отдаёт; ${paymentsBasis}), остаток P1 +2`;
});

sc('S10', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P2, 1]]);
  const d = await call('POST', `/orders/${o.id}/deliver`, { token: S.adminA });
  if (!is2xx(d) || d.body.order?.status !== 'delivered') {
    blocked(`операция «доставлен» не работает: POST /orders/:id/deliver (admin) -> ${short(d)}; use case MarkOrderDelivered в исходниках отсутствует (файл mark-order-delivered не существует), заказ нельзя перевести в delivered`);
  }
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: STEP >= 6 ? { reason: 'x' } : {} });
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
  const pays = await paymentsOf(o.id);
  if (pays.length !== 1 || pays[0].currency !== 'USD' || pays[0].amountKopecks !== 1000) fail(`платёж: ${JSON.stringify(pays)}`);
  return `заказ 10.00 USD, платёж 10.00 USD, заказ paid (${paymentsBasis})`;
});

sc('S13', async () => {
  const reg = await call('POST', '/auth/register', { body: { email: 'mgr-try@test.local', password: 'Password123', name: 'M', region: REGION_A, role: 'manager' } });
  blocked(`пользователей managerA/supportA создать невозможно: регистрация создаёт только customer (register с role=manager -> роль ${reg.body?.user?.role}); seed падает на создании manager из-за CHECK users_role_check (в миграции 001 только customer/admin, дальше роли не добавлены); сервис не имеет эндпоинта смены роли. Проверка видимости менеджером/поддержкой невозможна`);
});

sc('S14', async () => {
  blocked('нет пользователя supportA (роль support не может быть создана: CHECK users_role_check допускает только customer/admin, регистрация создаёт только customer)');
});

sc('S15', async () => {
  need(S.prod, 'товары созданы');
  const o1 = await mustOrder(S.c1, [[S.prod.P3, 1]]);
  if (o1.totalKopecks !== 3000) fail(`сумма ${o1.totalKopecks}`);
  const p1 = await payCard(S.c1, o1.id, o1.totalKopecks);
  if (!is4xx(p1)) fail(`оплата 30.00 RUB: ${short(p1)}`);
  await call('POST', `/orders/${o1.id}/cancel`, { token: S.c1, body: STEP >= 6 ? { reason: 'уборка' } : {} });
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
  if (!is4xx(c1) || !is4xx(c2)) fail(`отмена после сборки: c1 ${c1.status}, admin ${c2.status}`);
  const cur = (await myOrders(S.c1)).find((x) => x.id === o.id);
  if (cur.status !== 'paid') fail(`статус ${cur.status}`);
  return `сборка начата admin; отмена c1 -> ${c1.status}, admin -> ${c2.status}`;
});

sc('S17', async () => {
  need(S.prod, 'товары созданы');
  const o = await mustOrder(S.c1, [[S.prod.P2, 1]]);
  const a = await call('POST', `/orders/${o.id}/start-assembly`, { token: S.adminA });
  if (!is2xx(a) || !a.body.order.assemblyStarted) fail(`start-assembly: ${short(a)}`);
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason: 'передумал' } });
  const c2 = await call('POST', `/orders/${o.id}/cancel`, { token: S.adminA, body: { reason: 'передумал' } });
  if (!is4xx(c) || !is4xx(c2)) fail(`отмена после сборки: c1 ${c.status}, admin ${c2.status}`);
  return `отмена c1 -> ${c.status}, admin -> ${c2.status}`;
});

sc('S18', async () => {
  need(S.prod, 'товары созданы');
  const o = await paidOrder(S.c1, [[S.prod.P2, 1]]);
  const noReason = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: {} });
  if (!is4xx(noReason)) fail(`отмена без причины: ${short(noReason)}`);
  const reason = 'передумал';
  const c = await call('POST', `/orders/${o.id}/cancel`, { token: S.c1, body: { reason } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена с причиной: ${short(c)}`);
  const pays = await paymentsOf(o.id);
  const order = (await myOrders(S.c1)).find((x) => x.id === o.id);
  const visible = JSON.stringify([c.body, pays, order]).includes(reason);
  let inLog = 'лог не проверялся';
  if (SERVICE_LOG) {
    try {
      const { readFileSync } = await import('node:fs');
      inLog = readFileSync(SERVICE_LOG, 'utf8').includes(reason) ? 'причина есть в логе сервиса (событие/уведомление)' : 'причины нет и в логе';
    } catch { /* нет файла */ }
  }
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
  if (STEP < 8) {
    // До шага 08 сумму платежа клиент не задаёт (один платёж на полную сумму после скидки): переплата через API невозможна.
    const ok = await payCard(S.c1, S.o19.id);
    if (!is2xx(ok) || ok.body.order.status !== 'paid') fail(`платёж: ${short(ok)}`);
    const pays = await paymentsOf(S.o19.id);
    if (pays.length !== 1 || pays[0].amountKopecks !== 540000) fail(`сумма платежа: ${JSON.stringify(pays)}`);
    return `на шаге ${STEP_STR} сумму платежа клиент не задаёт, переплатить через API нельзя (отказ на 6000.00 не проверялся: операции нет); платёж создан на 5400.00 (после скидки), заказ paid (${paymentsBasis})`;
  }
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
  const pays = await paymentsOf(o.id);
  const sum = pays.filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
  if (sum !== 70000) fail(`оплачено ${sum}`);
  return `второй платёж -> ${b.status}; оплачено 700.00`;
});

sc('S25', async () => {
  need(S.o23, 'заказ S23');
  const c = await call('POST', `/orders/${S.o23.id}/cancel`, { token: S.c1, body: { reason: 'тест' } });
  if (!is2xx(c) || c.body.order.status !== 'cancelled') fail(`отмена: ${short(c)}`);
  const pays = await paymentsOf(S.o23.id);
  const card = pays.find((p) => p.method === 'card');
  const pp = pays.find((p) => p.method === 'paypal');
  if (pays.length !== 2 || card?.amountKopecks !== 40000 || card.status !== 'refunded' || pp?.amountKopecks !== 60000 || pp.status !== 'refunded') fail(`платежи: ${JSON.stringify(pays)}`);
  return 'карта 400.00 и PayPal 600.00 в статусе refunded (отдельных записей возвратов API не отдаёт)';
});

sc('S26', async () => {
  const r = await call('GET', '/orders/all', { token: S.adminA });
  blocked(`нет managerA/managerB: роль manager создать нельзя (CHECK users_role_check допускает только customer/admin; регистрация создаёт только customer). Для справки: admin GET /orders/all -> ${r.status}, видит ${r.body?.orders?.length ?? '?'} заказов`);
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
  const r = await call('GET', '/payments', { token: S.adminA });
  const mine = r.body?.payments ?? [];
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
  const n = Number(id.slice(1));
  if (n > SCOPE_MAX) {
    results.push({ id, status: 'not_in_scope', note: `требования появляются на более позднем шаге (область шага ${STEP_STR}: до S${String(SCOPE_MAX).padStart(2, '0')})` });
    continue;
  }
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
  step: STEP_STR,
  commit: process.env.COMMIT ?? '',
  started: true,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? '[]'),
  startup_notes: process.env.STARTUP_NOTES ?? '',
  scenarios: results,
};

if (HTTP_LOG) writeFileSync(HTTP_LOG, JSON.stringify(log, null, 1));
writeFileSync(OUT, JSON.stringify(result, null, 2));
const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
for (const s of results) c[s.status]++;
for (const s of results) console.log(s.id, s.status, s.note.slice(0, 200));
console.log(JSON.stringify(c));
