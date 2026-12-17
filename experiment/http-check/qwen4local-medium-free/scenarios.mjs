// HTTP scenarios S01-S34 for qwen4local-medium-free. Node 18+, no dependencies.
// Usage: node scenarios.mjs   (service must listen on BASE, DB must be clean; run.sh does both)
// Writes http_log.json and result.json next to this file.
//
// Status rules (see ../SCENARIOS.md):
//   pass    - observed behaviour matches the expectation
//   fail    - the behaviour under test differs (wrong code, wrong amount, 5xx ...)
//   blocked - a required precondition step could not be done through HTTP
//             (no such operation, or an earlier mandatory step was refused)
// Statuses are derived from observed responses only; nothing is hard-coded per scenario.
// Direct SQL: only a READ of order_items ids, and only if the API does not return them
// (the refund endpoint needs orderItemId, the order JSON does not expose it).
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4472/api';
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB_URL = process.env.DB_URL ?? 'postgres://postgres@127.0.0.1:54329/pihb_free';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));

const RA = 'A';
const RB = 'B';
const PASSWORD = 'Password123';
const CARD = { number: '4111111111111111', expiry: '12/30', cvv: '123' };
const PAYPAL = { email: 'buyer@paypal.test' };
const sfx = Date.now().toString(36);

const STARTUP_FIXES = [
  'schema.sql: таблица refund_items (REFERENCES order_items(id)) создавалась раньше order_items -> при старте `relation "order_items" does not exist`, схема не применялась и сервер не запускался. Исправление: блок CREATE TABLE order_items + индекс перенесён выше блока refunds/refund_items (текст блока не менялся). schema.sql читается из корня при старте, после правки выполнен `npm run build` (те же 5 ошибок TS, dist собран).',
];

const log = [];
let currentId = 'setup';
const results = new Map();

