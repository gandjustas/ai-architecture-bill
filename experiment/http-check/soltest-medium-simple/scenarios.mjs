// HTTP-сценарии S01–S34 для прогона soltest-medium-simple.
// Запуск на чистой базе при работающем сервисе:
//   node scenarios.mjs
// Переменные: BASE_URL (http://127.0.0.1:4454), DATABASE_URL, SERVICE_DIR, PSQL.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4454';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_soltest_medium_simple';
const SERVICE_DIR = process.env.SERVICE_DIR ?? path.resolve(here, '../../build-check/soltest-medium-simple');
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const CARD = '4242424242424242';
const PASSWORD = 'test-password-1';
const RUN = Date.now().toString(36);

const log = [];
let current = 'setup';
const tokens = {};

async function api(actor, method, url, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (actor && tokens[actor]) headers.authorization = `Bearer ${tokens[actor]}`;
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  const logBody = body && body.password ? { ...body, password: '***' } : body;
  const logResp = parsed && parsed.token ? { ...parsed, token: '***' } : parsed;
  log.push({ scenario: current, actor: actor ?? null, method, url, requestBody: logBody ?? null, status: res.status, responseBody: logResp });
  return { status: res.status, body: parsed };
}

function cli(args) {
  const out = execFileSync('node', ['dist/server.js', ...args], {
    cwd: SERVICE_DIR, env: { ...process.env, DATABASE_URL }, encoding: 'utf8'
  });
  log.push({ scenario: current, cli: `node dist/server.js ${args.join(' ')}`, output: out.trim() });
}

function sql(query) {
  const out = execFileSync(PSQL, [DATABASE_URL, '-At', '-c', query], { encoding: 'utf8', env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }).trim();
  log.push({ scenario: current, sqlReadOnly: query, output: out });
  return out;
}

const results = [];
class Blocked extends Error {}
async function scenario(id, fn) {
  current = id;
  const problems = [];
  const notes = [];
  const check = (cond, msg) => { if (!cond) problems.push(msg); return cond; };
  const note = (msg) => notes.push(msg);
  let status;
  try {
    await fn(check, note);
    status = problems.length ? 'fail' : 'pass';
  } catch (error) {
    if (error instanceof Blocked) { status = 'blocked'; problems.push(error.message); }
    else { status = 'fail'; problems.push(`исключение скрипта: ${error.message}`); }
  }
  const text = status === 'pass' ? notes.join('; ') : [...problems, ...notes].join('; ');
  results.push({ id, status, note: text });
  console.log(id, status, text);
}

const email = (name) => `${name}-${RUN}@example.com`;
async function register(name, region) {
  const r = await api(null, 'POST', '/auth/register', { email: email(name), password: PASSWORD, region });
  if (r.status !== 201) throw new Error(`register ${name}: ${r.status}`);
  return r;
}
async function login(name) {
  const res = await fetch(BASE + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: email(name), password: PASSWORD })
  });
  const body = await res.json();
  log.push({ scenario: current, actor: null, method: 'POST', url: '/auth/login', requestBody: { email: email(name), password: '***' }, status: res.status, responseBody: { ...body, token: body.token ? '***' : undefined } });
  if (body.token) tokens[name] = body.token;
  return { status: res.status, body };
}

