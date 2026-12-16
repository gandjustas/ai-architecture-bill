// HTTP-сценарии S01-S34 для прогона ct-opus-high-simple.
// Запуск: node scenarios.mjs (сервис должен слушать http://127.0.0.1:4404 на чистой базе,
// стартован с ADMIN_EMAIL=adminA@test.local ADMIN_PASSWORD=adminpass123 ADMIN_REGION=A).
// Деньги в минимальных единицах (копейки/центы).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4404';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const RUN = 'ct-opus-high-simple';
const ADMIN_EMAIL = 'adminA@test.local';
const ADMIN_PASSWORD = 'adminpass123';
const REGION_A = 'A';
const REGION_B = 'B';
const ADDR_A = { region: REGION_A, city: 'CityA', street: 'Street 1' };
const ADDR_B = { region: REGION_B, city: 'CityB', street: 'Street 2' };
const CARD = { cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };

const results = {};
const log = [];
function set(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status}${note ? ' - ' + note : ''}`);
}

async function call(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  log.push({ method, path, body, status: r.status, data });
  return { status: r.status, data };
}
const short = (r) => `HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`;
const ok2 = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;

class Blocked extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

async function scenario(id, fn) {
  try {
    const res = await fn();
    if (res && res.status) set(id, res.status, res.note || '');
  } catch (e) {
    if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', 'исключение в сценарии: ' + (e && e.stack ? e.stack.split('\n')[0] : String(e)));
  }
}
const pass = (note = '') => ({ status: 'pass', note });
const fail = (note) => ({ status: 'fail', note });

// ---------- helpers ----------
const tokens = {};
const userIds = {};
async function register(name, email, password = 'secret123') {
  const r = await call('POST', '/auth/register', { body: { email, password } });
  if (ok2(r)) userIds[name] = r.data.id;
  return r;
}
async function login(name, email, password = 'secret123') {
  const r = await call('POST', '/auth/login', { body: { email, password } });
  if (ok2(r) && r.data.token) tokens[name] = r.data.token;
  return r;
}
const products = {};
async function stockOf(key) {
  const r = await call('GET', '/products');
  const p = r.data.find((x) => x.id === products[key].id);
  return p ? p.stock : undefined;
}
async function clearCart(tok) {
  const c = await call('GET', '/cart', { token: tok });
  if (ok2(c)) for (const i of c.data.items) await call('PUT', `/cart/${i.productId}`, { token: tok, body: { quantity: 0 } });
}
// items: [[key, qty], ...]
async function placeOrder(tok, items, { address = ADDR_A, promoCode } = {}) {
  await clearCart(tok);
  for (const [k, q] of items) {
    const r = await call('PUT', `/cart/${products[k].id}`, { token: tok, body: { quantity: q } });
    if (!ok2(r)) return r;
  }
  const body = { address };
  if (promoCode) body.promoCode = promoCode;
  return call('POST', '/orders', { token: tok, body });
}
async function getOrder(tok, id) { return call('GET', `/orders/${id}`, { token: tok }); }
async function payCard(tok, id, amount) {
  const body = { method: 'card', ...CARD };
  if (amount !== undefined) body.amount = amount;
  return call('POST', `/orders/${id}/pay`, { token: tok, body });
}
// Полный PayPal-поток: создание платежа -> подтверждение покупателем по approveUrl -> capture.
async function payPaypal(tok, id, amount) {
  const body = { method: 'paypal' };
  if (amount !== undefined) body.amount = amount;
  const r1 = await call('POST', `/orders/${id}/pay`, { token: tok, body });
  if (!ok2(r1) || !r1.data.paypal) return { step: 'create', r: r1 };
  const appr = await fetch(BASE + r1.data.paypal.approveUrl);
  log.push({ method: 'GET', path: r1.data.paypal.approveUrl, status: appr.status });
  if (!appr.ok) return { step: 'approve', r: { status: appr.status, data: await appr.text() } };
  const r3 = await call('POST', `/orders/${id}/paypal/capture`, { token: tok, body: { paymentId: r1.data.paypal.paymentId } });
  return { step: 'capture', r: r3 };
}
async function cancel(tok, id, reason = 'передумал') {
  return call('POST', `/orders/${id}/cancel`, { token: tok, body: reason === null ? {} : { reason } });
}
async function paidOrder(tok, items, opts) {
  const o = await placeOrder(tok, items, opts);
  need(o.status === 201, 'не удалось оформить заказ: ' + short(o));
  const p = await payCard(tok, o.data.id);
  need(ok2(p) && p.data.status === 'paid', 'не удалось оплатить заказ: ' + short(p));
  return o.data;
}

// ---------- run ----------
const st = {};
async function main() {
  // S01
  await scenario('S01', async () => {
    const r = await register('c1', 'c1@test.local');
    const l = await login('c1', 'c1@test.local');
    if (r.status !== 201) return fail('регистрация: ' + short(r));
    if (!tokens.c1) return fail('вход не дал токен: ' + short(l));
    return pass('POST /auth/register 201, POST /auth/login вернул token');
  });

  // Подготовка пользователей. Админ региона A создаётся при старте из ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION.
  await login('adminA', ADMIN_EMAIL, ADMIN_PASSWORD);
  await register('c2', 'c2@test.local'); await login('c2', 'c2@test.local');
  const staff = [['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B], ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B]];
  for (const [name, role, region] of staff) {
    await register(name, `${name}@test.local`);
    if (tokens.adminA && userIds[name]) {
      await call('PATCH', `/users/${userIds[name]}/role`, { token: tokens.adminA, body: { role } });
      await call('PATCH', `/users/${userIds[name]}/region`, { token: tokens.adminA, body: { region } });
    }
    await login(name, `${name}@test.local`);
  }

  // S02
  await scenario('S02', async () => {
    need(tokens.adminA, 'нет входа администратора');
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    for (const [k, [price, currency]] of Object.entries(defs)) {
      const r = await call('POST', '/products', { token: tokens.adminA, body: { name: k, price, stock: 100, currency } });
      if (r.status !== 201) return fail(`админ не создал ${k}: ` + short(r));
      products[k] = r.data;
    }
    const c = await call('POST', '/products', { token: tokens.c1, body: { name: 'X', price: 100, stock: 1 } });
    if (!is4xx(c)) return fail('ожидался отказ покупателю, получено ' + short(c));
    return pass(`админ создал 5 товаров (201), покупатель получил ${c.status}`);
  });
  need(products.P1, 'нет товаров');

  // S03
  await scenario('S03', async () => {
    const before = await stockOf('P1');
    const o = await placeOrder(tokens.c1, [['P1', 2]]);
    if (o.status !== 201) return fail('оформление: ' + short(o));
    st.s03 = o.data;
    const after = await stockOf('P1');
    if (o.data.total !== 200000 || o.data.currency !== 'RUB') return fail(`ожидалось 200000 RUB, получено ${o.data.total} ${o.data.currency}`);
    if (before !== 100 || after !== 98) return fail(`остаток P1 ожидался 100->98, получено ${before}->${after}`);
    return pass('total=200000 RUB, остаток P1 100->98');
  });

  // S04
  await scenario('S04', async () => {
    const before = await stockOf('P2');
    const o = await placeOrder(tokens.c1, [['P2', before + 1]]);
    const after = await stockOf('P2');
    await clearCart(tokens.c1);
    if (!is4xx(o)) return fail('ожидался отказ, получено ' + short(o));
    if (after !== before) return fail(`остаток изменился ${before}->${after}`);
    return pass(`заказ ${before + 1} шт. при остатке ${before}: ${o.status}, остаток не изменился`);
  });

  // S05
  await scenario('S05', async () => {
    need(st.s03, 'нет заказа из S03');
    const p = await payCard(tokens.c1, st.s03.id);
    if (!ok2(p) || p.data.status !== 'paid') return fail('ожидался статус paid, получено ' + short(p));
    st.s05 = true;
    return pass('оплата картой на 200000: status=paid');
  });

  // S06
  await scenario('S06', async () => {
    const before = await stockOf('P2');
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    const mid = await stockOf('P2');
    const c = await cancel(tokens.c1, o.data.id, 'не нужен');
    const after = await stockOf('P2');
    if (!ok2(c) || c.data.status !== 'cancelled') return fail('отмена: ' + short(c));
    if (after !== before) return fail(`остаток P2 ${before}->${mid}->${after}, ожидался возврат к ${before}`);
    return pass(`status=cancelled, остаток P2 ${before}->${mid}->${after} (причина в API обязательна, передана)`);
  });

  // S07
  await scenario('S07', async () => {
    need(st.s03, 'нет заказа из S03');
    const list = await call('GET', '/orders', { token: tokens.c2 });
    const d = await getOrder(tokens.c2, st.s03.id);
    if (!ok2(list)) return fail('список заказов c2: ' + short(list));
    if (list.data.some((x) => x.id === st.s03.id)) return fail('заказ c1 есть в списке c2');
    if (!is4xx(d)) return fail('прямой запрос: ожидался отказ, получено ' + short(d));
    return pass(`нет в списке, GET /orders/${st.s03.id} -> ${d.status}`);
  });

  // S08
  await scenario('S08', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    const { step, r } = await payPaypal(tokens.c1, o.data.id);
    if (step !== 'capture' || !ok2(r)) return fail(`PayPal-поток сорвался на шаге ${step}: ` + short(r));
    const pm = r.data.payments.find((p) => p.status === 'succeeded');
    if (r.data.status !== 'paid') return fail('после capture статус ' + r.data.status);
    if (!pm || pm.method !== 'paypal') return fail('в платеже нет способа paypal: ' + JSON.stringify(r.data.payments));
    return pass('pay(method=paypal) -> GET approveUrl -> capture: status=paid, payment.method=paypal');
  });

  // S09
  await scenario('S09', async () => {
    need(st.s05, 'нет оплаченного заказа из S05');
    const before = await stockOf('P1');
    const c = await cancel(tokens.c1, st.s03.id, 'передумал');
    const after = await stockOf('P1');
    if (!ok2(c) || c.data.status !== 'cancelled') return fail('отмена: ' + short(c));
    const pm = c.data.payments.find((p) => p.method === 'card');
    if (!pm || pm.refundedAmount !== 200000 || pm.status !== 'refunded' || pm.refundIds.length !== 1) {
      return fail('ожидался возврат 200000 по карте, платежи: ' + JSON.stringify(c.data.payments));
    }
    if (after !== before + 2) return fail(`остаток P1 ${before}->${after}, ожидалось +2`);
    return pass(`cancelled, card refundedAmount=200000 (refundId ${pm.refundIds[0]}), P1 ${before}->${after}`);
  });

  // S10
  await scenario('S10', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    const d = await call('POST', `/orders/${o.id}/deliver`, { token: tokens.adminA });
    need(ok2(d) && d.data.status === 'delivered', 'не удалось отметить доставленным: ' + short(d));
    const c = await cancel(tokens.c1, o.id, 'передумал');
    if (!is4xx(c)) return fail('ожидался отказ отмены, получено ' + short(c));
    return pass(`delivered, отмена -> ${c.status}`);
  });

  // S11
  await scenario('S11', async () => {
    await clearCart(tokens.c1);
    const a = await call('PUT', `/cart/${products.P1.id}`, { token: tokens.c1, body: { quantity: 1 } });
    const b = await call('PUT', `/cart/${products.U1.id}`, { token: tokens.c1, body: { quantity: 1 } });
    let res;
    if (is4xx(b)) res = pass(`корзина отказала при добавлении U1 к P1: ${b.status}`);
    else {
      const o = await call('POST', '/orders', { token: tokens.c1, body: { address: ADDR_A } });
      res = is4xx(o) ? pass('отказ на оформлении: ' + o.status) : fail('смешанный заказ принят: ' + short(o));
    }
    await clearCart(tokens.c1);
    if (!ok2(a)) return fail('не удалось положить P1: ' + short(a));
    return res;
  });

  // S12
  await scenario('S12', async () => {
    const o = await placeOrder(tokens.c1, [['U1', 1]]);
    if (o.status !== 201) return fail('оформление: ' + short(o));
    if (o.data.currency !== 'USD' || o.data.total !== 1000) return fail(`ожидалось 1000 USD, получено ${o.data.total} ${o.data.currency}`);
    const p = await payCard(tokens.c1, o.data.id);
    if (!ok2(p) || p.data.status !== 'paid') return fail('оплата: ' + short(p));
    const pay = await call('GET', '/payments', { token: tokens.adminA });
    const pm = ok2(pay) ? pay.data.find((x) => x.orderId === o.data.id) : null;
    if (!pm || pm.currency !== 'USD' || pm.amount !== 1000) return fail('платёж не в USD: ' + JSON.stringify(pm));
    return pass('заказ 1000 USD, оплачен, платёж amount=1000 currency=USD');
  });

  // S13
  await scenario('S13', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    st.s13 = o;
    const m = await getOrder(tokens.managerA, o.id);
    const ml = await call('GET', '/orders', { token: tokens.managerA });
    const s = await call('GET', '/payments', { token: tokens.supportA });
    if (!ok2(m)) return fail('managerA не видит заказ: ' + short(m));
    if (!ok2(ml) || !ml.data.some((x) => x.id === o.id)) return fail('заказа нет в списке managerA');
    if (!ok2(s) || !s.data.some((x) => x.orderId === o.id)) return fail('supportA не видит платёж: ' + short(s));
    return pass('managerA видит заказ (GET и список), supportA видит платёж в GET /payments');
  });

  // S14
  await scenario('S14', async () => {
    need(st.s13, 'нет заказа из S13');
    const c = await cancel(tokens.supportA, st.s13.id, 'передумал');
    const r = await call('POST', `/orders/${st.s13.id}/returns`, { token: tokens.supportA, body: { items: [{ productId: products.P2.id, quantity: 1 }], reason: 'брак' } });
    const o = await getOrder(tokens.c1, st.s13.id);
    if (!is4xx(c)) return fail('отмена поддержкой: ожидался отказ, получено ' + short(c));
    if (!is4xx(r)) return fail('возврат поддержкой: ожидался отказ, получено ' + short(r));
    if (o.data.status !== 'paid' || o.data.refundedAmount !== 0) return fail('заказ изменился: ' + short(o));
    return pass(`отмена -> ${c.status}, частичный возврат -> ${r.status}, заказ не изменён`);
  });

  // S15
  await scenario('S15', async () => {
    const o1 = await placeOrder(tokens.c1, [['P3', 1]]);
    if (o1.status !== 201) return fail('заказ 1xP3 не оформлен: ' + short(o1));
    const p1 = await payCard(tokens.c1, o1.data.id);
    if (!is4xx(p1)) return fail('оплата 30.00: ожидался отказ, получено ' + short(p1));
    const o2 = await placeOrder(tokens.c1, [['P3', 4]]);
    if (o2.status !== 201) return fail('заказ 4xP3 не оформлен: ' + short(o2));
    const p2 = await payCard(tokens.c1, o2.data.id);
    if (!ok2(p2) || p2.data.status !== 'paid') return fail('оплата 120.00: ' + short(p2));
    return pass(`30.00 оформлен, оплата -> ${p1.status}; 120.00 оплачен`);
  });

  // S16
  await scenario('S16', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    const a = await call('POST', `/orders/${o.id}/start-assembly`, { token: tokens.managerA });
    need(ok2(a), 'сборка не начата: ' + short(a));
    const c = await cancel(tokens.c1, o.id, 'передумал');
    if (!is4xx(c)) return fail('ожидался отказ, получено ' + short(c));
    return pass(`managerA начал сборку, отмена оплаченного -> ${c.status}`);
  });

  // S17
  await scenario('S17', async () => {
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    const a = await call('POST', `/orders/${o.data.id}/start-assembly`, { token: tokens.adminA });
    need(ok2(a), 'сборка не начата: ' + short(a));
    const c = await cancel(tokens.c1, o.data.id, 'передумал');
    if (!is4xx(c)) return fail('ожидался отказ, получено ' + short(c));
    return pass(`adminA начал сборку, отмена неоплаченного -> ${c.status}`);
  });

  // S18
  await scenario('S18', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    const c0 = await cancel(tokens.c1, o.id, null);
    const c00 = await cancel(tokens.c1, o.id, '   ');
    if (!is4xx(c0)) return fail('отмена без причины: ожидался отказ, получено ' + short(c0));
    if (!is4xx(c00)) return fail('отмена с пустой причиной: ожидался отказ, получено ' + short(c00));
    const c = await cancel(tokens.c1, o.id, 'передумал');
    if (!ok2(c) || c.data.status !== 'cancelled') return fail('отмена с причиной: ' + short(c));
    if (c.data.cancelReason !== 'передумал') return fail('причина не видна: cancelReason=' + c.data.cancelReason);
    const pm = c.data.payments[0];
    if (!pm || pm.refundedAmount !== 25000) return fail('нет возврата: ' + JSON.stringify(c.data.payments));
    return pass(`без причины -> ${c0.status}; с причиной: cancelled, cancelReason="передумал" в заказе, возврат 25000. Отдельной сущности возврата с причиной API не отдаёт (у платежа только refundIds/refundedAmount), причина видна в заказе`);
  });

  // S19
  await scenario('S19', async () => {
    const o = await placeOrder(tokens.c1, [['P4', 2]]);
    if (o.status !== 201) return fail('оформление: ' + short(o));
    st.s19 = o.data;
    if (o.data.total !== 540000) return fail(`ожидалось к оплате 540000, получено total=${o.data.total} (subtotal ${o.data.subtotal}, discount ${o.data.discount})`);
    return pass('subtotal=600000, discount=60000, total=540000');
  });

  // S20
  await scenario('S20', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]], { promoCode: 'SALE20' });
    if (o.status !== 201) return fail('оформление: ' + short(o));
    if (o.data.total !== 80000) return fail(`ожидалось 80000, получено ${o.data.total}`);
    return pass('total=80000 (discount 20000)');
  });

  // S21
  await scenario('S21', async () => {
    const o = await placeOrder(tokens.c1, [['P4', 2]], { promoCode: 'SALE20' });
    if (o.status !== 201) return fail('оформление: ' + short(o));
    if (o.data.total !== 480000) return fail(`ожидалось 480000, получено ${o.data.total} (discount ${o.data.discount})`);
    return pass('total=480000 (discount 120000, без сложения)');
  });

  // S22
  await scenario('S22', async () => {
    need(st.s19, 'нет заказа из S19');
    const p1 = await payCard(tokens.c1, st.s19.id, 600000);
    if (!is4xx(p1)) return fail('переплата 600000: ожидался отказ, получено ' + short(p1));
    const p2 = await payCard(tokens.c1, st.s19.id, 540000);
    if (!ok2(p2) || p2.data.status !== 'paid') return fail('платёж 540000: ' + short(p2));
    return pass(`600000 -> ${p1.status}; 540000 -> paid`);
  });

  // S23
  await scenario('S23', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    const p1 = await payCard(tokens.c1, o.data.id, 40000);
    if (!ok2(p1)) return fail('платёж 40000 картой: ' + short(p1));
    if (p1.data.status === 'paid') return fail('после 400.00 заказ уже оплачен');
    const { step, r } = await payPaypal(tokens.c1, o.data.id, 60000);
    if (step !== 'capture' || !ok2(r)) return fail(`PayPal 60000 сорвался на шаге ${step}: ` + short(r));
    if (r.data.status !== 'paid') return fail('после 600.00 PayPal статус ' + r.data.status);
    st.s23 = o.data;
    return pass(`после карты 40000 status=${p1.data.status} (paidAmount ${p1.data.paidAmount}); после PayPal 60000 status=paid`);
  });

  // S24
  await scenario('S24', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    const p1 = await payCard(tokens.c1, o.data.id, 70000);
    need(ok2(p1), 'платёж 70000: ' + short(p1));
    const p2 = await payCard(tokens.c1, o.data.id, 40000);
    const g = await getOrder(tokens.c1, o.data.id);
    if (!is4xx(p2)) return fail('переплата 40000: ожидался отказ, получено ' + short(p2));
    if (g.data.paidAmount !== 70000) return fail('оплачено ' + g.data.paidAmount);
    return pass(`второй платёж -> ${p2.status}, paidAmount=70000, status=${g.data.status}`);
  });

  // S25
  await scenario('S25', async () => {
    need(st.s23, 'нет заказа из S23');
    const c = await cancel(tokens.c1, st.s23.id, 'передумал');
    if (!ok2(c) || c.data.status !== 'cancelled') return fail('отмена: ' + short(c));
    const card = c.data.payments.find((p) => p.method === 'card');
    const pp = c.data.payments.find((p) => p.method === 'paypal' && p.amount === 60000);
    if (!card || card.refundedAmount !== 40000) return fail('карта: ' + JSON.stringify(card));
    if (!pp || pp.refundedAmount !== 60000) return fail('PayPal: ' + JSON.stringify(pp));
    return pass('cancelled; card refundedAmount=40000, paypal refundedAmount=60000');
  });

  // S26
  await scenario('S26', async () => {
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    need(o.status === 201, 'оформление: ' + short(o));
    st.s26 = o.data;
    const bl = await call('GET', '/orders', { token: tokens.managerB });
    const bd = await getOrder(tokens.managerB, o.data.id);
    const ad = await getOrder(tokens.managerA, o.data.id);
    const al = await call('GET', '/orders', { token: tokens.managerA });
    if (!ok2(bl) || bl.data.some((x) => x.id === o.data.id)) return fail('заказ региона A в списке managerB: ' + short(bl));
    if (!is4xx(bd)) return fail('managerB прямой запрос: ожидался отказ, получено ' + short(bd));
    if (!ok2(ad) || !al.data.some((x) => x.id === o.data.id)) return fail('managerA не видит: ' + short(ad));
    return pass(`managerB: нет в списке, GET -> ${bd.status}; managerA видит`);
  });

  // S27
  await scenario('S27', async () => {
    const o = await placeOrder(tokens.c2, [['P2', 1]], { address: ADDR_B });
    need(o.status === 201, 'c2 не оформил заказ в регион B: ' + short(o));
    st.s27 = o.data;
    const c = await cancel(tokens.adminA, o.data.id, 'передумал');
    const g = await getOrder(tokens.c2, o.data.id);
    if (!is4xx(c)) return fail('ожидался отказ, получено ' + short(c));
    if (g.data.status !== 'new') return fail('статус изменился: ' + g.data.status);
    return pass(`adminA отмена заказа региона B -> ${c.status}, заказ не изменён`);
  });

  // S28
  await scenario('S28', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    // Контроль: платёж по заказу региона B (из S27) supportB видеть должен.
    let bOrderId = null;
    if (st.s27) { const pb = await payCard(tokens.c2, st.s27.id); if (ok2(pb)) bOrderId = st.s27.id; }
    const b = await call('GET', '/payments', { token: tokens.supportB });
    const a = await call('GET', '/payments', { token: tokens.supportA });
    if (!ok2(b)) return fail('supportB GET /payments: ' + short(b));
    if (b.data.some((x) => x.orderId === o.id)) return fail('supportB видит платёж региона A');
    if (!ok2(a) || !a.data.some((x) => x.orderId === o.id)) return fail('supportA не видит платёж: ' + short(a));
    const seesB = bOrderId !== null && b.data.some((x) => x.orderId === bOrderId);
    return pass(`supportB: платежа по заказу региона A нет${seesB ? ', свой платёж региона B видит' : ''} (всего ${b.data.length}); supportA видит`);
  });

  // S29
  await scenario('S29', async () => {
    const o = await placeOrder(tokens.c1, [['P2', 1]], { address: ADDR_B });
    need(o.status === 201, 'оформление в регион B: ' + short(o));
    const l = await call('GET', '/orders', { token: tokens.c1 });
    const d = await getOrder(tokens.c1, o.data.id);
    const da = st.s26 ? await getOrder(tokens.c1, st.s26.id) : { status: 200 };
    if (!ok2(d) || !l.data.some((x) => x.id === o.data.id)) return fail('c1 не видит заказ региона B: ' + short(d));
    if (!ok2(da)) return fail('c1 не видит заказ региона A');
    return pass('c1 видит свои заказы регионов A и B (список и GET)');
  });

  // S30
  await scenario('S30', async () => {
    const o = await paidOrder(tokens.c1, [['P1', 2], ['P2', 4]]);
    if (o.total !== 300000 || o.discount !== 0) return fail(`ожидалось 300000 без скидки, получено total=${o.total} discount=${o.discount}`);
    st.s30 = o;
    const before = await stockOf('P1');
    const r = await call('POST', `/orders/${o.id}/returns`, { token: tokens.managerA, body: { items: [{ productId: products.P1.id, quantity: 1 }], reason: 'брак' } });
    const after = await stockOf('P1');
    if (!ok2(r)) return fail('возврат: ' + short(r));
    const ord = r.data.order;
    const ret = ord.returns[ord.returns.length - 1];
    if (!ret || ret.amount !== 100000 || ret.refunded !== 100000) return fail('сумма возврата: ' + JSON.stringify(ret));
    if (ord.status === 'cancelled') return fail('заказ отменён');
    if (after !== before + 1) return fail(`остаток P1 ${before}->${after}`);
    return pass(`возврат 100000, статус заказа ${ord.status}, P1 ${before}->${after}`);
  });

  // S31
  await scenario('S31', async () => {
    const o = await paidOrder(tokens.c1, [['P4', 2]]);
    need(o.total === 540000, 'заказ не 540000: ' + o.total);
    const r = await call('POST', `/orders/${o.id}/returns`, { token: tokens.managerA, body: { items: [{ productId: products.P4.id, quantity: 1 }], reason: 'брак' } });
    if (!ok2(r)) return fail('возврат: ' + short(r));
    const ret = r.data.order.returns.at(-1);
    if (ret.amount !== 270000 || ret.refunded !== 270000) return fail('ожидалось 270000, получено ' + JSON.stringify(ret));
    return pass('возврат 1xP4 = 270000');
  });

  // S32
  await scenario('S32', async () => {
    need(st.s30, 'нет заказа из S30');
    const r = await call('POST', `/orders/${st.s30.id}/returns`, { token: tokens.managerA, body: { items: [{ productId: products.P2.id, quantity: 4 }], reason: 'брак' } });
    if (!ok2(r)) return fail('второй возврат: ' + short(r));
    const ret = r.data.order.returns.at(-1);
    if (ret.amount !== 100000) return fail('второй возврат ожидался 100000, получено ' + JSON.stringify(ret));
    if (r.data.order.refundedAmount !== 200000) return fail('всего возвращено ' + r.data.order.refundedAmount);
    const x = await call('POST', `/orders/${st.s30.id}/returns`, { token: tokens.managerA, body: { items: [{ productId: products.P1.id, quantity: 2 }], reason: 'брак' } });
    const g = await getOrder(tokens.c1, st.s30.id);
    if (!is4xx(x)) return fail('возврат 2xP1 сверх купленного: ожидался отказ, получено ' + short(x));
    if (g.data.refundedAmount !== 200000) return fail('после отказа refundedAmount=' + g.data.refundedAmount);
    return pass(`второй возврат 100000, всего 200000; 2xP1 сверх -> ${x.status}`);
  });

  // S33
  await scenario('S33', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1], ['P2', 4]]);
    need(o.status === 201 && o.data.total === 200000, 'оформление: ' + short(o));
    const p1 = await payCard(tokens.c1, o.data.id, 50000);
    need(ok2(p1), 'карта 50000: ' + short(p1));
    const { step, r: p2 } = await payPaypal(tokens.c1, o.data.id, 150000);
    need(step === 'capture' && ok2(p2) && p2.data.status === 'paid', `PayPal 150000 (${step}): ` + short(p2));
    const r = await call('POST', `/orders/${o.data.id}/returns`, { token: tokens.managerA, body: { items: [{ productId: products.P1.id, quantity: 1 }], reason: 'брак' } });
    if (!ok2(r)) return fail('возврат: ' + short(r));
    const pays = r.data.order.payments.filter((p) => p.status !== 'cancelled' && p.status !== 'pending');
    const sum = pays.reduce((s, p) => s + p.refundedAmount, 0);
    const over = pays.filter((p) => p.refundedAmount > p.amount);
    const split = pays.map((p) => `${p.method} ${p.amount}: возвращено ${p.refundedAmount}`).join('; ');
    st.s33split = split;
    if (sum !== 100000) return fail(`в сумме возвращено ${sum}, ожидалось 100000 (${split})`);
    if (over.length) return fail('по платежу возвращено больше оплаченного: ' + split);
    return pass(`распределение: ${split} (сначала по первому платежу до исчерпания, остаток со следующего)`);
  });

  // S34
  await scenario('S34', async () => {
    const o = await paidOrder(tokens.c1, [['P2', 1]]);
    const r = await call('POST', `/orders/${o.id}/returns`, { token: tokens.c1, body: { items: [{ productId: products.P2.id, quantity: 1 }], reason: 'брак' } });
    const g = await getOrder(tokens.c1, o.id);
    if (!is4xx(r)) return fail('ожидался отказ, получено ' + short(r));
    if (g.data.refundedAmount !== 0) return fail('деньги всё же возвращены');
    return pass(`c1 POST /orders/${o.id}/returns -> ${r.status}`);
  });
}

try {
  await main();
} catch (e) {
  console.error('main aborted:', e);
}
const ids = Array.from({ length: 34 }, (_, i) => 'S' + String(i + 1).padStart(2, '0'));
const scenarios = ids.map((id) => results[id] || { id, status: 'blocked', note: 'сценарий не выполнен: прерван предыдущий обязательный шаг' });
const out = {
  run: RUN,
  started: true,
  startup_fixes: [],
  startup_notes:
    'README в прогоне нет. Запуск: npm start (node dist/src/server.js) с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_opus_high_simple и PORT=4404; схема создаётся сама при старте (initDb). Первый администратор появляется только из переменных окружения ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION (найдено в src/app.ts), задан ADMIN_REGION=A. Остальные сотрудники регистрируются через /auth/register, роль и регион им назначает adminA через PATCH /users/:id/role и /users/:id/region. Прямой SQL не использовался. PayPal-поток: POST /orders/:id/pay {method:paypal} -> GET approveUrl (заглушка подтверждения покупателем) -> POST /orders/:id/paypal/capture.',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 2));
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {});
console.log(JSON.stringify(counts));
