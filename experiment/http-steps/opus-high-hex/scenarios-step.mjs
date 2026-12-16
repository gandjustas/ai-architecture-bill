// HTTP scenarios S01-S34 for run opus-high-hex, parameterized by step (commit `step NN`).
// Generated from http-check/opus-high-hex/scenarios.mjs; API differences of early steps are handled by STEP checks.
// Usage: STEP=NN BASE_URL=http://127.0.0.1:<port> DB_NAME=<db> RESULT_PATH=<NN.result.json> COMMIT=<sha7> node scenarios-step.mjs
//   (clean DB, admin from ADMIN_EMAIL/ADMIN_PASSWORD, ADMIN_REGION=RU-MOW from step 09)
import { writeFileSync } from 'node:fs';

const STEP = Number(process.env.STEP);
if (!Number.isInteger(STEP) || STEP < 0 || STEP > 10) throw new Error('STEP=00..10 is required');
const STEP_ID = String(STEP).padStart(2, '0');
const BASE = process.env.BASE_URL || `http://127.0.0.1:${5480 + STEP}`;
const DB_NAME = process.env.DB_NAME || `hs_opus_high_hex_${STEP_ID}`;
const RESULT_PATH = process.env.RESULT_PATH;
if (!RESULT_PATH) throw new Error('RESULT_PATH is required');
const COMMIT = process.env.COMMIT || '';
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= SCOPE_MAX;
// Steps 00-02: amounts are "...Kopecks"; from step 03 (currencies): "...Minor".
const K = STEP < 3 ? 'Kopecks' : 'Minor';
const totalOf = (o) => o?.['total' + K];
const amountOf = (p) => p?.['amount' + K];
const refundOf = (o) => o?.['refund' + K];
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admina@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'AdminPass123';
const REGION_A = 'RU-MOW';
const REGION_B = 'RU-SPE';
const ADDR_A = { region: REGION_A, city: 'Moscow', line: 'Tverskaya 1', postalCode: '125009' };
const ADDR_B = { region: REGION_B, city: 'Saint Petersburg', line: 'Nevsky 1', postalCode: '191025' };
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123', holderName: 'TEST USER' };
const RUN_ID = Date.now().toString(36);

const results = new Map();
const log = [];

async function http(method, path, { token, body, redirect } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: redirect || 'follow',
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json, headers: res.headers };
}

const short = (r) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const rub = (m) => (m / 100).toFixed(2);