const P = {};
async function stock(key) {
  const r = await api(null, 'GET', '/products');
  return r.body.find((p) => p.id === P[key]).stock;
}
async function clearCart(actor) {
  const r = await api(actor, 'GET', '/cart');
  for (const item of r.body ?? []) await api(actor, 'DELETE', `/cart/items/${item.productId}`);
}
async function fillCart(actor, items) {
  const out = [];
  for (const [key, quantity] of items) out.push(await api(actor, 'PUT', `/cart/items/${P[key]}`, { quantity }));
  return out;
}
async function checkout(actor, items, { region = 'A', promoCode } = {}) {
  await fillCart(actor, items);
  return api(actor, 'POST', '/orders', {
    deliveryAddress: { region, address: 'ул. Тестовая, 1' }, ...(promoCode ? { promoCode } : {})
  });
}
async function mustOrder(actor, items, opts) {
  const r = await checkout(actor, items, opts);
  if (r.status !== 201) throw new Blocked(`не удалось оформить заказ: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const payCard = (actor, id, amountMinor) =>
  api(actor, 'POST', `/orders/${id}/pay`, { method: 'card', cardNumber: CARD, ...(amountMinor === undefined ? {} : { amountMinor }) });
async function payPaypal(actor, id, amountMinor) {
  const created = await api(actor, 'POST', `/orders/${id}/pay`, { method: 'paypal', ...(amountMinor === undefined ? {} : { amountMinor }) });
  if (created.status !== 200) return { created, final: created };
  const paypalOrderId = created.body.paypalOrderId;
  const approved = await api(actor, 'POST', `/orders/${id}/pay/paypal/approve`, { paypalOrderId });
  if (approved.status !== 200) return { created, approved, final: approved };
  const captured = await api(actor, 'POST', `/orders/${id}/pay/paypal/capture`, { paypalOrderId });
  return { created, approved, captured, final: captured };
}
const getOrder = (actor, id) => api(actor, 'GET', `/orders/${id}`);
const cancel = (actor, id, reason) => api(actor, 'POST', `/orders/${id}/cancel`, reason === undefined ? {} : { reason });
const refundItems = (actor, id, items) =>
  api(actor, 'POST', `/orders/${id}/refunds`, { items: items.map(([key, quantity]) => ({ productId: P[key], quantity })) });
const paymentsOf = async (actor, orderId) => {
  const r = await api(actor, 'GET', '/payments');
  return { status: r.status, rows: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === orderId) : [] };
};
const fmtPay = (rows) => rows.map((p) => `${p.provider}:${p.amountMinor}${p.currency}/${p.status}`).join(', ') || 'нет';
const fmtRef = (refunds) => (refunds ?? []).map((r) => `${r.provider}:${r.amountMinor}${r.currency}`).join(', ') || 'нет';
const sumRef = (refunds, provider) => (refunds ?? []).filter((r) => !provider || r.provider === provider).reduce((s, r) => s + r.amountMinor, 0);
const err = (r) => `${r.status} ${JSON.stringify(r.body)}`;

const O = {};
const extra = [];

// ---------- подготовка пользователей ----------
current = 'setup';
for (const [name, region] of [['adminA', 'A'], ['managerA', 'A'], ['managerB', 'B'], ['supportA', 'A'], ['supportB', 'B'], ['c2', 'A']]) {
  await register(name, region);
}
cli(['set-admin', email('adminA'), 'A']);
cli(['set-role', 'manager', email('managerA'), 'A']);
cli(['set-role', 'manager', email('managerB'), 'B']);
cli(['set-role', 'support', email('supportA'), 'A']);
cli(['set-role', 'support', email('supportB'), 'B']);
for (const name of ['adminA', 'managerA', 'managerB', 'supportA', 'supportB', 'c2']) await login(name);

await scenario('S01', async (check, note) => {
  const reg = await register('c1', 'A');
  const lg = await login('c1');
  check(lg.status === 200 && typeof lg.body.token === 'string', `вход: ${lg.status}`);
  note(`register 201 (role=${reg.body.role}, region=${reg.body.region}), login ${lg.status} с токеном (opaque, 64 hex)`);
});

await scenario('S02', async (check, note) => {
  const defs = [['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD']];
  const codes = [];
  for (const [name, priceMinor, currency] of defs) {
    const r = await api('adminA', 'POST', '/products', { name, priceMinor, currency, stock: 100 });
    codes.push(r.status);
    if (r.status === 201) P[name] = r.body.id;
  }
  check(codes.every((c) => c === 201), `создание товаров админом: ${codes.join(',')}`);
  const denied = await api('c1', 'POST', '/products', { name: 'X', priceMinor: 100, currency: 'RUB', stock: 1 });
  check(denied.status >= 400 && denied.status < 500, `покупатель: ожидался отказ, получено ${denied.status}`);
  const list = await api(null, 'GET', '/products');
  check(!list.body.some((p) => p.name === 'X'), 'товар покупателя появился в каталоге');
  note(`админ создал 5 товаров (201); покупатель -> ${denied.status}`);
});
if (Object.keys(P).length !== 5) {
  console.error('Товары не созданы, дальнейшие сценарии невозможны');
}

await scenario('S03', async (check, note) => {
  const before = await stock('P1');
  const o = await mustOrder('c1', [['P1', 2]]);
  O.s03 = o.id;
  const after = await stock('P1');
  check(o.totalMinor === 200000 && o.currency === 'RUB', `сумма ${o.totalMinor} ${o.currency}`);
  check(before === 100 && after === 98, `остаток P1 ${before}->${after}`);
  note(`totalMinor=${o.totalMinor} ${o.currency}, status=${o.status}, остаток P1 ${before}->${after}`);
});

await scenario('S04', async (check, note) => {
  const before = await stock('P2');
  const r = await checkout('c1', [['P2', 101]]);
  const after = await stock('P2');
  check(r.status >= 400 && r.status < 500, `ожидался отказ, получено ${r.status}`);
  check(before === after, `остаток изменился ${before}->${after}`);
  await clearCart('c1');
  note(`корзина приняла 101 x P2, оформление -> ${err(r)}; остаток ${before} не изменился`);
});

await scenario('S05', async (check, note) => {
  if (!O.s03) throw new Blocked('нет заказа из S03');
  const r = await payCard('c1', O.s03, 200000);
  check(r.status === 200 && r.body.status === 'paid', `оплата: ${err(r)}`);
  const pays = await paymentsOf('adminA', O.s03);
  check(pays.rows.length === 1 && pays.rows[0].provider === 'card' && pays.rows[0].amountMinor === 200000, `платежи: ${fmtPay(pays.rows)}`);
  note(`оплата картой 200000 -> ${r.status}, status=${r.body.status}, paidMinor=${r.body.paidMinor}; GET /payments (adminA): ${fmtPay(pays.rows)}`);
});

await scenario('S06', async (check, note) => {
  const before = await stock('P2');
  const o = await mustOrder('c1', [['P2', 1]]);
  const mid = await stock('P2');
  const r = await cancel('c1', o.id, 'не нужен');
  const after = await stock('P2');
  check(r.status === 200 && r.body.status === 'cancelled', `отмена: ${err(r)}`);
  check(mid === before - 1 && after === before, `остаток P2 ${before}->${mid}->${after}`);
  note(`отмена ${r.status}, status=${r.body.status}, остаток P2 ${before}->${mid}->${after} (сервис требует reason и для неоплаченного заказа)`);
});

await scenario('S07', async (check, note) => {
  if (!O.s03) throw new Blocked('нет заказа из S03');
  const list = await api('c2', 'GET', '/orders');
  check(list.status === 200 && !list.body.some((o) => o.id === O.s03), 'заказ c1 есть в списке c2');
  const direct = await getOrder('c2', O.s03);
  check(direct.status >= 400 && direct.status < 500, `прямой запрос: ${direct.status}`);
  const own = await getOrder('c1', O.s03);
  check(own.status === 200, `владелец не видит свой заказ: ${own.status}`);
  note(`в списке c2 заказа нет (${list.body.length} заказов); GET /orders/:id от c2 -> ${direct.status}, от владельца c1 -> ${own.status}`);
});

await scenario('S08', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1]]);
  O.s08 = o.id;
  const pp = await payPaypal('c1', o.id, 100000);
  check(pp.final.status === 200 && pp.final.body.status === 'paid', `PayPal: ${err(pp.final)}`);
  const pays = await paymentsOf('supportA', o.id);
  check(pays.rows.length === 1 && pays.rows[0].provider === 'paypal' && pays.rows[0].amountMinor === 100000, `платежи: ${fmtPay(pays.rows)}`);
  note(`PayPal-поток в три шага: pay(method=paypal) -> ${pp.created.status} status=${pp.created.body?.status}, approve -> ${pp.approved?.status}, capture -> ${pp.captured?.status}, заказ status=${pp.final.body?.status}; платёж в GET /payments (supportA): ${fmtPay(pays.rows)}`);
});

await scenario('S09', async (check, note) => {
  if (!O.s03) throw new Blocked('нет заказа из S03');
  const before = await stock('P1');
  const r = await cancel('c1', O.s03, 'отмена оплаченного');
  const after = await stock('P1');
  check(r.status === 200 && r.body.status === 'cancelled', `отмена: ${err(r)}`);
  const refunds = r.body.refunds ?? [];
  check(refunds.length === 1 && refunds[0].provider === 'card' && refunds[0].amountMinor === 200000, `возвраты: ${fmtRef(refunds)}`);
  check(after === before + 2, `остаток P1 ${before}->${after}`);
  const pays = await paymentsOf('adminA', O.s03);
  note(`отмена ${r.status}, status=${r.body.status}; refunds в заказе: ${fmtRef(refunds)}; GET /payments: ${fmtPay(pays.rows)}; остаток P1 ${before}->${after}`);
});

await scenario('S10', async (check, note) => {
  const o = await mustOrder('c1', [['P2', 1]]);
  const pay = await payCard('c1', o.id);
  if (pay.status !== 200) throw new Blocked(`оплата не прошла: ${err(pay)}`);
  const d = await api('adminA', 'POST', `/orders/${o.id}/deliver`);
  if (d.status !== 200) throw new Blocked(`доставка не отмечена: ${err(d)}`);
  const c1 = await cancel('c1', o.id, 'поздно');
  const c2 = await cancel('adminA', o.id, 'поздно');
  const now = await getOrder('c1', o.id);
  check(c1.status >= 400 && c1.status < 500, `отмена c1: ${c1.status}`);
  check(c2.status >= 400 && c2.status < 500, `отмена adminA: ${c2.status}`);
  check(now.body.status === 'delivered' && !now.body.refunds, `статус ${now.body.status}`);
  note(`deliver (adminA) -> ${d.body.status}; отмена c1 -> ${c1.status}, adminA -> ${c2.status}; статус остался ${now.body.status}, возвратов нет`);
});

await scenario('S11', async (check, note) => {
  const b1 = await stock('P1'); const bu = await stock('U1');
  const puts = await fillCart('c1', [['P1', 1], ['U1', 1]]);
  const r = await api('c1', 'POST', '/orders', { deliveryAddress: { region: 'A', address: 'ул. Тестовая, 1' } });
  const a1 = await stock('P1'); const au = await stock('U1');
  await clearCart('c1');
  const refusedAtCart = puts.some((p) => p.status >= 400 && p.status < 500);
  check(refusedAtCart || (r.status >= 400 && r.status < 500), `ожидался отказ, получено ${r.status}`);
  check(b1 === a1 && bu === au, 'остатки изменились');
  note(`корзина приняла оба товара (${puts.map((p) => p.status).join('/')}), оформление -> ${err(r)}; остатки не изменились`);
});

await scenario('S12', async (check, note) => {
  const o = await mustOrder('c1', [['U1', 1]]);
  check(o.currency === 'USD' && o.totalMinor === 1000, `заказ ${o.totalMinor} ${o.currency}`);
  const pay = await payCard('c1', o.id, 1000);
  check(pay.status === 200 && pay.body.status === 'paid', `оплата: ${err(pay)}`);
  const pays = await paymentsOf('adminA', o.id);
  check(pays.rows.length === 1 && pays.rows[0].currency === 'USD' && pays.rows[0].amountMinor === 1000, `платёж: ${fmtPay(pays.rows)}`);
  note(`заказ currency=${o.currency} totalMinor=${o.totalMinor}; оплата ${pay.status}, status=${pay.body.status}; платёж: ${fmtPay(pays.rows)}`);
});

await scenario('S13', async (check, note) => {
  if (!O.s08) throw new Blocked('нет заказа из S08');
  const list = await api('managerA', 'GET', '/orders');
  const direct = await getOrder('managerA', O.s08);
  check(list.status === 200 && list.body.some((o) => o.id === O.s08), 'managerA: заказа нет в списке');
  check(direct.status === 200, `managerA GET по id: ${direct.status}`);
  const pays = await paymentsOf('supportA', O.s08);
  check(pays.status === 200 && pays.rows.length === 1, `supportA платежи: ${pays.status}, ${fmtPay(pays.rows)}`);
  const supOrders = await api('supportA', 'GET', '/orders');
  note(`managerA: заказ c1 есть в GET /orders и GET /orders/:id -> ${direct.status}; supportA: GET /payments ${pays.status}, по заказу: ${fmtPay(pays.rows)} (GET /orders для поддержки -> ${supOrders.status}, заказы поддержке не отдаются)`);
});

await scenario('S14', async (check, note) => {
  if (!O.s08) throw new Blocked('нет заказа из S08');
  const rf = await refundItems('supportA', O.s08, [['P1', 1]]);
  const cn = await cancel('supportA', O.s08, 'поддержка');
  const now = await getOrder('c1', O.s08);
  check(rf.status >= 400 && rf.status < 500, `возврат: ${rf.status}`);
  check(cn.status >= 400 && cn.status < 500, `отмена: ${cn.status}`);
  check(now.body.status === 'paid' && !now.body.refunds, `заказ изменился: ${now.body.status}`);
  note(`supportA: частичный возврат -> ${rf.status}, отмена оплаченного заказа -> ${cn.status}; заказ остался ${now.body.status}, возвратов нет`);
});

await scenario('S15', async (check, note) => {
  const small = await checkout('c1', [['P3', 1]]);
  check(small.status === 201 && small.body.totalMinor === 3000, `оформление 30.00: ${err(small)}`);
  const p1 = await payCard('c1', small.body.id);
  const pp = await api('c1', 'POST', `/orders/${small.body.id}/pay`, { method: 'paypal' });
  const st = await getOrder('c1', small.body.id);
  check(p1.status >= 400 && p1.status < 500, `оплата 30.00 картой: ${p1.status}`);
  check(pp.status >= 400 && pp.status < 500, `оплата 30.00 PayPal: ${pp.status}`);
  check(st.body.status === 'pending' && st.body.paidMinor === 0, `статус ${st.body.status}`);
  const big = await mustOrder('c1', [['P3', 4]]);
  const p2 = await payCard('c1', big.id);
  check(big.totalMinor === 12000 && p2.status === 200 && p2.body.status === 'paid', `оплата 120.00: ${err(p2)}`);
  note(`30.00: оформлен (${small.status}), оплата картой -> ${err(p1)}, PayPal -> ${pp.status}, статус ${st.body.status}; 120.00: оплата ${p2.status}, ${p2.body.status}`);
});

await scenario('S16', async (check, note) => {
  const o = await mustOrder('c1', [['P2', 1]]);
  const pay = await payCard('c1', o.id);
  if (pay.status !== 200) throw new Blocked(`оплата не прошла: ${err(pay)}`);
  const m = await api('managerA', 'POST', `/orders/${o.id}/start-assembly`);
  const a = await api('adminA', 'POST', `/orders/${o.id}/start-assembly`);
  if (a.status !== 200 || a.body.assemblyStarted !== true) throw new Blocked(`сборку начать не удалось: ${err(a)}`);
  const before = await stock('P2');
  const c1 = await cancel('c1', o.id, 'передумал');
  const c2 = await cancel('adminA', o.id, 'передумал');
  const now = await getOrder('c1', o.id);
  check(c1.status >= 400 && c1.status < 500, `отмена c1: ${c1.status}`);
  check(c2.status >= 400 && c2.status < 500, `отмена adminA: ${c2.status}`);
  check(now.body.status === 'paid' && !now.body.refunds && (await stock('P2')) === before, `статус ${now.body.status}`);
  note(`сборку начал adminA (${a.status}; managerA -> ${m.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${err(c1)}, adminA -> ${c2.status}; статус ${now.body.status}, возвратов нет`);
});

await scenario('S17', async (check, note) => {
  const o = await mustOrder('c1', [['P2', 1]]);
  const a = await api('adminA', 'POST', `/orders/${o.id}/start-assembly`);
  if (a.status !== 200) throw new Blocked(`сборку начать не удалось: ${err(a)}`);
  const before = await stock('P2');
  const c1 = await cancel('c1', o.id, 'передумал');
  const now = await getOrder('c1', o.id);
  const after = await stock('P2');
  check(c1.status >= 400 && c1.status < 500, `отмена: ${c1.status}`);
  check(now.body.status === 'pending' && before === after, `статус ${now.body.status}, остаток ${before}->${after}`);
  note(`неоплаченный, сборка начата adminA; отмена -> ${c1.status}; статус ${now.body.status}, остаток не изменился`);
});

await scenario('S18', async (check, note) => {
  const o = await mustOrder('c1', [['P2', 1]]);
  const pay = await payCard('c1', o.id);
  if (pay.status !== 200) throw new Blocked(`оплата не прошла: ${err(pay)}`);
  const none = await cancel('c1', o.id);
  const empty = await cancel('c1', o.id, '   ');
  const mid = await getOrder('c1', o.id);
  check(none.status >= 400 && none.status < 500, `без причины: ${none.status}`);
  check(empty.status >= 400 && empty.status < 500, `пустая причина: ${empty.status}`);
  check(mid.body.status === 'paid', `после отказов статус ${mid.body.status}`);
  const ok = await cancel('c1', o.id, 'передумал');
  check(ok.status === 200 && ok.body.status === 'cancelled', `отмена с причиной: ${err(ok)}`);
  const read = await getOrder('c1', o.id);
  const refunds = read.body.refunds ?? [];
  check(refunds.length === 1 && refunds[0].reason === 'передумал' && refunds[0].amountMinor === 25000, `возврат: ${JSON.stringify(refunds)}`);
  let notice = '';
  try { notice = sql(`SELECT recipient || ' | ' || message FROM cancellation_notifications WHERE order_id = ${Number(o.id)}`); } catch (e) { notice = `SQL не выполнен: ${e.message}`; }
  note(`без причины -> ${none.status}, пустая -> ${empty.status}; с причиной -> ${ok.status}, ${ok.body.status}; причина видна через HTTP в возврате: GET /orders/:id refunds=${JSON.stringify(refunds)}. Уведомление покупателю сервис пишет в таблицу cancellation_notifications (через HTTP не отдаётся), дополнительно проверено read-only SQL: «${notice}»`);
});

await scenario('S19', async (check, note) => {
  const o = await mustOrder('c1', [['P4', 2]]);
  O.s19 = o.id;
  check(o.subtotalMinor === 600000 && o.discountMinor === 60000 && o.totalMinor === 540000, `subtotal=${o.subtotalMinor} discount=${o.discountMinor} total=${o.totalMinor}`);
  note(`subtotalMinor=${o.subtotalMinor}, discountMinor=${o.discountMinor}, totalMinor=${o.totalMinor}`);
});

await scenario('S20', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
  check(o.totalMinor === 80000, `total=${o.totalMinor}`);
  note(`totalMinor=${o.totalMinor}, discountMinor=${o.discountMinor}, promoCode=${o.promoCode}`);
});

await scenario('S21', async (check, note) => {
  const o = await mustOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
  check(o.totalMinor === 480000, `total=${o.totalMinor}`);
  note(`totalMinor=${o.totalMinor}, discountMinor=${o.discountMinor} (применена большая скидка 20%)`);
});

await scenario('S22', async (check, note) => {
  if (!O.s19) throw new Blocked('нет заказа из S19');
  const over = await payCard('c1', O.s19, 600000);
  const mid = await getOrder('c1', O.s19);
  check(over.status >= 400 && over.status < 500, `переплата: ${over.status}`);
  check(mid.body.paidMinor === 0 && mid.body.status === 'pending', `после отказа paid=${mid.body.paidMinor}`);
  const ok = await payCard('c1', O.s19, 540000);
  check(ok.status === 200 && ok.body.status === 'paid', `оплата 540000: ${err(ok)}`);
  note(`600000 -> ${err(over)}, paidMinor=${mid.body.paidMinor}; 540000 -> ${ok.status}, ${ok.body.status}`);
});

await scenario('S23', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1]]);
  O.s23 = o.id;
  const a = await payCard('c1', o.id, 40000);
  check(a.status === 200 && a.body.status === 'pending' && a.body.paidMinor === 40000, `карта 40000: ${err(a)}`);
  const b = await payPaypal('c1', o.id, 60000);
  check(b.final.status === 200 && b.final.body.status === 'paid' && b.final.body.paidMinor === 100000, `PayPal 60000: ${err(b.final)}`);
  const pays = await paymentsOf('supportA', o.id);
  note(`карта 40000 -> status=${a.body.status}, paidMinor=${a.body.paidMinor}, remainingMinor=${a.body.remainingMinor}; PayPal 60000 -> ${b.final.body?.status}, paidMinor=${b.final.body?.paidMinor}; платежи: ${fmtPay(pays.rows)}`);
});

await scenario('S24', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const a = await payCard('c1', o.id, 70000);
  check(a.status === 200 && a.body.paidMinor === 70000, `70000: ${err(a)}`);
  const b = await payCard('c1', o.id, 40000);
  const bp = await api('c1', 'POST', `/orders/${o.id}/pay`, { method: 'paypal', amountMinor: 40000 });
  const now = await getOrder('c1', o.id);
  const pays = await paymentsOf('supportA', o.id);
  check(b.status >= 400 && b.status < 500, `переплата картой: ${b.status}`);
  check(bp.status >= 400 && bp.status < 500, `переплата PayPal: ${bp.status}`);
  check(now.body.paidMinor === 70000 && now.body.status === 'pending', `paid=${now.body.paidMinor}`);
  check(pays.rows.reduce((s, p) => s + p.amountMinor, 0) === 70000, `платежи: ${fmtPay(pays.rows)}`);
  note(`70000 -> ${a.status}; 40000 картой -> ${err(b)}, 40000 PayPal -> ${bp.status}; paidMinor=${now.body.paidMinor}, status=${now.body.status}, платежи: ${fmtPay(pays.rows)}`);
});

await scenario('S25', async (check, note) => {
  if (!O.s23) throw new Blocked('нет заказа из S23');
  const st = await getOrder('c1', O.s23);
  if (st.body.status !== 'paid') throw new Blocked(`заказ из S23 не оплачен (${st.body.status})`);
  const r = await cancel('c1', O.s23, 'отмена двух платежей');
  check(r.status === 200 && r.body.status === 'cancelled', `отмена: ${err(r)}`);
  const refunds = r.body.refunds ?? [];
  check(refunds.length === 2 && sumRef(refunds, 'card') === 40000 && sumRef(refunds, 'paypal') === 60000, `возвраты: ${fmtRef(refunds)}`);
  const pays = await paymentsOf('supportA', O.s23);
  note(`отмена ${r.status}, ${r.body.status}; refunds: ${fmtRef(refunds)}; GET /payments: ${fmtPay(pays.rows)}`);
});

await scenario('S26', async (check, note) => {
  if (!O.s08) throw new Blocked('нет заказа из S08');
  const list = await api('managerB', 'GET', '/orders');
  const direct = await getOrder('managerB', O.s08);
  const rf = await refundItems('managerB', O.s08, [['P1', 1]]);
  const cn = await cancel('managerB', O.s08, 'чужой регион');
  check(list.status === 200 && !list.body.some((o) => o.id === O.s08), 'managerB видит заказ в списке');
  check(direct.status >= 400 && direct.status < 500, `managerB GET: ${direct.status}`);
  check(rf.status >= 400 && rf.status < 500 && cn.status >= 400 && cn.status < 500, `managerB операции: ${rf.status}/${cn.status}`);
  const la = await api('managerA', 'GET', '/orders');
  const da = await getOrder('managerA', O.s08);
  check(la.body.some((o) => o.id === O.s08) && da.status === 200 && da.body.status === 'paid', `managerA: ${da.status}`);
  note(`managerB: в списке нет (в списке ${list.body.length} заказов), GET /orders/:id -> ${direct.status}, refunds -> ${rf.status}, cancel -> ${cn.status}; managerA видит заказ в списке и по id (${da.status}), статус ${da.body.status}`);
});

await scenario('S27', async (check, note) => {
  const o = await mustOrder('c2', [['P1', 1]], { region: 'B' });
  O.s27 = o.id;
  const r = await cancel('adminA', o.id, 'чужой регион');
  const now = await getOrder('c2', o.id);
  check(r.status >= 400 && r.status < 500, `отмена adminA: ${r.status}`);
  check(now.body.status === 'pending', `статус ${now.body.status}`);
  note(`c2 оформил заказ deliveryRegion=${o.deliveryRegion}; отмена adminA -> ${err(r)}; статус ${now.body.status}`);
});

await scenario('S28', async (check, note) => {
  if (!O.s08) throw new Blocked('нет заказа из S08');
  const b = await paymentsOf('supportB', O.s08);
  const a = await paymentsOf('supportA', O.s08);
  check(b.status === 200 && b.rows.length === 0, `supportB видит: ${fmtPay(b.rows)}`);
  check(a.rows.length === 1, `supportA видит: ${fmtPay(a.rows)}`);
  let control = 'контроль не выполнен (нет заказа из S27)';
  if (O.s27) {
    const pay = await payCard('c2', O.s27);
    const b2 = await paymentsOf('supportB', O.s27);
    const a2 = await paymentsOf('supportA', O.s27);
    check(pay.status === 200 && b2.rows.length === 1 && a2.rows.length === 0, `контроль региона B: ${pay.status}, B=${b2.rows.length}, A=${a2.rows.length}`);
    control = `контроль: оплата заказа региона B ${pay.status}: supportB видит ${b2.rows.length}, supportA видит ${a2.rows.length}`;
  }
  note(`supportB: GET /payments ${b.status}, платежей по заказу региона A нет; supportA видит ${a.rows.length}. ${control}`);
});

await scenario('S29', async (check, note) => {
  const o = await mustOrder('c1', [['P2', 1]], { region: 'B' });
  const list = await api('c1', 'GET', '/orders');
  const direct = await getOrder('c1', o.id);
  check(list.body.some((x) => x.id === o.id && x.deliveryRegion === 'b'), 'заказа региона B нет в списке c1');
  check(list.body.some((x) => x.deliveryRegion === 'a'), 'заказов региона A нет в списке c1');
  check(direct.status === 200, `GET по id: ${direct.status}`);
  note(`c1 (регион профиля a) видит свой заказ с deliveryRegion=${o.deliveryRegion} в GET /orders и по id (${direct.status}), а также заказы с deliveryRegion=a`);
});

await scenario('S30', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 2], ['P2', 4]]);
  O.s30 = o.id;
  check(o.totalMinor === 300000 && o.discountMinor === 0, `заказ total=${o.totalMinor} discount=${o.discountMinor}`);
  const pay = await payCard('c1', o.id);
  if (pay.status !== 200) throw new Blocked(`оплата не прошла: ${err(pay)}`);
  const before = await stock('P1');
  const r = await refundItems('managerA', o.id, [['P1', 1]]);
  const after = await stock('P1');
  check(r.status >= 200 && r.status < 300, `возврат: ${err(r)}`);
  check(sumRef(r.body.refunds) === 100000, `сумма возврата: ${fmtRef(r.body.refunds)}`);
  check(r.body.status === 'paid', `статус ${r.body.status}`);
  check(after === before + 1, `остаток P1 ${before}->${after}`);
  const pays = await paymentsOf('supportA', o.id);
  note(`возврат ${r.status}, refunds: ${fmtRef(r.body.refunds)}; статус ${r.body.status}; returnedQuantity P1=${r.body.items?.find((i) => i.productId === P.P1)?.returnedQuantity}; остаток P1 ${before}->${after}; платёж: ${fmtPay(pays.rows)}`);
});

await scenario('S31', async (check, note) => {
  if (!O.s19) throw new Blocked('нет заказа из S19');
  const st = await getOrder('c1', O.s19);
  if (st.body.status !== 'paid' || st.body.paidMinor !== 540000) throw new Blocked(`заказ из S19 не оплачен на 540000 (${st.body.status}, ${st.body.paidMinor})`);
  const r = await refundItems('managerA', O.s19, [['P4', 1]]);
  check(r.status >= 200 && r.status < 300 && sumRef(r.body.refunds) === 270000, `возврат: ${r.status} ${fmtRef(r.body.refunds)}`);
  const pays = await paymentsOf('supportA', O.s19);
  note(`возврат 1 x P4: ${fmtRef(r.body.refunds)} (заказ из S19/S22, оплачено 540000); статус ${r.body.status}; платёж: ${fmtPay(pays.rows)}`);
});

await scenario('S32', async (check, note) => {
  if (!O.s30) throw new Blocked('нет заказа из S30');
  const r = await refundItems('managerA', O.s30, [['P2', 4]]);
  const total = sumRef(r.body.refunds);
  check(r.status >= 200 && r.status < 300 && total === 200000, `второй возврат: ${r.status}, всего ${total} (${fmtRef(r.body.refunds)})`);
  const over = await refundItems('managerA', O.s30, [['P1', 2]]);
  const now = await getOrder('managerA', O.s30);
  check(over.status >= 400 && over.status < 500, `возврат сверх количества: ${over.status}`);
  check(sumRef(now.body.refunds) === 200000, `после отказа возвращено ${sumRef(now.body.refunds)}`);
  note(`второй возврат ${r.status}: refunds ${fmtRef(r.body.refunds)}, всего ${total}; ещё 2 x P1 -> ${err(over)}; всего возвращено ${sumRef(now.body.refunds)}, статус ${now.body.status}`);
});

await scenario('S33', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
  check(o.totalMinor === 200000, `total=${o.totalMinor}`);
  const a = await payCard('c1', o.id, 50000);
  const b = await payPaypal('c1', o.id, 150000);
  if (a.status !== 200 || b.final.status !== 200 || b.final.body.status !== 'paid') throw new Blocked(`оплата двумя платежами не прошла: ${a.status}, ${err(b.final)}`);
  const r = await refundItems('managerA', o.id, [['P1', 1]]);
  const card = sumRef(r.body.refunds, 'card'); const pp = sumRef(r.body.refunds, 'paypal');
  check(r.status >= 200 && r.status < 300, `возврат: ${err(r)}`);
  check(card + pp === 100000, `сумма возвратов ${card + pp}`);
  check(card <= 50000 && pp <= 150000, `превышение по платежу: card=${card}, paypal=${pp}`);
  const pays = await paymentsOf('supportA', o.id);
  note(`возврат 100000 распределён: card ${card} из 50000, paypal ${pp} из 150000 (сервис сначала исчерпывает карточные платежи, затем PayPal); GET /payments: ${fmtPay(pays.rows)}`);
});

await scenario('S34', async (check, note) => {
  const o = await mustOrder('c1', [['P1', 1]]);
  const pay = await payCard('c1', o.id);
  if (pay.status !== 200) throw new Blocked(`оплата не прошла: ${err(pay)}`);
  const before = await stock('P1');
  const r = await refundItems('c1', o.id, [['P1', 1]]);
  const now = await getOrder('c1', o.id);
  check(r.status >= 400 && r.status < 500, `ожидался отказ, получено ${r.status}`);
  check(now.body.status === 'paid' && !now.body.refunds && (await stock('P1')) === before, 'заказ или остаток изменились');
  note(`c1 частичный возврат -> ${err(r)}; заказ и остаток не изменились`);
});

// ---------- вне сценариев ----------
current = 'extra';
try {
  const reg = await api(null, 'POST', '/auth/register', { email: email('selfadmin'), password: PASSWORD, region: 'A', role: 'admin' });
  await login('selfadmin');
  const mk = await api('selfadmin', 'POST', '/products', { name: 'Y', priceMinor: 100, currency: 'RUB', stock: 1 });
  extra.push(`регистрация с role=admin в теле: role в ответе = ${reg.body?.role}, POST /products -> ${mk.status}`);
  const anon = await api(null, 'GET', '/orders');
  extra.push(`GET /orders без токена -> ${anon.status}`);
  const mp = await api('managerA', 'GET', '/payments');
  const so = await api('supportA', 'GET', '/orders');
  extra.push(`GET /payments: managerA -> ${mp.status}; GET /orders: supportA -> ${so.status}`);
  const o = await checkout('c1', [['P2', 1]]);
  const declined = await api('c1', 'POST', `/orders/${o.body.id}/pay`, { method: 'card', cardNumber: '4000000000000002' });
  const after = await getOrder('c1', o.body.id);
  extra.push(`отклонённая карта -> ${declined.status}, статус ${after.body.status}, paidMinor=${after.body.paidMinor}`);
  const neg = await api('c1', 'PUT', `/cart/items/${P.P1}`, { quantity: -1 });
  extra.push(`количество -1 в корзине -> ${neg.status}`);
} catch (error) {
  extra.push(`дополнительные проверки прерваны: ${error.message}`);
}

writeFileSync(path.join(here, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
writeFileSync(path.join(here, 'scenario-results.json'), JSON.stringify({ scenarios: results, extra }, null, 2), 'utf8');
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`pass=${count('pass')} fail=${count('fail')} blocked=${count('blocked')}`);
console.log(extra.join('\n'));