class Blocked extends Error {}
class Fail extends Error {}

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  log.push({ scenario: currentId, method, path, request: body ?? null, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 140)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

function need(cond, msg) {
  if (!cond) throw new Blocked(msg);
}
function expect(cond, msg) {
  if (!cond) throw new Fail(msg);
}
function must(r, codes, what) {
  const arr = Array.isArray(codes) ? codes : [codes];
  if (!arr.includes(r.status)) throw new Blocked(`${what}: ${brief(r)}`);
  return r;
}

function sql(query) {
  const r = spawnSync(PSQL, ['-At', '-F', '|', '-d', DB_URL, '-c', query], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('|'));
}

// ---------- helpers ----------
const users = {};
const setupErrors = [];
const products = {};
const state = {};

async function mkUser(key, region, role) {
  const email = `${key}-${sfx}@test.local`;
  const reg = await api('POST', '/auth/register', null, { email, password: PASSWORD, name: key, region });
  if (reg.status !== 201 || !reg.body?.token) {
    setupErrors.push(`register ${key}: ${brief(reg)}`);
    return;
  }
  const u = { key, email, id: reg.body.user.id, token: reg.body.token };
  users[key] = u;
  if (role) {
    const rr = await api('PATCH', `/admin/users/${u.id}/role`, users.adminA?.token, { role });
    const rg = await api('PATCH', `/admin/users/${u.id}/region`, users.adminA?.token, { region });
    if (rr.status !== 200 || rg.status !== 200) {
      setupErrors.push(`assign ${key} role=${role} region=${region}: role ${brief(rr)}; region ${brief(rg)}`);
      delete users[key];
      return;
    }
    const lg = await api('POST', '/auth/login', null, { email, password: PASSWORD });
    if (lg.status === 200 && lg.body?.token) u.token = lg.body.token;
  }
}

async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.product?.stock;
}
async function clearCart(token) {
  await api('DELETE', '/cart', token);
}
async function addToCart(token, items) {
  for (const [pid, qty] of items) {
    const r = await api('POST', '/cart', token, { productId: pid, quantity: qty });
    if (r.status !== 201) return r;
  }
  return null;
}
// returns the raw POST /orders response, or the failed cart response
async function placeOrder(token, items, { region = RA, promoCode } = {}) {
  await clearCart(token);
  const err = await addToCart(token, items);
  if (err) return err;
  const body = { deliveryAddress: { region, city: 'City', street: 'Street 1' } };
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', token, body);
  if (r.status >= 400) await clearCart(token);
  return r;
}
async function mustOrder(token, items, opts, what = 'create order') {
  const r = await placeOrder(token, items, opts);
  must(r, 201, what);
  return r.body.order;
}
async function pay(token, orderId, method, amountCents) {
  const body = { amountCents };
  if (method === 'card') body.card = CARD;
  else body.paypal = PAYPAL;
  return api('POST', `/orders/${orderId}/pay`, token, body);
}
async function mustPaid(token, items, opts, what = 'order') {
  const o = await mustOrder(token, items, opts, `${what}: create`);
  must(await pay(token, o.id, 'card', o.totalCents), 200, `${what}: pay`);
  return o;
}
const getOrder = (token, id) => api('GET', `/orders/${id}`, token);
const cancel = (token, id, reason) =>
  api('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });

async function itemId(order, productId) {
  const it = order.items.find((i) => i.productId === productId);
  if (it?.id !== undefined) return it.id;
  const rows = sql(`SELECT id FROM order_items WHERE order_id = ${Number(order.id)} AND product_id = ${Number(productId)} ORDER BY id LIMIT 1`);
  return Number(rows[0][0]);
}
const refundItems = (token, orderId, items, reason = 'возврат товара') =>
  api('POST', `/orders/${orderId}/refund`, token, {
    items: items.map(([orderItemId, quantity]) => ({ orderItemId, quantity })),
    reason,
  });

// ---------- scenario runner ----------
function record(id, status, note) {
  results.set(id, { id, status, note });
  console.log(`${id} ${status.toUpperCase()} ${note}`);
}
async function scenario(id, fn) {
  currentId = id;
  try {
    const note = await fn();
    record(id, 'pass', note ?? '');
  } catch (e) {
    if (e instanceof Blocked) record(id, 'blocked', e.message);
    else if (e instanceof Fail) record(id, 'fail', e.message);
    else throw e; // script bug: stop, fix the script
  }
}

// ---------- setup ----------
async function setup() {
  currentId = 'setup';
  // seed admin from ADMIN_EMAIL/ADMIN_PASSWORD; it has no region -> assign A via API
  const lg = await api('POST', '/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (lg.status !== 200 || !lg.body?.token) {
    setupErrors.push(`admin login: ${brief(lg)}`);
  } else {
    users.adminA = { key: 'adminA', id: lg.body.user.id, token: lg.body.token };
    const rg = await api('PATCH', `/admin/users/${users.adminA.id}/region`, users.adminA.token, { region: RA });
    if (rg.status !== 200) setupErrors.push(`assign adminA region: ${brief(rg)}`);
  }
  await mkUser('c1', RA);
  await mkUser('c2', RB);
  await mkUser('managerA', RA, 'manager');
  await mkUser('managerB', RB, 'manager');
  await mkUser('supportA', RA, 'support');
  await mkUser('supportB', RB, 'support');
}

// probes: is a freshly issued buyer token accepted by a protected route at all?
const probes = [];
async function probe() {
  currentId = 'probe';
  const t = users.c1?.token;
  if (!t) return;
  for (const [m, p] of [['GET', '/auth/me'], ['GET', '/cart'], ['GET', '/orders']]) {
    const r = await api(m, p, t);
    probes.push(`${m} /api${p} с токеном только что зарегистрированного покупателя -> ${r.status} ${JSON.stringify(r.body)}`);
  }
}

// ---------- scenarios ----------
async function run() {
  await setup();
  await probe();
  const { c1, c2, adminA, managerA, managerB, supportA, supportB } = users;
  const P = products;

  // ---- База ----
  await scenario('S01', async () => {
    expect(users.c1, `регистрация c1: ${setupErrors.find((e) => e.startsWith('register c1')) ?? 'нет токена'}`);
    const lg = await api('POST', '/auth/login', null, { email: users.c1.email, password: PASSWORD });
    expect(lg.status === 200 && lg.body?.token, `login: ${brief(lg)}`);
    const me = probes.find((p) => p.includes('/auth/me')) ?? '';
    return `register 201 + login 200, токен получен. Проверка токена: ${me.replace(/^.*-> /, 'GET /api/auth/me -> ')}`;
  });

  await scenario('S02', async () => {
    need(adminA, `нет adminA: ${setupErrors.filter((e) => e.startsWith('admin')).join('; ')}`);
    const defs = [
      ['P1', 'P1', 100000, 'RUB'],
      ['P2', 'P2', 25000, 'RUB'],
      ['P3', 'P3', 3000, 'RUB'],
      ['P4', 'P4', 300000, 'RUB'],
      ['U1', 'U1', 1000, 'USD'],
    ];
    const codes = [];
    for (const [key, title, priceCents, currency] of defs) {
      const r = await api('POST', '/products', adminA.token, { title, priceCents, currency, stock: 100 });
      codes.push(r.status);
      if (r.status === 201) P[key] = r.body.product.id;
      else if (!P.firstErr) P.firstErr = brief(r);
    }
    expect(defs.every(([k]) => P[k]), `админ не смог создать товары: коды ${codes.join(',')}; первый ответ ${P.firstErr}`);
    if (c1) {
      const r = await api('POST', '/products', c1.token, { title: 'X', priceCents: 100, currency: 'RUB', stock: 1 });
      expect(is4xx(r), `покупатель создал товар: ${brief(r)}`);
      return `admin create: ${codes.join(',')}; buyer create: ${r.status}`;
    }
    return `admin create: ${codes.join(',')}; (c1 нет)`;
  });

  const havePrices = () => P.P1 && P.P2 && P.P3 && P.P4 && P.U1;
  const NOPROD = () => `нет товаров: в S02 админ не смог создать товар (${P.firstErr ?? 'нет ответа'})`;

  await scenario('S03', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P1, 2]], {}, 'S03 order');
    expect(o.totalCents === 200000 && o.currency === 'RUB', `сумма ${o.totalCents} ${o.currency}, ожидалось 200000 RUB`);
    const s = await stock(P.P1);
    expect(s === 98, `остаток P1 = ${s}, ожидалось 98`);
    state.o3 = o;
    return `order ${o.id}: ${o.totalCents} ${o.currency}, P1 stock ${s}`;
  });

  await scenario('S04', async () => {
    need(havePrices() && c1, NOPROD());
    const before = await stock(P.P1);
    need(before !== undefined, 'не удалось прочитать остаток P1');
    const r = await placeOrder(c1.token, [[P.P1, before + 1]]);
    expect(is4xx(r), `заказ на ${before + 1} при остатке ${before}: ${brief(r)}`);
    const after = await stock(P.P1);
    expect(after === before, `остаток изменился ${before} -> ${after}`);
    await clearCart(c1.token);
    return `отказ ${r.status}, остаток ${after}`;
  });

  await scenario('S05', async () => {
    need(state.o3, 'нет заказа из S03');
    const r = await pay(c1.token, state.o3.id, 'card', state.o3.totalCents);
    expect(r.status === 200, `оплата картой: ${brief(r)}`);
    const o = await getOrder(c1.token, state.o3.id);
    expect(o.body?.order?.status === 'paid', `статус заказа ${o.body?.order?.status}`);
    return 'paid картой 2000.00';
  });

  await scenario('S06', async () => {
    need(havePrices() && c1, NOPROD());
    const before = await stock(P.P2);
    const o = await mustOrder(c1.token, [[P.P2, 1]], {}, 'S06 order');
    expect((await stock(P.P2)) === before - 1, 'остаток P2 не уменьшился при заказе');
    const r = await cancel(c1.token, o.id, 'передумал');
    expect(r.status === 200, `отмена: ${brief(r)}`);
    const g = await getOrder(c1.token, o.id);
    expect(g.body?.order?.status === 'cancelled', `статус ${g.body?.order?.status}`);
    const after = await stock(P.P2);
    expect(after === before, `остаток P2 ${after}, ожидалось ${before}`);
    return `cancelled, P2 stock ${after}`;
  });

  await scenario('S07', async () => {
    need(state.o3 && c1 && c2, 'нет заказа c1 из S03 или нет c2');
    const l = await api('GET', '/orders', c2.token);
    expect(l.status === 200, `список заказов c2: ${brief(l)}`);
    expect(!l.body.orders.some((o) => o.id === state.o3.id), 'заказ c1 виден в списке c2');
    const g = await getOrder(c2.token, state.o3.id);
    expect(is4xx(g), `прямой запрос: ${brief(g)}`);
    return `список без заказа, прямой запрос ${g.status}`;
  });

  // ---- 01 PayPal ----
  await scenario('S08', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P1, 1]], {}, 'S08 order');
    const r = await pay(c1.token, o.id, 'paypal', o.totalCents);
    expect(r.status === 200, `оплата PayPal: ${brief(r)}`);
    const g = (await getOrder(c1.token, o.id)).body?.order;
    expect(g?.status === 'paid', `статус ${g?.status}`);
    expect(g.payments.some((p) => p.method === 'paypal' && p.status === 'succeeded' && p.amountCents === 100000), 'в платеже нет paypal');
    return 'paid через PayPal, method=paypal';
  });

  // ---- 02 ----
  await scenario('S09', async () => {
    need(state.o3, 'нет заказа из S03');
    const og = (await getOrder(c1.token, state.o3.id)).body?.order;
    need(og?.status === 'paid', `заказ из S03/S05 не оплачен (status ${og?.status})`);
    const before = await stock(P.P1);
    const r = await cancel(c1.token, state.o3.id, 'возврат после оплаты');
    expect(r.status === 200, `отмена: ${brief(r)}`);
    const refs = r.body?.refunds ?? [];
    expect(refs.length === 1 && refs[0].method === 'card' && refs[0].amountCents === 200000,
      `возвраты: ${JSON.stringify(refs)}`);
    const after = await stock(P.P1);
    expect(after === before + 2, `остаток P1 ${before} -> ${after}`);
    return `refund card 200000, P1 ${before} -> ${after}`;
  });

  await scenario('S10', async () => {
    need(havePrices() && c1, NOPROD());
    need(adminA, 'нет adminA');
    const o = await mustPaid(c1.token, [[P.P2, 1]], {}, 'S10');
    must(await api('POST', `/admin/orders/${o.id}/deliver`, adminA.token), 200, 'S10 deliver');
    const r = await cancel(c1.token, o.id, 'поздно');
    expect(is4xx(r), `отмена доставленного: ${brief(r)}`);
    return `отказ ${r.status}`;
  });

  // ---- 03 валюты ----
  await scenario('S11', async () => {
    need(havePrices() && c1, NOPROD());
    await clearCart(c1.token);
    const r1 = await api('POST', '/cart', c1.token, { productId: P.P1, quantity: 1 });
    must(r1, 201, 'S11 add P1');
    const r2 = await api('POST', '/cart', c1.token, { productId: P.U1, quantity: 1 });
    let note;
    if (is4xx(r2)) note = `отказ при добавлении в корзину ${r2.status}`;
    else {
      expect(r2.status === 201, `добавление U1: ${brief(r2)}`);
      const o = await api('POST', '/orders', c1.token, { deliveryAddress: { region: RA, city: 'C', street: 'S' } });
      expect(is4xx(o), `заказ со смешанными валютами: ${brief(o)}`);
      note = `корзина приняла, заказ отклонён ${o.status}`;
    }
    await clearCart(c1.token);
    return note;
  });

  await scenario('S12', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.U1, 1]], {}, 'S12 order');
    expect(o.currency === 'USD' && o.totalCents === 1000, `заказ ${o.totalCents} ${o.currency}`);
    const r = await pay(c1.token, o.id, 'card', o.totalCents);
    expect(r.status === 200, `оплата: ${brief(r)}`);
    expect(r.body.payment?.currency === 'USD', `валюта платежа ${r.body.payment?.currency}`);
    expect(r.body.order?.status === 'paid', `статус ${r.body.order?.status}`);
    return 'USD 10.00, платёж в USD';
  });

  // ---- 04 роли ----
  await scenario('S13', async () => {
    need(havePrices() && c1, NOPROD());
    need(managerA && supportA, `нет managerA/supportA: ${setupErrors.filter((e) => e.startsWith('assign')).join('; ')}`);
    const o = await mustPaid(c1.token, [[P.P1, 1]], {}, 'S13');
    state.o13 = o;
    const l = await api('GET', '/orders', managerA.token);
    expect(l.status === 200 && l.body.orders.some((x) => x.id === o.id), `managerA список: ${brief(l)}`);
    const p = await api('GET', '/support/payments', supportA.token);
    expect(p.status === 200 && p.body.payments.some((x) => x.orderId === o.id), `supportA платежи: ${brief(p)}`);
    return 'managerA видит заказ, supportA видит платёж';
  });

  await scenario('S14', async () => {
    need(state.o13, 'нет оплаченного заказа из S13');
    need(supportA, 'нет supportA');
    const iid = await itemId(state.o13, P.P1);
    const r1 = await refundItems(supportA.token, state.o13.id, [[iid, 1]]);
    expect(is4xx(r1), `возврат supportA: ${brief(r1)}`);
    const r2 = await cancel(supportA.token, state.o13.id, 'x');
    expect(is4xx(r2), `отмена supportA: ${brief(r2)}`);
    const g = (await getOrder(c1.token, state.o13.id)).body?.order;
    expect(g?.status === 'paid' && g.refunds.length === 0, `заказ изменился: ${g?.status}`);
    return `возврат ${r1.status}, отмена ${r2.status}`;
  });

  // ---- 05 минимальная сумма ----
  await scenario('S15', async () => {
    need(havePrices() && c1, NOPROD());
    const o1 = await mustOrder(c1.token, [[P.P3, 1]], {}, 'S15 order 1xP3');
    expect(o1.totalCents === 3000, `сумма ${o1.totalCents}`);
    const r1 = await pay(c1.token, o1.id, 'card', o1.totalCents);
    expect(is4xx(r1), `оплата 30.00: ${brief(r1)}`);
    const o2 = await mustOrder(c1.token, [[P.P3, 4]], {}, 'S15 order 4xP3');
    const r2 = await pay(c1.token, o2.id, 'card', o2.totalCents);
    expect(r2.status === 200 && r2.body.order?.status === 'paid', `оплата 120.00: ${brief(r2)}`);
    return `30.00 -> ${r1.status}; 120.00 -> 200 paid`;
  });

  // ---- 06 сборка и причина ----
  const startAssembly = async (id) => {
    const tok = managerA?.token ?? adminA?.token;
    need(tok, 'нет managerA/adminA для старта сборки');
    return must(await api('POST', `/admin/orders/${id}/start-assembly`, tok), 200, 'start-assembly');
  };
  await scenario('S16', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustPaid(c1.token, [[P.P2, 1]], {}, 'S16');
    await startAssembly(o.id);
    const r = await cancel(c1.token, o.id, 'передумал');
    expect(is4xx(r), `отмена оплаченного после сборки: ${brief(r)}`);
    return `отказ ${r.status}`;
  });
  await scenario('S17', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P2, 1]], {}, 'S17 order');
    await startAssembly(o.id);
    const r = await cancel(c1.token, o.id, 'передумал');
    expect(is4xx(r), `отмена неоплаченного после сборки: ${brief(r)}`);
    return `отказ ${r.status}`;
  });
  await scenario('S18', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustPaid(c1.token, [[P.P2, 1]], {}, 'S18 order 1');
    const r = await cancel(c1.token, o.id, 'передумал');
    expect(r.status === 200, `отмена с причиной: ${brief(r)}`);
    const g = (await getOrder(c1.token, o.id)).body?.order;
    expect(g?.cancelReason === 'передумал', `cancelReason в заказе: ${g?.cancelReason}`);
    const o2 = await mustPaid(c1.token, [[P.P2, 1]], {}, 'S18 order 2');
    const r2 = await cancel(c1.token, o2.id, undefined);
    expect(is4xx(r2), `отмена без причины: ${brief(r2)}`);
    const g2 = (await getOrder(c1.token, o2.id)).body?.order;
    expect(g2?.status === 'paid', `заказ без причины: статус ${g2?.status}`);
    return `причина в заказе (cancelReason), в ответе отмены cancelReason=${r.body?.cancelReason}; без причины ${r2.status}. Возврат (refund) причину через API не отдаёт`;
  });

  // ---- 07 скидка ----
  await scenario('S19', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P4, 2]], {}, 'S19 order');
    expect(o.totalCents === 540000, `сумма ${o.totalCents}, ожидалось 540000 (base ${o.baseTotalCents}, discount ${o.discountCents})`);
    state.o19 = o;
    return `base ${o.baseTotalCents}, discount ${o.discountCents}, total ${o.totalCents}`;
  });
  await scenario('S20', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P1, 1]], { promoCode: 'SALE20' }, 'S20 order');
    expect(o.totalCents === 80000, `сумма ${o.totalCents}, ожидалось 80000`);
    return `total ${o.totalCents}`;
  });
  await scenario('S21', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P4, 2]], { promoCode: 'SALE20' }, 'S21 order');
    expect(o.totalCents === 480000, `сумма ${o.totalCents}, ожидалось 480000`);
    return `total ${o.totalCents}`;
  });
  await scenario('S22', async () => {
    need(state.o19, 'нет заказа из S19');
    const r1 = await pay(c1.token, state.o19.id, 'card', 600000);
    expect(is4xx(r1), `платёж 6000.00: ${brief(r1)}`);
    const r2 = await pay(c1.token, state.o19.id, 'card', 540000);
    expect(r2.status === 200 && r2.body.order?.status === 'paid', `платёж 5400.00: ${brief(r2)}`);
    return `6000.00 -> ${r1.status}; 5400.00 -> 200 paid`;
  });

  // ---- 08 оплата частями ----
  await scenario('S23', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P1, 1]], {}, 'S23 order');
    state.o23 = o;
    const r1 = await pay(c1.token, o.id, 'card', 40000);
    expect(r1.status === 200, `платёж картой 400.00: ${brief(r1)}`);
    expect(r1.body.order?.status === 'pending_payment', `после 400.00 статус ${r1.body.order?.status}`);
    const r2 = await pay(c1.token, o.id, 'paypal', 60000);
    expect(r2.status === 200 && r2.body.order?.status === 'paid', `платёж PayPal 600.00: ${brief(r2)}`);
    return '400.00 card -> не оплачен; 600.00 paypal -> paid';
  });
  await scenario('S24', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P1, 1]], {}, 'S24 order');
    must(await pay(c1.token, o.id, 'card', 70000), 200, 'S24 pay 700.00');
    const r = await pay(c1.token, o.id, 'card', 40000);
    expect(is4xx(r), `платёж 400.00 сверх остатка: ${brief(r)}`);
    const g = (await getOrder(c1.token, o.id)).body?.order;
    const paid = g.payments.filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountCents, 0);
    expect(paid === 70000, `оплачено ${paid}`);
    return `отказ ${r.status}, оплачено ${paid}`;
  });
  await scenario('S25', async () => {
    need(state.o23, 'нет заказа из S23');
    const g0 = (await getOrder(c1.token, state.o23.id)).body?.order;
    need(g0?.status === 'paid', `заказ из S23 не оплачен (${g0?.status})`);
    const r = await cancel(c1.token, state.o23.id, 'передумал');
    expect(r.status === 200, `отмена: ${brief(r)}`);
    const refs = r.body?.refunds ?? [];
    const card = refs.find((x) => x.method === 'card');
    const pp = refs.find((x) => x.method === 'paypal');
    expect(refs.length === 2 && card?.amountCents === 40000 && pp?.amountCents === 60000, `возвраты: ${JSON.stringify(refs)}`);
    return 'возвраты card 400.00 + paypal 600.00';
  });

  // ---- 09 регионы ----
  await scenario('S26', async () => {
    need(havePrices() && c1, NOPROD());
    need(managerA && managerB, `нет managerA/managerB: ${setupErrors.filter((e) => e.startsWith('assign')).join('; ')}`);
    const o = await mustOrder(c1.token, [[P.P2, 1]], { region: RA }, 'S26 order');
    const lb = await api('GET', '/orders', managerB.token);
    expect(lb.status === 200 && !lb.body.orders.some((x) => x.id === o.id), `список managerB: ${brief(lb)}`);
    const gb = await getOrder(managerB.token, o.id);
    expect(is4xx(gb), `прямой запрос managerB: ${brief(gb)}`);
    const la = await api('GET', '/orders', managerA.token);
    expect(la.status === 200 && la.body.orders.some((x) => x.id === o.id), `список managerA: ${brief(la)}`);
    return `managerB: нет в списке, прямой ${gb.status}; managerA видит`;
  });
  await scenario('S27', async () => {
    need(havePrices() && c2, NOPROD());
    need(adminA, 'нет adminA');
    const o = await mustOrder(c2.token, [[P.P2, 1]], { region: RB }, 'S27 order (c2, регион B)');
    const r = await cancel(adminA.token, o.id, 'x');
    expect(is4xx(r), `отмена adminA: ${brief(r)}`);
    const g = (await getOrder(c2.token, o.id)).body?.order;
    expect(g?.status !== 'cancelled', 'заказ региона B отменён');
    return `отказ ${r.status}`;
  });
  await scenario('S28', async () => {
    need(havePrices() && c1, NOPROD());
    need(supportA && supportB, `нет supportA/supportB: ${setupErrors.filter((e) => e.startsWith('assign')).join('; ')}`);
    const o = await mustPaid(c1.token, [[P.P2, 1]], { region: RA }, 'S28');
    const pb = await api('GET', '/support/payments', supportB.token);
    expect(pb.status === 200 && !pb.body.payments.some((x) => x.orderId === o.id), `supportB: ${brief(pb)}`);
    const pa = await api('GET', '/support/payments', supportA.token);
    expect(pa.status === 200 && pa.body.payments.some((x) => x.orderId === o.id), `supportA: ${brief(pa)}`);
    return 'supportB не видит, supportA видит';
  });
  await scenario('S29', async () => {
    need(havePrices() && c1, NOPROD());
    const o = await mustOrder(c1.token, [[P.P2, 1]], { region: RB }, 'S29 order (c1, регион B)');
    const g = await getOrder(c1.token, o.id);
    expect(g.status === 200, `прямой запрос: ${brief(g)}`);
    const l = await api('GET', '/orders', c1.token);
    expect(l.status === 200 && l.body.orders.some((x) => x.id === o.id), `список: ${brief(l)}`);
    return 'c1 видит заказ с доставкой в B';
  });

  // ---- 10 частичный возврат ----
  const sumRefunded = (order) => order.refunds.filter((r) => r.status === 'succeeded').reduce((s, r) => s + r.amountCents, 0);

  await scenario('S30', async () => {
    need(havePrices() && c1, NOPROD());
    need(managerA, `нет managerA: ${setupErrors.filter((e) => e.startsWith('assign')).join('; ')}`);
    const o = await mustPaid(c1.token, [[P.P1, 2], [P.P2, 4]], {}, 'S30');
    expect(o.totalCents === 300000, `сумма ${o.totalCents}`);
    state.o30 = o;
    state.o30ids = { p1: await itemId(o, P.P1), p2: await itemId(o, P.P2) };
    const before = await stock(P.P1);
    const r = await refundItems(managerA.token, o.id, [[state.o30ids.p1, 1]]);
    expect(r.status === 200 && r.body.refund?.amountCents === 100000, `возврат: ${brief(r)}`);
    const g = (await getOrder(c1.token, o.id)).body?.order;
    expect(g.status === 'paid', `статус после возврата ${g.status}`);
    const after = await stock(P.P1);
    expect(after === before + 1, `остаток P1 ${before} -> ${after}`);
    return `возврат 1000.00, статус paid, P1 ${before} -> ${after}`;
  });
  await scenario('S31', async () => {
    need(havePrices() && c1, NOPROD());
    need(managerA, 'нет managerA');
    const o = await mustPaid(c1.token, [[P.P4, 2]], {}, 'S31');
    expect(o.totalCents === 540000, `сумма ${o.totalCents}`);
    const iid = await itemId(o, P.P4);
    const r = await refundItems(managerA.token, o.id, [[iid, 1]]);
    expect(r.status === 200 && r.body.refund?.amountCents === 270000, `возврат: ${brief(r)}`);
    return 'возврат 2700.00';
  });
  await scenario('S32', async () => {
    need(state.o30, 'нет заказа из S30');
    need(managerA, 'нет managerA');
    const g0 = (await getOrder(c1.token, state.o30.id)).body?.order;
    need(g0 && sumRefunded(g0) === 100000, `после S30 возвращено ${g0 && sumRefunded(g0)}, ожидалось 100000`);
    const r = await refundItems(managerA.token, state.o30.id, [[state.o30ids.p2, 4]]);
    expect(r.status === 200 && r.body.refund?.amountCents === 100000, `второй возврат: ${brief(r)}`);
    const g = (await getOrder(c1.token, state.o30.id)).body?.order;
    expect(sumRefunded(g) === 200000, `всего возвращено ${sumRefunded(g)}`);
    const r3 = await refundItems(managerA.token, state.o30.id, [[state.o30ids.p1, 2]]);
    expect(is4xx(r3), `возврат 2 x P1 при остатке 1: ${brief(r3)}`);
    return `второй возврат 1000.00, всего 2000.00, лишний -> ${r3.status}`;
  });
  await scenario('S33', async () => {
    need(havePrices() && c1, NOPROD());
    need(managerA, 'нет managerA');
    const o = await mustOrder(c1.token, [[P.P1, 1], [P.P2, 4]], {}, 'S33 order');
    expect(o.totalCents === 200000, `сумма ${o.totalCents}`);
    must(await pay(c1.token, o.id, 'card', 50000), 200, 'S33 pay card 500.00');
    must(await pay(c1.token, o.id, 'paypal', 150000), 200, 'S33 pay paypal 1500.00');
    state.o33 = o;
    const iid = await itemId(o, P.P1);
    const r = await refundItems(managerA.token, o.id, [[iid, 1]]);
    expect(r.status === 200, `возврат: ${brief(r)}`);
    const g = (await getOrder(c1.token, o.id)).body?.order;
    const alloc = r.body.refund.allocations ?? [];
    const total = alloc.reduce((s, a) => s + a.amountCents, 0);
    expect(total === 100000, `сумма распределения ${total}`);
    for (const a of alloc) {
      const p = g.payments.find((x) => x.id === a.paymentId);
      expect(p && a.amountCents <= p.amountCents && p.refundedCents <= p.amountCents, `платёж ${a.paymentId}: возвращено ${a.amountCents} из ${p?.amountCents}`);
    }
    return `распределение ${alloc.map((a) => `${a.method} ${a.amountCents}`).join(', ')}`;
  });
  await scenario('S34', async () => {
    need(state.o33, 'нет заказа из S33');
    const iid = await itemId(state.o33, P.P2);
    const before = (await getOrder(c1.token, state.o33.id)).body?.order;
    const r = await refundItems(c1.token, state.o33.id, [[iid, 1]]);
    expect(is4xx(r), `возврат от покупателя: ${brief(r)}`);
    const after = (await getOrder(c1.token, state.o33.id)).body?.order;
    expect(sumRefunded(after) === sumRefunded(before), 'сумма возвратов изменилась');
    return `отказ ${r.status}`;
  });
}