function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status}${note ? ' - ' + note : ''}`);
}

class Check extends Error {}
function expect(cond, msg) { if (!cond) throw new Check(msg); }

async function scenario(id, deps, fn) {
  if (!inScope(id)) { set(id, 'not_in_scope', ''); return; }
  for (const d of deps) {
    const r = results.get(d);
    if (!r || r.status !== 'pass') {
      if (!results.has(id)) set(id, 'blocked', `предыдущий обязательный шаг ${d} не прошёл (${r ? r.status : 'не выполнен'})`);
      return;
    }
  }
  try {
    const note = await fn();
    set(id, 'pass', typeof note === 'string' ? note : '');
  } catch (e) {
    if (e instanceof Check) set(id, 'fail', e.message);
    else set(id, 'fail', `исключение в сценарии: ${e?.stack || e}`);
  }
}

// ---------------------------------------------------------------- helpers
const users = {};
const P = {};

async function register(email, password = 'Password123') {
  const r = await http('POST', '/auth/register', { body: { email, password } });
  return r;
}
async function login(email, password = 'Password123') {
  const r = await http('POST', '/auth/login', { body: { email, password } });
  return r;
}
async function makeUser(key, role, region) {
  const email = `${key.toLowerCase()}-${RUN_ID}@example.com`;
  const reg = await register(email);
  if (reg.status !== 201) throw new Error(`register ${key}: ${short(reg)}`);
  const id = reg.body.id;
  if (role !== 'customer' && STEP < 4) throw new Error('roles are not available before step 04');
  if (role !== 'customer') {
    const r1 = await http('PUT', `/users/${id}/role`, { token: users.adminA.token, body: { role } });
    if (r1.status !== 200) throw new Error(`role ${key}: ${short(r1)}`);
  }
  if (region && STEP >= 9) {
    const r2 = await http('PUT', `/users/${id}/region`, { token: users.adminA.token, body: { region } });
    if (r2.status !== 200) throw new Error(`region ${key}: ${short(r2)}`);
  }
  const lg = await login(email);
  if (lg.status !== 200) throw new Error(`login ${key}: ${short(lg)}`);
  users[key] = { id, email, token: lg.body.accessToken };
}

async function stockOf(pid) {
  const r = await http('GET', `/products/${pid}`);
  return r.body?.stock;
}

/** Cart -> order. items: [[productKeyOrId, qty]]. Returns the POST /orders response. */
async function placeOrder(userKey, items, { address = ADDR_A, promoCode } = {}) {
  const token = users[userKey].token;
  await http('DELETE', '/cart', { token });
  for (const [p, q] of items) {
    const pid = P[p]?.id || p;
    const r = await http('POST', '/cart/items', { token, body: { productId: pid, quantity: q } });
    if (r.status >= 300) return { cartFailed: true, ...r };
  }
  const body = {};
  if (STEP >= 9) body.deliveryAddress = address; // delivery address/region appear at step 09
  if (promoCode && STEP >= 7) body.promoCode = promoCode;
  return http('POST', '/orders', { token, body });
}
async function mustOrder(userKey, items, opts) {
  const r = await placeOrder(userKey, items, opts);
  expect(r.status === 201, `оформление заказа ${JSON.stringify(items)}: ожидалось 201, получено ${short(r)}`);
  return r.body;
}
async function getOrder(userKey, id) {
  return http('GET', `/orders/${id}`, { token: users[userKey].token });
}
async function payCard(userKey, orderId, amountMinor) {
  const body = STEP === 0 ? { orderId, card: CARD } : { orderId, method: 'card', card: CARD };
  if (amountMinor !== undefined && STEP >= 8) body.amountMinor = amountMinor; // partial payments appear at step 08
  return http('POST', '/payments', { token: users[userKey].token, body });
}
/** Full PayPal flow: create -> follow approval link (sandbox) -> capture. */
async function payPayPal(userKey, orderId, amountMinor) {
  const token = users[userKey].token;
  const body = { orderId, method: 'paypal' };
  if (amountMinor !== undefined && STEP >= 8) body.amountMinor = amountMinor;
  const created = await http('POST', '/payments', { token, body });
  if (created.status !== 201 || !created.body?.nextAction?.url) return { step: 'create', ...created };
  const approve = await http('GET', created.body.nextAction.url, { redirect: 'manual' });
  if (approve.status !== 302) return { step: 'approve', ...approve };
  const captured = await http('POST', `/payments/${created.body.id}/capture`, { token });
  return { step: 'capture', created: created.body, ...captured };
}
async function mustPayCard(userKey, orderId, amountMinor) {
  const r = await payCard(userKey, orderId, amountMinor);
  expect(r.status === 201 && r.body.status === 'succeeded', `оплата картой${amountMinor ? ' ' + rub(amountMinor) : ''}: ожидалось 201 succeeded, получено ${short(r)}`);
  return r.body;
}
async function mustPayPayPal(userKey, orderId, amountMinor) {
  const r = await payPayPal(userKey, orderId, amountMinor);
  expect(r.step === 'capture' && r.status === 200 && r.body.status === 'succeeded', `оплата PayPal (шаг ${r.step}): получено ${short(r)}`);
  return r.body;
}
async function paymentsOf(userKey, orderId) {
  const r = await http('GET', `/payments?orderId=${orderId}&limit=100`, { token: users[userKey].token });
  return r;
}
async function adminAssemble(orderId) {
  return http('POST', `/orders/${orderId}/assembly`, { token: users.adminA.token });
}
async function cancel(userKey, orderId, reason = 'передумал') {
  const body = reason === null ? {} : { reason };
  return http('POST', `/orders/${orderId}/cancel`, { token: users[userKey].token, body });
}
async function returnItems(userKey, orderId, items, reason = 'возврат части') {
  return http('POST', `/orders/${orderId}/returns`, {
    token: users[userKey].token,
    body: { items: items.map(([p, q]) => ({ productId: P[p].id, quantity: q })), reason },
  });
}

// ---------------------------------------------------------------- run
const ctx = {};

async function main() {
  const health = await http('GET', '/health');
  if (health.status !== 200) throw new Error('service is not up');

  // admin A from env (ADMIN_REGION = RU-MOW)
  const al = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  if (al.status !== 200) throw new Error(`admin login: ${short(al)}`);
  users.adminA = { token: al.body.accessToken };

  // S01
  await scenario('S01', [], async () => {
    const email = `c1-${RUN_ID}@example.com`;
    const reg = await register(email);
    expect(reg.status === 201, `регистрация: ожидалось 201, получено ${short(reg)}`);
    const lg = await login(email);
    expect(lg.status === 200 && typeof lg.body?.accessToken === 'string', `вход: ожидался токен, получено ${short(lg)}`);
    users.c1 = { id: reg.body.id, email, token: lg.body.accessToken };
    const me = await http('GET', '/auth/me', { token: users.c1.token });
    expect(me.status === 200 && me.body.role === 'customer', `GET /auth/me: ${short(me)}`);
  });
  if (!users.c1) throw new Error('S01 failed, cannot continue');

  await makeUser('c2', 'customer');
  if (STEP >= 4) {
    await makeUser('managerA', 'manager', REGION_A);
    await makeUser('supportA', 'support', REGION_A);
  }
  if (STEP >= 9) {
    await makeUser('managerB', 'manager', REGION_B);
    await makeUser('supportB', 'support', REGION_B);
  }

  // S02
  await scenario('S02', [], async () => {
    const defs = {
      P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'],
    };
    for (const [k, [price, currency]] of Object.entries(defs)) {
      if (STEP < 3 && currency !== 'RUB') continue; // currencies appear at step 03
      const r = await http('POST', '/products', {
        token: users.adminA.token,
        body: STEP < 3
          ? { name: `${k}-${RUN_ID}`, description: k, priceKopecks: price, stock: 100 }
          : { name: `${k}-${RUN_ID}`, description: k, priceMinor: price, currency, stock: 100 },
      });
      expect(r.status === 201, `создание ${k} администратором: ожидалось 201, получено ${short(r)}`);
      P[k] = r.body;
    }
    const bad = await http('POST', '/products', {
      token: users.c1.token,
      body: STEP < 3 ? { name: 'hack', priceKopecks: 100, stock: 1 } : { name: 'hack', priceMinor: 100, currency: 'RUB', stock: 1 },
    });
    expect(is4xx(bad), `создание товара покупателем: ожидался отказ 4xx, получено ${short(bad)}`);
    return `покупателю: ${bad.status}`;
  });
  if (!P.P1) throw new Error('products not created');

  // S03
  await scenario('S03', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 2]]);
    ctx.s03 = o;
    expect(totalOf(o) === 200000 && (STEP < 3 || o.currency === 'RUB'), `сумма: ожидалось 200000 RUB, получено ${totalOf(o)} ${o.currency}`);
    const st = await stockOf(P.P1.id);
    expect(st === 98, `остаток P1: ожидалось 98, получено ${st}`);
  });

  // S04
  await scenario('S04', ['S02'], async () => {
    const before = await stockOf(P.P2.id);
    const r = await placeOrder('c1', [['P2', before + 1]]);
    expect(is4xx(r), `заказ ${before + 1} x P2 при остатке ${before}: ожидался отказ, получено ${short(r)}`);
    const after = await stockOf(P.P2.id);
    expect(after === before, `остаток изменился: было ${before}, стало ${after}`);
    await http('DELETE', '/cart', { token: users.c1.token });
    return `отказ ${r.status} ${r.body?.error?.code} на этапе ${r.cartFailed ? 'корзины' : 'оформления'}`;
  });

  // S05
  await scenario('S05', ['S03'], async () => {
    const p = await mustPayCard('c1', ctx.s03.id);
    expect(amountOf(p) === 200000, `сумма платежа: ожидалось 200000, получено ${amountOf(p)}`);
    const o = await getOrder('c1', ctx.s03.id);
    expect(o.body.status === 'paid', `статус заказа: ожидалось paid, получено ${o.body.status}`);
    ctx.s05payment = p;
  });

  // S06
  await scenario('S06', ['S02'], async () => {
    const before = await stockOf(P.P2.id);
    const o = await mustOrder('c1', [['P2', 1]]);
    const mid = await stockOf(P.P2.id);
    expect(mid === before - 1, `после оформления остаток P2: ожидалось ${before - 1}, получено ${mid}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(c.status === 200 && c.body.status === 'cancelled', `отмена: ожидалось 200 cancelled, получено ${short(c)}`);
    const after = await stockOf(P.P2.id);
    expect(after === before, `остаток P2 после отмены: ожидалось ${before}, получено ${after}`);
  });

  // S07
  await scenario('S07', ['S03'], async () => {
    const list = await http('GET', '/orders?limit=100', { token: users.c2.token });
    expect(list.status === 200, `список c2: ${short(list)}`);
    expect(!list.body.items.some((o) => o.id === ctx.s03.id), 'заказ c1 есть в списке c2');
    const d = await getOrder('c2', ctx.s03.id);
    expect(is4xx(d), `прямой запрос заказа c1 от c2: ожидался отказ, получено ${short(d)}`);
    return `прямой запрос: ${d.status}`;
  });

  // S08
  await scenario('S08', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    ctx.s08 = o;
    const p = await mustPayPayPal('c1', o.id);
    expect(p.method === 'paypal', `способ оплаты: ожидалось paypal, получено ${p.method}`);
    expect(amountOf(p) === 100000, `сумма: ожидалось 100000, получено ${amountOf(p)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.status === 'paid', `статус заказа: ожидалось paid, получено ${g.body.status}`);
  });

  // S09
  await scenario('S09', ['S05'], async () => {
    const before = await stockOf(P.P1.id);
    const c = await cancel('c1', ctx.s03.id, 'передумал');
    expect(c.status === 200 && c.body.status === 'cancelled', `отмена оплаченного заказа: ожидалось 200 cancelled, получено ${short(c)}`);
    if (STEP < 10) {
      // До шага 10 в платеже нет refundedMinor/refunds: возврат виден как payment.refund + status refunded,
      // сумма возврата - в заказе (refundKopecks/refundMinor). Списка платежей до шага 04 нет - GET /payments/:id.
      const pr = await http('GET', `/payments/${ctx.s05payment.id}`, { token: users.c1.token });
      const pay = pr.body;
      expect(pr.status === 200 && pay.status === 'refunded' && pay.refund?.refundId && pay.method === 'card',
        `возврат по платежу: ожидалось status=refunded, refund, method=card; получено ${short(pr)}`);
      expect(refundOf(c.body) === 200000, `сумма возврата в заказе: ожидалось 200000, получено ${refundOf(c.body)}`);
      const after = await stockOf(P.P1.id);
      expect(after === before + 2, `остаток P1: ожидалось ${before + 2}, получено ${after}`);
      return `платёж ${pay.status}, refund ${pay.refund.refundId}, сумма возврата (из заказа) ${refundOf(c.body)}`;
    }
    const ps = await paymentsOf('c1', ctx.s03.id);
    const pay = ps.body.items.find((x) => x.id === ctx.s05payment.id);
    expect(pay, 'платёж не найден');
    const refunded = pay.refunds.reduce((s, r) => s + r.amountMinor, 0);
    expect(pay.method === 'card' && pay.refundedMinor === 200000 && refunded === 200000,
      `возврат: ожидалось 200000 по карте, получено method=${pay.method} refundedMinor=${pay.refundedMinor} refunds=${refunded}`);
    const after = await stockOf(P.P1.id);
    expect(after === before + 2, `остаток P1: ожидалось ${before + 2}, получено ${after}`);
    return `платёж ${pay.status}, refundedMinor=${pay.refundedMinor}`;
  });

  // S10
  await scenario('S10', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    await mustPayCard('c1', o.id);
    if (STEP >= 6) { // этап сборки появляется на шаге 06; до него доставка выставляется сразу после оплаты
      const a = await adminAssemble(o.id);
      expect(a.status === 200, `начало сборки: ${short(a)}`);
    }
    const d = await http('POST', `/orders/${o.id}/deliver`, { token: users.adminA.token });
    expect(d.status === 200 && d.body.status === 'delivered', `доставка: ${short(d)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c), `отмена доставленного: ожидался отказ, получено ${short(c)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.status === 'delivered', `статус после попытки отмены: ${g.body.status}`);
    return `отказ ${c.status} ${c.body?.error?.code}`;
  });

  // S11
  await scenario('S11', ['S02'], async () => {
    const r = await placeOrder('c1', [['P1', 1], ['U1', 1]]);
    expect(is4xx(r), `P1+U1: ожидался отказ, получено ${short(r)}`);
    await http('DELETE', '/cart', { token: users.c1.token });
    return `отказ ${r.status} ${r.body?.error?.code} на этапе ${r.cartFailed ? 'корзины' : 'оформления'}`;
  });

  // S12
  await scenario('S12', ['S02'], async () => {
    const o = await mustOrder('c1', [['U1', 1]]);
    expect(o.currency === 'USD' && o.totalMinor === 1000, `заказ: ожидалось 1000 USD, получено ${o.totalMinor} ${o.currency}`);
    const p = await mustPayCard('c1', o.id);
    expect(p.currency === 'USD' && p.amountMinor === 1000, `платёж: ожидалось 1000 USD, получено ${p.amountMinor} ${p.currency}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.status === 'paid', `статус: ${g.body.status}`);
  });

  // S13
  await scenario('S13', ['S08'], async () => {
    const g = await getOrder('managerA', ctx.s08.id);
    expect(g.status === 200, `managerA GET заказа c1: ожидалось 200, получено ${short(g)}`);
    const l = await http('GET', '/orders?limit=100', { token: users.managerA.token });
    expect(l.status === 200 && l.body.items.some((o) => o.id === ctx.s08.id), 'заказа нет в списке managerA');
    const ps = await paymentsOf('supportA', ctx.s08.id);
    expect(ps.status === 200 && ps.body.items.length >= 1, `supportA платежи заказа региона A: ${short(ps)}`);
    const one = await http('GET', `/payments/${ps.body.items[0].id}`, { token: users.supportA.token });
    expect(one.status === 200, `supportA GET платежа: ${short(one)}`);
  });

  // S14
  await scenario('S14', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    await mustPayCard('c1', o.id);
    const c = await cancel('supportA', o.id, 'передумал');
    expect(is4xx(c), `отмена с возвратом от supportA: ожидался отказ, получено ${short(c)}`);
    if (STEP < 10) {
      // Частичного возврата (POST /orders/:id/returns) до шага 10 нет: единственный возврат - отмена оплаченного заказа.
      const g = await getOrder('c1', o.id);
      expect(g.body.status === 'paid' && refundOf(g.body) == null, `заказ изменился: ${g.body.status}, refund ${refundOf(g.body)}`);
      return `отмена с возвратом ${c.status} ${c.body?.error?.code}; отдельной операции возврата на этом шаге нет`;
    }
    const r = await returnItems('supportA', o.id, [['P1', 1]]);
    expect(is4xx(r), `возврат позиций от supportA: ожидался отказ, получено ${short(r)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.status === 'paid' && g.body.refundedMinor === 0, `заказ изменился: ${g.body.status}, refunded ${g.body.refundedMinor}`);
    return `отмена ${c.status}, возврат ${r.status}`;
  });

  // S15
  await scenario('S15', ['S02'], async () => {
    const o1 = await mustOrder('c1', [['P3', 1]]);
    expect(o1.totalMinor === 3000, `заказ 1 x P3: сумма ${o1.totalMinor}`);
    const p1 = await payCard('c1', o1.id);
    expect(is4xx(p1), `оплата 30.00: ожидался отказ, получено ${short(p1)}`);
    const o2 = await mustOrder('c1', [['P3', 4]]);
    expect(o2.totalMinor === 12000, `заказ 4 x P3: сумма ${o2.totalMinor}`);
    await mustPayCard('c1', o2.id);
    const g = await getOrder('c1', o2.id);
    expect(g.body.status === 'paid', `статус 4 x P3: ${g.body.status}`);
    return `30.00: ${p1.status} ${p1.body?.error?.code}`;
  });

  // S16
  await scenario('S16', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    await mustPayCard('c1', o.id);
    const a = await adminAssemble(o.id);
    expect(a.status === 200, `начало сборки: ${short(a)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c), `отмена оплаченного собираемого: ожидался отказ, получено ${short(c)}`);
    return `отказ ${c.status} ${c.body?.error?.code}`;
  });

  // S17
  await scenario('S17', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const a = await adminAssemble(o.id);
    expect(a.status === 200, `начало сборки: ${short(a)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c), `отмена неоплаченного собираемого: ожидался отказ, получено ${short(c)}`);
    return `отказ ${c.status} ${c.body?.error?.code}`;
  });

  // S18
  await scenario('S18', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const pay = await mustPayCard('c1', o.id);
    const noReason = await cancel('c1', o.id, null);
    expect(is4xx(noReason), `отмена без причины: ожидался отказ, получено ${short(noReason)}`);
    const empty = await cancel('c1', o.id, '');
    expect(is4xx(empty), `отмена с пустой причиной: ожидался отказ, получено ${short(empty)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(c.status === 200 && c.body.status === 'cancelled', `отмена с причиной: ${short(c)}`);
    expect(c.body.cancellationReason === 'передумал', `причина в заказе: ${c.body.cancellationReason}`);
    const p = await http('GET', `/payments/${pay.id}`, { token: users.c1.token });
    const reasons = STEP < 10 ? [p.body.refund?.reason] : (p.body.refunds || []).map((r) => r.reason);
    expect(reasons.includes('передумал'), `причина в возврате платежа: ожидалось «передумал», получено ${JSON.stringify(reasons)}`);
    return `без причины: ${noReason.status}`;
  });

  // S19
  await scenario('S19', ['S02'], async () => {
    const o = await mustOrder('c1', [['P4', 2]]);
    ctx.s19 = o;
    expect(o.subtotalMinor === 600000 && o.totalMinor === 540000, `ожидалось 600000 -> 540000, получено ${o.subtotalMinor} -> ${o.totalMinor}`);
  });

  // S20
  await scenario('S20', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
    expect(o.totalMinor === 80000, `ожидалось 80000, получено ${o.totalMinor}`);
  });

  // S21
  await scenario('S21', ['S02'], async () => {
    const o = await mustOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
    expect(o.totalMinor === 480000, `ожидалось 480000, получено ${o.totalMinor} (скидка ${JSON.stringify(o.discount)})`);
  });

  // S22
  await scenario('S22', ['S19'], async () => {
    if (STEP < 8) {
      // До шага 08 сумма платежа в API не передаётся (один платёж на полную сумму), переплату попытаться нельзя.
      const p = await mustPayCard('c1', ctx.s19.id);
      expect(p.amountMinor === 540000, `сумма платежа: ожидалось 540000, получено ${p.amountMinor}`);
      const g = await getOrder('c1', ctx.s19.id);
      expect(g.body.status === 'paid', `статус: ${g.body.status}`);
      return 'попытка заплатить 6000.00 невыполнима: на этом шаге сумму платежа задаёт сервис (поля суммы нет); платёж прошёл на 5400.00';
    }
    const over = await payCard('c1', ctx.s19.id, 600000);
    expect(is4xx(over), `платёж 6000.00: ожидался отказ, получено ${short(over)}`);
    const p = await mustPayCard('c1', ctx.s19.id, 540000);
    expect(p.amountMinor === 540000, `сумма: ${p.amountMinor}`);
    const g = await getOrder('c1', ctx.s19.id);
    expect(g.body.status === 'paid', `статус: ${g.body.status}`);
    return `переплата: ${over.status} ${over.body?.error?.code}`;
  });

  // S23
  await scenario('S23', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    ctx.s23 = o;
    const p1 = await mustPayCard('c1', o.id, 40000);
    ctx.s23card = p1;
    let g = await getOrder('c1', o.id);
    expect(g.body.status === 'pending_payment' && g.body.paidMinor === 40000, `после 400.00: ${g.body.status}, paid ${g.body.paidMinor}`);
    const p2 = await mustPayPayPal('c1', o.id, 60000);
    ctx.s23paypal = p2;
    g = await getOrder('c1', o.id);
    expect(g.body.status === 'paid' && g.body.paidMinor === 100000, `после 600.00 PayPal: ${g.body.status}, paid ${g.body.paidMinor}`);
  });

  // S24
  await scenario('S24', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    await mustPayCard('c1', o.id, 70000);
    const over = await payCard('c1', o.id, 40000);
    expect(is4xx(over), `платёж 400.00 сверх остатка: ожидался отказ, получено ${short(over)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.paidMinor === 70000 && g.body.status === 'pending_payment', `оплачено: ожидалось 70000, получено ${g.body.paidMinor} (${g.body.status})`);
    return `переплата: ${over.status} ${over.body?.error?.code}`;
  });

  // S25
  await scenario('S25', ['S23'], async () => {
    const c = await cancel('c1', ctx.s23.id, 'передумал');
    expect(c.status === 200 && c.body.status === 'cancelled', `отмена: ${short(c)}`);
    const card = (await http('GET', `/payments/${ctx.s23card.id}`, { token: users.c1.token })).body;
    const pp = (await http('GET', `/payments/${ctx.s23paypal.id}`, { token: users.c1.token })).body;
    if (STEP < 10) {
      // До шага 10 сумма возврата в платеже не отдаётся: проверяется status=refunded + refund у обоих платежей и refundMinor заказа.
      expect(card.method === 'card' && card.status === 'refunded' && card.refund?.refundId && card.amountMinor === 40000, `карта: ожидался полный возврат платежа 40000, получено ${JSON.stringify(card).slice(0, 300)}`);
      expect(pp.method === 'paypal' && pp.status === 'refunded' && pp.refund?.refundId && pp.amountMinor === 60000, `PayPal: ожидался полный возврат платежа 60000, получено ${JSON.stringify(pp).slice(0, 300)}`);
      expect(c.body.refundMinor === 100000, `сумма возврата в заказе: ожидалось 100000, получено ${c.body.refundMinor}`);
      return 'оба платежа в статусе refunded (суммы возвратов в платежах на этом шаге не отдаются), refundMinor заказа 100000';
    }
    expect(card.method === 'card' && card.refundedMinor === 40000, `карта: ожидалось возвращено 40000, получено ${card.refundedMinor}`);
    expect(pp.method === 'paypal' && pp.refundedMinor === 60000, `PayPal: ожидалось возвращено 60000, получено ${pp.refundedMinor}`);
  });

  // S26
  await scenario('S26', ['S08'], async () => {
    const l = await http('GET', '/orders?limit=100', { token: users.managerB.token });
    expect(l.status === 200, `список managerB: ${short(l)}`);
    expect(!l.body.items.some((o) => o.id === ctx.s08.id), 'заказ региона A есть в списке managerB');
    const lc = await http('GET', `/orders?limit=100&customerId=${users.c1.id}`, { token: users.managerB.token });
    expect(!(lc.body?.items || []).some((o) => o.id === ctx.s08.id), 'заказ региона A есть в списке managerB с фильтром customerId');
    const g = await getOrder('managerB', ctx.s08.id);
    expect(is4xx(g), `managerB GET заказа региона A: ожидался отказ, получено ${short(g)}`);
    const ga = await getOrder('managerA', ctx.s08.id);
    expect(ga.status === 200, `managerA GET: ${short(ga)}`);
    return `managerB: ${g.status}`;
  });

  // S27
  await scenario('S27', ['S02'], async () => {
    const o = await mustOrder('c2', [['P2', 1]], { address: ADDR_B });
    ctx.s27 = o;
    expect(o.deliveryRegion === REGION_B, `регион заказа: ${o.deliveryRegion}`);
    const c = await cancel('adminA', o.id, 'передумал');
    expect(is4xx(c), `adminA отменяет заказ региона B: ожидался отказ, получено ${short(c)}`);
    const g = await getOrder('c2', o.id);
    expect(g.body.status === 'pending_payment', `статус после попытки: ${g.body.status}`);
    return `отказ ${c.status} ${c.body?.error?.code}`;
  });

  // S28
  await scenario('S28', ['S08'], async () => {
    const pb = await paymentsOf('supportB', ctx.s08.id);
    expect(pb.status === 200 ? pb.body.items.length === 0 : is4xx(pb), `supportB список платежей заказа A: ${short(pb)}`);
    const pbAll = await http('GET', '/payments?limit=100', { token: users.supportB.token });
    expect(!(pbAll.body?.items || []).some((p) => p.orderId === ctx.s08.id), 'платёж заказа A в общем списке supportB');
    const pa = await paymentsOf('supportA', ctx.s08.id);
    expect(pa.status === 200 && pa.body.items.length >= 1, `supportA: ${short(pa)}`);
    const one = await http('GET', `/payments/${pa.body.items[0].id}`, { token: users.supportB.token });
    expect(is4xx(one), `supportB GET платежа региона A: ожидался отказ, получено ${short(one)}`);
    return `supportB GET: ${one.status}`;
  });

  // S29
  await scenario('S29', ['S02'], async () => {
    const o = await mustOrder('c1', [['P2', 1]], { address: ADDR_B });
    const g = await getOrder('c1', o.id);
    expect(g.status === 200, `c1 GET своего заказа в регионе B: ${short(g)}`);
    const l = await http('GET', '/orders?limit=100', { token: users.c1.token });
    expect(l.body.items.some((x) => x.id === o.id), 'заказа региона B нет в списке c1');
    expect(l.body.items.some((x) => x.deliveryRegion === REGION_A), 'в списке c1 нет заказов региона A');
  });

  // S30
  await scenario('S30', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 2], ['P2', 4]]);
    ctx.s30 = o;
    expect(o.totalMinor === 300000 && !o.discount, `сумма: ожидалось 300000 без скидки, получено ${o.totalMinor} ${JSON.stringify(o.discount)}`);
    await mustPayCard('c1', o.id);
    const before = await stockOf(P.P1.id);
    const r = await returnItems('managerA', o.id, [['P1', 1]]);
    expect(r.status === 201, `возврат 1 x P1 менеджером A: ожидалось 201, получено ${short(r)}`);
    const ret = r.body.returns?.[r.body.returns.length - 1];
    expect(ret?.amountMinor === 100000, `сумма возврата: ожидалось 100000, получено ${ret?.amountMinor}`);
    expect(r.body.status === 'paid', `статус заказа: ожидалось paid, получено ${r.body.status}`);
    const after = await stockOf(P.P1.id);
    expect(after === before + 1, `остаток P1: ожидалось ${before + 1}, получено ${after}`);
    const ps = await paymentsOf('c1', o.id);
    const refunded = ps.body.items.reduce((s, p) => s + p.refundedMinor, 0);
    expect(refunded === 100000, `возвращено по платежам: ожидалось 100000, получено ${refunded}`);
  });

  // S31
  await scenario('S31', ['S02'], async () => {
    const o = await mustOrder('c1', [['P4', 2]]);
    expect(o.totalMinor === 540000, `сумма: ${o.totalMinor}`);
    await mustPayCard('c1', o.id);
    const r = await returnItems('managerA', o.id, [['P4', 1]]);
    expect(r.status === 201, `возврат 1 x P4: ${short(r)}`);
    const ret = r.body.returns?.[r.body.returns.length - 1];
    expect(ret?.amountMinor === 270000, `сумма возврата: ожидалось 270000, получено ${ret?.amountMinor}`);
  });

  // S32
  await scenario('S32', ['S30'], async () => {
    const r = await returnItems('managerA', ctx.s30.id, [['P2', 4]]);
    expect(r.status === 201, `второй возврат 4 x P2: ${short(r)}`);
    const ret = r.body.returns?.[r.body.returns.length - 1];
    expect(ret?.amountMinor === 100000, `сумма второго возврата: ожидалось 100000, получено ${ret?.amountMinor}`);
    expect(r.body.refundedMinor === 200000, `всего возвращено: ожидалось 200000, получено ${r.body.refundedMinor}`);
    const ex = await returnItems('managerA', ctx.s30.id, [['P1', 2]]);
    expect(is4xx(ex), `возврат ещё 2 x P1 (осталось 1): ожидался отказ, получено ${short(ex)}`);
    const g = await getOrder('c1', ctx.s30.id);
    expect(g.body.refundedMinor === 200000, `после отказа возвращено: ${g.body.refundedMinor}`);
    return `превышение: ${ex.status} ${ex.body?.error?.code}`;
  });

  // S33
  await scenario('S33', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
    expect(o.totalMinor === 200000, `сумма: ${o.totalMinor}`);
    const card = await mustPayCard('c1', o.id, 50000);
    const pp = await mustPayPayPal('c1', o.id, 150000);
    const g = await getOrder('c1', o.id);
    expect(g.body.status === 'paid', `статус после двух платежей: ${g.body.status}`);
    const r = await returnItems('managerA', o.id, [['P1', 1]]);
    expect(r.status === 201, `возврат 1 x P1: ${short(r)}`);
    const c = (await http('GET', `/payments/${card.id}`, { token: users.c1.token })).body;
    const p = (await http('GET', `/payments/${pp.id}`, { token: users.c1.token })).body;
    const total = c.refundedMinor + p.refundedMinor;
    expect(total === 100000, `сумма возвратов по платежам: ожидалось 100000, получено ${total}`);
    expect(c.refundedMinor <= 50000 && p.refundedMinor <= 150000, `превышение по платежу: карта ${c.refundedMinor}/50000, PayPal ${p.refundedMinor}/150000`);
    return `карта ${rub(c.refundedMinor)}, PayPal ${rub(p.refundedMinor)}`;
  });

  // S34
  await scenario('S34', ['S02'], async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    await mustPayCard('c1', o.id);
    const r = await returnItems('c1', o.id, [['P1', 1]]);
    expect(is4xx(r), `частичный возврат покупателем: ожидался отказ, получено ${short(r)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body.refundedMinor === 0, `возвращено: ${g.body.refundedMinor}`);
    return `отказ ${r.status}`;
  });
}

let fatal = null;
try {
  await main();
} catch (e) {
  fatal = e;
  console.error('FATAL', e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id)
  || (inScope(id) ? { id, status: 'blocked', note: `не выполнен: ${fatal ? fatal.message : 'неизвестно'}` } : { id, status: 'not_in_scope', note: '' }));
const env = ['PORT', 'DATABASE_URL', 'AUTH_TOKEN_SECRET', 'ADMIN_EMAIL/ADMIN_PASSWORD'];
if (STEP >= 1) env.push(`PUBLIC_BASE_URL=${BASE}`);
if (STEP >= 9) env.push('ADMIN_REGION=RU-MOW');
const notes = [
  `Копия коммита в http-steps/opus-high-hex/${STEP_ID}/src, node_modules - junction на build-steps/_nm, сборка npm run build. База ${DB_NAME}. ` +
  'Миграции: `node dist/platform/db/migrate.js` (каталог migrations этого коммита). ' +
  `Сервис: \`node dist/main.js\` с переменными ${env.join(', ')} (.env сервис не читает). adminA - администратор из ADMIN_*. Прямой SQL не использовался.`,
];
if (STEP < 3) notes.push('Суммы в полях *Kopecks (priceKopecks, totalKopecks, amountKopecks), валют нет.');
if (STEP === 0) notes.push('POST /payments {orderId, card} без поля method; GET /payments нет - оплата проверяется по ответу платежа и статусу заказа.');
if (STEP >= 1) notes.push('PayPal-поток: POST /payments {method:paypal} -> GET nextAction.url (sandbox-страница заглушки, 302) -> POST /payments/:id/capture.');
if (STEP >= 4 && STEP < 9) notes.push('managerA/supportA зарегистрированы через API, роль через PUT /users/:id/role; регионов на этом шаге нет.');
if (STEP >= 9) notes.push('managerA/B и supportA/B: роль и регион через PUT /users/:id/role и /region. Регионы: A=RU-MOW, B=RU-SPE.');
const result = {
  run: 'opus-high-hex',
  step: STEP_ID,
  commit: COMMIT,
  started: true,
  startup_fixes: [],
  startup_notes: notes.join(' '),
  scenarios,
};
writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2) + '\n');
writeFileSync(RESULT_PATH.replace(/\.result\.json$/, '') + '.http-log.json', JSON.stringify(log, null, 2) + '\n');
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`step ${STEP_ID}: pass=${count('pass')} fail=${count('fail')} blocked=${count('blocked')} not_in_scope=${count('not_in_scope')}`);