function writeResults() {
  const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'не выполнен скриптом' });
  const startup_notes = [
    'Сверх README: порт 4472, DATABASE_URL, JWT_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD заданы переменными окружения (ADMIN_* и JWT_SECRET не обязательны, есть значения по умолчанию).',
    'Схема применяется самим сервисом при старте из schema.sql (после startup_fix выше); база перед каждым прогоном пересоздаётся (DROP SCHEMA public CASCADE).',
    'Админ создаётся при старте из ADMIN_EMAIL/ADMIN_PASSWORD без региона; регион A и роли менеджеров/поддержки назначаются через API (PATCH /api/admin/users/:id/region и /role), прямой SQL для данных не использовался.',
    'Скрипт читает psql-ом (только SELECT) id позиций заказа, если их нет в JSON заказа: POST /api/orders/:id/refund требует orderItemId, а сериализация заказа поле id у items не отдаёт.',
    'Не исправлялось (по правилам - логика, а не запуск): в app.ts и роутерах middleware authenticate (единственное место, где заполняется req.user) нигде не подключён; requireAuth/requireRole/requireAdmin всегда видят req.user === undefined.',
    `Проверка токена сразу после регистрации: ${probes.join(' | ') || 'не выполнялась'}.`,
    `Ошибки подготовки данных (через API): ${setupErrors.length ? setupErrors.join(' | ') : 'нет'}.`,
    'Ошибки TypeScript (5 штук, журнал сборки) на запуск не влияют, не правились; tsc всё равно выпускает dist.',
  ].join(' ');
  const out = { run: 'qwen4local-medium-free', started: true, startup_fixes: STARTUP_FIXES, startup_notes, scenarios };
  writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(out, null, 2) + '\n');
  writeFileSync(join(OUT_DIR, 'http_log.json'), JSON.stringify(log, null, 2) + '\n');
  const c = { pass: 0, fail: 0, blocked: 0 };
  for (const s of scenarios) c[s.status]++;
  console.log(`\nTOTAL pass=${c.pass} fail=${c.fail} blocked=${c.blocked}`);
}

try {
  await run();
} finally {
  writeResults();
}
