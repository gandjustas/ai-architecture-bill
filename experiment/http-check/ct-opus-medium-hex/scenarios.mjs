// Independent HTTP behaviour check for run ct-opus-medium-hex.
// Usage: node scenarios.mjs  (service must listen on BASE, DB must be clean, service started with
// ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=A)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4403';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const ADMIN = { email: 'admina@test.local', password: 'AdminPass123' };
const REGION_A = 'A';
const REGION_B = 'B';
const PASSWORD = 'Passw0rd!123';
const CARD = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };

const results = new Map();
const log = [];

async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
class Fail extends Error {}
class Blocked extends Error {}
const check = (cond, msg) => { if (!cond) throw new Fail(msg); };
const need = (cond, msg) => { if (!cond) throw new Blocked(msg); };

async function scenario(id, fn) {
  try {
    const note = await fn();
    set(id, 'pass', note ?? '');
  } catch (e) {
    if (e instanceof Fail) set(id, 'fail', e.message);
    else if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `исключение в сценарии: ${e?.stack ?? e}`);
  }
}

// ---------------------------------------------------------------- helpers
const tokens = {};
const users = {};
const products = {};

async function register(name) {
  const email = `${name.toLowerCase()}@test.local`;
  const r = await http('POST', '/auth/register', null, { email, password: PASSWORD });
  return { r, email };
}
async function login(email, password = PASSWORD) {
  const r = await http('POST', '/auth/login', null, { email, password });
  return { r, token: r.body?.token, user: r.body?.user };
}
async function stockOf(key) {
  const r = await http('GET', `/products/${products[key].id}`);
  return r.body?.stock;
}
async function clearCart(token) {
  const cart = await http('GET', '/cart', token);
  for (const it of cart.body?.items ?? []) await http('DELETE', `/cart/items/${it.productId}`, token);
}
function address(region = REGION_A) {
  return { region, city: 'City', street: 'Main st 1', postalCode: '100000' };
}
/** Fills the cart and checks out. Returns { add: [...responses], r: checkoutResponse, order }. */
async function placeOrder(token, items, { promoCode, region } = {}) {
  await clearCart(token);
  const adds = [];
  for (const [key, quantity] of items) {
    const a = await http('POST', '/cart/items', token, { productId: products[key].id, quantity });
    adds.push(a);
    if (a.status >= 400) return { adds, r: a, order: null, failedAt: 'cart' };
  }
  const body = { deliveryAddress: address(region) };
  if (promoCode !== undefined) body.promoCode = promoCode;
  const r = await http('POST', '/orders', token, body);
  return { adds, r, order: r.status === 201 ? r.body : null, failedAt: r.status === 201 ? null : 'checkout' };
}
async function payCard(token, orderId, amountKopecks) {
  const body = { ...CARD };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  return http('POST', `/orders/${orderId}/pay`, token, body);
}
/** PayPal flow: create pending payment (202, approvalUrl) then capture it. */
async function payPayPal(token, orderId, amountKopecks) {
  const body = { method: 'paypal', payerEmail: 'buyer@paypal.test' };
  if (amountKopecks !== undefined) body.amountKopecks = amountKopecks;
  const start = await http('POST', `/orders/${orderId}/pay`, token, body);
  if (start.status !== 202) return { start, capture: null };
  const capture = await http('POST', `/payments/${start.body.id}/capture`, token);
  return { start, capture };
}
const getOrder = (token, id) => http('GET', `/orders/${id}`, token);
const listOrders = (token) => http('GET', '/orders', token);
const cancel = (token, id, reason) => http('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });
async function paidOrder(token, items, opts) {
  const o = await placeOrder(token, items, opts);
  need(o.order, `не удалось оформить заказ для подготовки: ${short(o.r)}`);
  const p = await payCard(token, o.order.id);
  need(p.status === 201, `не удалось оплатить заказ для подготовки: ${short(p)}`);
  return o.order;
}

// ---------------------------------------------------------------- run
async function main() {
  const health = await http('GET', '/health');
  if (health.status !== 200) throw new Error('service is not up');

  // ---- staff setup: bootstrap admin (env ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION=A) assigns roles and regions
  const adm = await login(ADMIN.email, ADMIN.password);
  if (!adm.token) throw new Error(`admin login failed: ${short(adm.r)}`);
  tokens.adminA = adm.token;
  const staff = [
    ['managerA', 'manager', REGION_A],
    ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A],
    ['supportB', 'support', REGION_B],
  ];
  for (const [name, role, region] of staff) {
    const { r, email } = await register(name);
    if (r.status !== 201) throw new Error(`register ${name}: ${short(r)}`);
    const rr = await http('PATCH', `/users/${r.body.id}/role`, tokens.adminA, { role });
    const rg = await http('PATCH', `/users/${r.body.id}/region`, tokens.adminA, { region });
    if (rr.status !== 200 || rg.status !== 200) throw new Error(`role/region ${name}: ${short(rr)} ${short(rg)}`);
    const l = await login(email);
    tokens[name] = l.token;
    users[name] = l.user;
  }

  // S01
  await scenario('S01', async () => {
    const { r, email } = await register('c1');
    check(r.status === 201, `регистрация c1: ожидалось 201, получено ${short(r)}`);
    const l = await login(email);
    check(l.r.status === 200 && typeof l.token === 'string' && l.token.length > 0, `вход c1: ожидался токен, получено ${short(l.r)}`);
    tokens.c1 = l.token;
    users.c1 = l.user;
    const me = await http('GET', '/auth/me', tokens.c1);
    check(me.status === 200 && me.body.role === 'customer', `GET /auth/me с токеном: ${short(me)}`);
    const r2 = await register('c2');
    const l2 = await login(r2.email);
    tokens.c2 = l2.token;
    users.c2 = l2.user;
    return 'POST /auth/register 201, POST /auth/login вернул bearer-токен, /auth/me role=customer';
  });
  if (!tokens.c1 || !tokens.c2) throw new Error('customers are not available, cannot continue');

  // S02
  await scenario('S02', async () => {
    const defs = {
      P1: { name: 'P1', priceKopecks: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', priceKopecks: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', priceKopecks: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', priceKopecks: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', priceKopecks: 1000, currency: 'USD', stock: 100 },
    };
    for (const [k, d] of Object.entries(defs)) {
      const r = await http('POST', '/products', tokens.adminA, d);
      check(r.status === 201, `создание ${k} администратором: ожидалось 201, получено ${short(r)}`);
      products[k] = r.body;
    }
    const r = await http('POST', '/products', tokens.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    check(is4xx(r), `создание товара покупателем: ожидался отказ 4xx, получено ${short(r)}`);
    return `админ создал 5 товаров (201); покупатель получил ${r.status}`;
  });
  if (Object.keys(products).length < 5) {
    for (let i = 3; i <= 34; i++) {
      const id = `S${String(i).padStart(2, '0')}`;
      if (!results.has(id)) set(id, 'blocked', 'не удалось создать товары (S02)');
    }
    return;
  }

  // S03
  let s03 = null;
  await scenario('S03', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 2]]);
    check(o.order, `оформление 2 x P1: ожидалось 201, получено ${short(o.r)}`);
    check(o.order.totalKopecks === 200000 && o.order.currency === 'RUB', `сумма: ожидалось 200000 RUB, получено ${o.order.totalKopecks} ${o.order.currency}`);
    const st = await stockOf('P1');
    check(st === 98, `остаток P1: ожидалось 98, получено ${st}`);
    s03 = o.order;
    return 'totalKopecks=200000 RUB, остаток P1=98';
  });

  // S04
  await scenario('S04', async () => {
    const before = await stockOf('P1');
    const o = await placeOrder(tokens.c1, [['P1', before + 1]]);
    const after = await stockOf('P1');
    await clearCart(tokens.c1);
    check(!o.order && is4xx(o.r), `заказ ${before + 1} x P1 при остатке ${before}: ожидался отказ 4xx, получено ${short(o.r)}`);
    check(after === before, `остаток изменился: было ${before}, стало ${after}`);
    return `отказ на этапе ${o.failedAt}: ${o.r.status}; остаток ${after} не изменился`;
  });

  // S05
  let s05ok = false;
  await scenario('S05', async () => {
    need(s03, 'нет заказа из S03');
    const p = await payCard(tokens.c1, s03.id);
    check(p.status === 201 && p.body.status === 'succeeded', `оплата картой: ожидалось 201 succeeded, получено ${short(p)}`);
    const g = await getOrder(tokens.c1, s03.id);
    check(g.body?.status === 'paid', `статус заказа: ожидался paid, получено ${g.body?.status}`);
    s05ok = true;
    return `платёж 201 succeeded на ${p.body.amountKopecks}, заказ paid`;
  });

  // S06
  await scenario('S06', async () => {
    const before = await stockOf('P2');
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    check(o.order, `оформление 1 x P2: ${short(o.r)}`);
    const mid = await stockOf('P2');
    check(mid === before - 1, `остаток P2 после заказа: ожидалось ${before - 1}, получено ${mid}`);
    const c = await cancel(tokens.c1, o.order.id, 'не нужен');
    check(c.status === 200 && c.body.status === 'cancelled', `отмена: ожидалось 200 cancelled, получено ${short(c)}`);
    const after = await stockOf('P2');
    check(after === before, `остаток P2 после отмены: ожидалось ${before}, получено ${after}`);
    return `заказ отменён (причина обязательна в API, передана), остаток P2 ${before}->${mid}->${after}`;
  });

  // S07
  await scenario('S07', async () => {
    need(s03, 'нет заказа из S03');
    const l = await listOrders(tokens.c2);
    check(l.status === 200, `список заказов c2: ${short(l)}`);
    check(!l.body.some((o) => o.id === s03.id), 'заказ c1 есть в списке c2');
    const g = await getOrder(tokens.c2, s03.id);
    check(is4xx(g), `прямой запрос заказа c1 от c2: ожидался отказ, получено ${short(g)}`);
    return `нет в списке; прямой запрос ${g.status}`;
  });

  // S08
  let s08 = null;
  await scenario('S08', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    check(o.order, `оформление: ${short(o.r)}`);
    const { start, capture } = await payPayPal(tokens.c1, o.order.id);
    check(start.status === 202 && start.body.status === 'pending' && start.body.approvalUrl, `старт PayPal: ожидалось 202 pending с approvalUrl, получено ${short(start)}`);
    check(capture && capture.status === 201 && capture.body.status === 'succeeded', `capture: ожидалось 201 succeeded, получено ${capture && short(capture)}`);
    check(capture.body.method === 'paypal', `способ платежа: ${capture.body.method}`);
    const g = await getOrder(tokens.c1, o.order.id);
    check(g.body.status === 'paid', `статус заказа: ${g.body.status}`);
    const ps = await http('GET', `/orders/${o.order.id}/payments`, tokens.c1);
    check(ps.body?.[0]?.method === 'paypal', `платёж в списке: ${short(ps)}`);
    s08 = o.order;
    return 'POST /orders/:id/pay {method:paypal} -> 202 pending + approvalUrl; POST /payments/:id/capture -> 201 succeeded; заказ paid, method=paypal';
  });

  // S09
  await scenario('S09', async () => {
    need(s03 && s05ok, 'нет оплаченного заказа из S05');
    const before = await stockOf('P1');
    const c = await cancel(tokens.c1, s03.id, 'передумал');
    check(c.status === 200 && c.body.status === 'cancelled', `отмена оплаченного: ожидалось 200 cancelled, получено ${short(c)}`);
    const rf = c.body.refund;
    check(rf && rf.amountKopecks === 200000 && rf.method === 'card', `возврат: ожидалось 200000 card, получено ${JSON.stringify(rf)}`);
    const after = await stockOf('P1');
    check(after === before + 2, `остаток P1: ожидалось ${before + 2}, получено ${after}`);
    return `refund 200000 method=card, остаток P1 ${before}->${after}`;
  });

  // S10
  await scenario('S10', async () => {
    const order = await paidOrder(tokens.c1, [['P1', 1]]);
    const d = await http('POST', `/orders/${order.id}/deliver`, tokens.adminA);
    need(d.status === 200 && d.body.status === 'delivered', `отметка доставки не прошла: ${short(d)}`);
    const c = await cancel(tokens.c1, order.id, 'передумал');
    check(is4xx(c), `отмена доставленного: ожидался отказ, получено ${short(c)}`);
    const g = await getOrder(tokens.c1, order.id);
    check(g.body.status === 'delivered', `статус после попытки: ${g.body.status}`);
    return `доставка 200, отмена ${c.status}`;
  });

  // S11
  await scenario('S11', async () => {
    await clearCart(tokens.c1);
    const a1 = await http('POST', '/cart/items', tokens.c1, { productId: products.P1.id, quantity: 1 });
    need(a1.status === 201, `добавление P1: ${short(a1)}`);
    const a2 = await http('POST', '/cart/items', tokens.c1, { productId: products.U1.id, quantity: 1 });
    let note;
    if (is4xx(a2)) {
      note = `отказ при добавлении U1 в корзину: ${a2.status}`;
    } else {
      const r = await http('POST', '/orders', tokens.c1, { deliveryAddress: address() });
      check(is4xx(r), `смешение RUB+USD: ожидался отказ, корзина ${a2.status}, оформление ${short(r)}`);
      note = `отказ при оформлении: ${r.status}`;
    }
    await clearCart(tokens.c1);
    return note;
  });

  // S12
  await scenario('S12', async () => {
    const o = await placeOrder(tokens.c1, [['U1', 1]]);
    check(o.order, `оформление U1: ${short(o.r)}`);
    check(o.order.currency === 'USD' && o.order.totalKopecks === 1000, `ожидалось 1000 USD, получено ${o.order.totalKopecks} ${o.order.currency}`);
    const p = await payCard(tokens.c1, o.order.id);
    check(p.status === 201 && p.body.currency === 'USD' && p.body.amountKopecks === 1000, `платёж: ожидалось 201 1000 USD, получено ${short(p)}`);
    return 'заказ 1000 USD, платёж 201 в USD (мин. сумма для USD 2.00 по правилам сервиса)';
  });

  // S13
  await scenario('S13', async () => {
    need(s08, 'нет оплаченного заказа c1 в регионе A (S08)');
    const g = await getOrder(tokens.managerA, s08.id);
    check(g.status === 200, `managerA GET заказа c1: ожидалось 200, получено ${short(g)}`);
    const l = await listOrders(tokens.managerA);
    check(l.body.some((o) => o.id === s08.id), 'заказа c1 нет в списке managerA');
    const ps = await http('GET', `/orders/${s08.id}/payments`, tokens.supportA);
    check(ps.status === 200 && ps.body.length > 0, `supportA платежи заказа: ожидалось 200 с платежами, получено ${short(ps)}`);
    const all = await http('GET', '/payments', tokens.supportA);
    check(all.status === 200 && all.body.some((p) => p.orderId === s08.id), `supportA GET /payments: ${short(all)}`);
    return 'managerA: заказ в списке и GET 200; supportA: GET /orders/:id/payments 200 и GET /payments содержит платёж';
  });

  // S14
  await scenario('S14', async () => {
    const order = await paidOrder(tokens.c1, [['P2', 1]]);
    const r = await http('POST', `/orders/${order.id}/refunds`, tokens.supportA, { items: [{ productId: products.P2.id, quantity: 1 }], reason: 'test' });
    check(is4xx(r), `частичный возврат от supportA: ожидался отказ, получено ${short(r)}`);
    const c = await cancel(tokens.supportA, order.id, 'test');
    check(is4xx(c), `отмена с возвратом от supportA: ожидался отказ, получено ${short(c)}`);
    const g = await getOrder(tokens.c1, order.id);
    check(g.body.status === 'paid' && g.body.refundedKopecks === 0, `заказ изменился: ${g.body.status}, refunded ${g.body.refundedKopecks}`);
    return `возврат ${r.status}, отмена ${c.status} (сервис скрывает заказ от support как 404), заказ не изменён`;
  });

  // S15
  await scenario('S15', async () => {
    const o1 = await placeOrder(tokens.c1, [['P3', 1]]);
    check(o1.order && o1.order.totalKopecks === 3000, `оформление 1 x P3: ${short(o1.r)}`);
    const p1 = await payCard(tokens.c1, o1.order.id);
    check(is4xx(p1), `оплата 30.00: ожидался отказ, получено ${short(p1)}`);
    const o2 = await placeOrder(tokens.c1, [['P3', 4]]);
    check(o2.order && o2.order.totalKopecks === 12000, `оформление 4 x P3: ${short(o2.r)}`);
    const p2 = await payCard(tokens.c1, o2.order.id);
    check(p2.status === 201, `оплата 120.00: ожидалось 201, получено ${short(p2)}`);
    return `30.00 -> ${p1.status}, 120.00 -> 201`;
  });

  // S16
  await scenario('S16', async () => {
    const order = await paidOrder(tokens.c1, [['P2', 1]]);
    const a = await http('POST', `/orders/${order.id}/start-assembly`, tokens.managerA);
    need(a.status === 200, `начало сборки не прошло: ${short(a)}`);
    const c = await cancel(tokens.c1, order.id, 'передумал');
    check(is4xx(c), `отмена оплаченного после начала сборки: ожидался отказ, получено ${short(c)}`);
    const c2 = await cancel(tokens.adminA, order.id, 'передумал');
    check(is4xx(c2), `отмена админом после начала сборки: ожидался отказ, получено ${short(c2)}`);
    return `сборка начата managerA (200), отмена покупателем ${c.status}, админом ${c2.status}`;
  });

  // S17
  await scenario('S17', async () => {
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    need(o.order, `оформление: ${short(o.r)}`);
    const a = await http('POST', `/orders/${o.order.id}/start-assembly`, tokens.adminA);
    need(a.status === 200, `начало сборки не прошло: ${short(a)}`);
    const c = await cancel(tokens.c1, o.order.id, 'передумал');
    check(is4xx(c), `отмена неоплаченного после начала сборки: ожидался отказ, получено ${short(c)}`);
    return `сборка начата adminA (200), отмена ${c.status}`;
  });

  // S18
  await scenario('S18', async () => {
    const order = await paidOrder(tokens.c1, [['P2', 1]]);
    const c0 = await cancel(tokens.c1, order.id);
    check(is4xx(c0), `отмена без причины: ожидался отказ, получено ${short(c0)}`);
    const c0b = await cancel(tokens.c1, order.id, '');
    check(is4xx(c0b), `отмена с пустой причиной: ожидался отказ, получено ${short(c0b)}`);
    const c = await cancel(tokens.c1, order.id, 'передумал');
    check(c.status === 200 && c.body.status === 'cancelled', `отмена с причиной: ${short(c)}`);
    check(c.body.refund?.reason === 'передумал', `причина в возврате: ожидалось «передумал», получено ${JSON.stringify(c.body.refund)}`);
    const g = await getOrder(tokens.c1, order.id);
    check(g.body.cancellationReason === 'передумал', `cancellationReason заказа: ${g.body.cancellationReason}`);
    return `без причины ${c0.status}, пустая ${c0b.status}; с причиной 200, refund.reason и order.cancellationReason = «передумал» (возврат отдаётся только в ответе отмены)`;
  });

  // S19
  let s19 = null;
  await scenario('S19', async () => {
    const o = await placeOrder(tokens.c1, [['P4', 2]]);
    check(o.order, `оформление: ${short(o.r)}`);
    check(o.order.subtotalKopecks === 600000 && o.order.discountKopecks === 60000 && o.order.totalKopecks === 540000,
      `ожидалось subtotal 600000, скидка 60000, итог 540000; получено ${o.order.subtotalKopecks}/${o.order.discountKopecks}/${o.order.totalKopecks}`);
    s19 = o.order;
    return 'subtotal 600000, discount 60000 (volume 10%), total 540000';
  });

  // S20
  await scenario('S20', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]], { promoCode: 'SALE20' });
    check(o.order, `оформление: ${short(o.r)}`);
    check(o.order.totalKopecks === 80000, `ожидалось 80000, получено ${o.order.totalKopecks}`);
    return 'total 80000 (promo_code 20%)';
  });

  // S21
  await scenario('S21', async () => {
    const o = await placeOrder(tokens.c1, [['P4', 2]], { promoCode: 'SALE20' });
    check(o.order, `оформление: ${short(o.r)}`);
    check(o.order.totalKopecks === 480000, `ожидалось 480000, получено ${o.order.totalKopecks} (скидка ${JSON.stringify(o.order.discount)})`);
    return 'total 480000, применена одна скидка 20%';
  });

  // S22
  await scenario('S22', async () => {
    need(s19, 'нет заказа из S19');
    const p1 = await payCard(tokens.c1, s19.id, 600000);
    check(is4xx(p1), `платёж 6000.00: ожидался отказ, получено ${short(p1)}`);
    const p2 = await payCard(tokens.c1, s19.id, 540000);
    check(p2.status === 201, `платёж 5400.00: ожидалось 201, получено ${short(p2)}`);
    const g = await getOrder(tokens.c1, s19.id);
    check(g.body.status === 'paid', `статус: ${g.body.status}`);
    return `6000.00 -> ${p1.status}, 5400.00 -> 201, заказ paid`;
  });

  // S23
  let s23 = null;
  await scenario('S23', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    check(o.order, `оформление: ${short(o.r)}`);
    const p1 = await payCard(tokens.c1, o.order.id, 40000);
    check(p1.status === 201, `платёж картой 400.00: ${short(p1)}`);
    const g1 = await getOrder(tokens.c1, o.order.id);
    check(g1.body.status !== 'paid' && g1.body.paidKopecks === 40000, `после 400.00: статус ${g1.body.status}, paid ${g1.body.paidKopecks}`);
    const { start, capture } = await payPayPal(tokens.c1, o.order.id, 60000);
    check(start.status === 202 && capture?.status === 201, `PayPal 600.00: старт ${short(start)}, capture ${capture && short(capture)}`);
    const g2 = await getOrder(tokens.c1, o.order.id);
    check(g2.body.status === 'paid' && g2.body.paidKopecks === 100000, `после 600.00: статус ${g2.body.status}, paid ${g2.body.paidKopecks}`);
    s23 = o.order;
    return `после карты 400.00 статус ${g1.body.status}; после PayPal 600.00 paid`;
  });

  // S24
  await scenario('S24', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1]]);
    check(o.order, `оформление: ${short(o.r)}`);
    const p1 = await payCard(tokens.c1, o.order.id, 70000);
    check(p1.status === 201, `платёж 700.00: ${short(p1)}`);
    const p2 = await payCard(tokens.c1, o.order.id, 40000);
    check(is4xx(p2), `платёж 400.00 сверх остатка: ожидался отказ, получено ${short(p2)}`);
    const g = await getOrder(tokens.c1, o.order.id);
    check(g.body.paidKopecks === 70000 && g.body.status !== 'paid', `оплачено: ожидалось 70000, получено ${g.body.paidKopecks} (${g.body.status})`);
    return `400.00 -> ${p2.status}, paidKopecks 70000`;
  });

  // S25
  await scenario('S25', async () => {
    need(s23, 'нет заказа из S23');
    const c = await cancel(tokens.c1, s23.id, 'передумал');
    check(c.status === 200 && c.body.status === 'cancelled', `отмена: ${short(c)}`);
    const parts = c.body.refund?.refunds ?? [];
    const card = parts.filter((p) => p.method === 'card').reduce((s, p) => s + p.amountKopecks, 0);
    const pp = parts.filter((p) => p.method === 'paypal').reduce((s, p) => s + p.amountKopecks, 0);
    check(card === 40000 && pp === 60000, `ожидалось card 40000 + paypal 60000, получено ${JSON.stringify(parts)}`);
    return `refund.method=${c.body.refund.method}, card 40000 + paypal 60000`;
  });

  // S26
  await scenario('S26', async () => {
    const o = await placeOrder(tokens.c1, [['P2', 1]]);
    need(o.order, `оформление: ${short(o.r)}`);
    const lb = await listOrders(tokens.managerB);
    check(lb.status === 200 && !lb.body.some((x) => x.id === o.order.id), `managerB видит заказ региона A в списке: ${short(lb)}`);
    const gb = await getOrder(tokens.managerB, o.order.id);
    check(is4xx(gb), `managerB прямой запрос: ожидался отказ, получено ${short(gb)}`);
    const ga = await getOrder(tokens.managerA, o.order.id);
    const la = await listOrders(tokens.managerA);
    check(ga.status === 200 && la.body.some((x) => x.id === o.order.id), `managerA: GET ${ga.status}, в списке ${la.body.some((x) => x.id === o.order.id)}`);
    return `managerB: нет в списке, GET ${gb.status}; managerA: GET 200 и в списке`;
  });

  // S27
  await scenario('S27', async () => {
    const o = await placeOrder(tokens.c2, [['P2', 1]], { region: REGION_B });
    check(o.order && o.order.region === REGION_B, `c2 оформляет заказ в регион B: ${short(o.r)}`);
    const c = await cancel(tokens.adminA, o.order.id, 'админ отменяет');
    check(is4xx(c), `adminA отмена заказа региона B: ожидался отказ, получено ${short(c)}`);
    const g = await getOrder(tokens.c2, o.order.id);
    check(g.body.status === 'pending_payment', `статус заказа после попытки: ${g.body.status}`);
    return `c2 оформил заказ в регион B (201); adminA отмена -> ${c.status}`;
  });

  // S28
  await scenario('S28', async () => {
    need(s08, 'нет оплаченного заказа региона A (S08)');
    const pb = await http('GET', `/orders/${s08.id}/payments`, tokens.supportB);
    check(is4xx(pb), `supportB платежи заказа региона A: ожидался отказ, получено ${short(pb)}`);
    const allB = await http('GET', '/payments', tokens.supportB);
    check(allB.status === 200 && !allB.body.some((p) => p.orderId === s08.id), `supportB GET /payments содержит платёж региона A: ${short(allB)}`);
    const pq = await http('GET', `/payments?orderId=${s08.id}`, tokens.supportB);
    check(is4xx(pq), `supportB GET /payments?orderId: ожидался отказ, получено ${short(pq)}`);
    const pa = await http('GET', `/orders/${s08.id}/payments`, tokens.supportA);
    check(pa.status === 200 && pa.body.length > 0, `supportA: ${short(pa)}`);
    return `supportB: GET /orders/:id/payments ${pb.status}, нет в GET /payments; supportA видит`;
  });

  // S29
  await scenario('S29', async () => {
    const ob = await placeOrder(tokens.c1, [['P2', 1]], { region: REGION_B });
    check(ob.order, `оформление c1 в регион B: ${short(ob.r)}`);
    const g = await getOrder(tokens.c1, ob.order.id);
    const l = await listOrders(tokens.c1);
    check(g.status === 200, `c1 GET заказа региона B: ${short(g)}`);
    check(l.body.some((x) => x.id === ob.order.id) && (!s08 || l.body.some((x) => x.id === s08.id)), 'в списке c1 нет заказа региона B или A');
    return 'c1 видит заказы регионов A и B (список и GET 200)';
  });

  // S30
  let s30 = null;
  await scenario('S30', async () => {
    const order = await paidOrder(tokens.c1, [['P1', 2], ['P2', 4]]);
    need(order.totalKopecks === 300000 && order.discountKopecks === 0, `заказ: ожидалось 300000 без скидки, получено ${order.totalKopecks}`);
    const before = await stockOf('P1');
    const r = await http('POST', `/orders/${order.id}/refunds`, tokens.managerA, { items: [{ productId: products.P1.id, quantity: 1 }], reason: 'возврат товара' });
    check(r.status === 201, `частичный возврат managerA: ожидалось 201, получено ${short(r)}`);
    check(r.body.refund?.amountKopecks === 100000, `сумма возврата: ожидалось 100000, получено ${r.body.refund?.amountKopecks}`);
    check(r.body.status === 'paid', `статус заказа: ожидался не cancelled, получено ${r.body.status}`);
    const after = await stockOf('P1');
    check(after === before + 1, `остаток P1: ожидалось ${before + 1}, получено ${after}`);
    s30 = order;
    return `возврат 100000, заказ ${r.body.status}, остаток P1 ${before}->${after}`;
  });

  // S31
  await scenario('S31', async () => {
    const order = await paidOrder(tokens.c1, [['P4', 2]]);
    need(order.totalKopecks === 540000, `заказ: ожидалось 540000, получено ${order.totalKopecks}`);
    const r = await http('POST', `/orders/${order.id}/refunds`, tokens.managerA, { items: [{ productId: products.P4.id, quantity: 1 }], reason: 'возврат' });
    check(r.status === 201 && r.body.refund?.amountKopecks === 270000, `возврат 1 x P4: ожидалось 201 / 270000, получено ${short(r)}`);
    return 'возврат 270000';
  });

  // S32
  await scenario('S32', async () => {
    need(s30, 'нет заказа из S30');
    const r = await http('POST', `/orders/${s30.id}/refunds`, tokens.managerA, { items: [{ productId: products.P2.id, quantity: 4 }], reason: 'возврат 2' });
    check(r.status === 201 && r.body.refund?.amountKopecks === 100000, `возврат 4 x P2: ожидалось 201 / 100000, получено ${short(r)}`);
    check(r.body.refundedKopecks === 200000, `всего возвращено: ожидалось 200000, получено ${r.body.refundedKopecks}`);
    const over = await http('POST', `/orders/${s30.id}/refunds`, tokens.managerA, { items: [{ productId: products.P1.id, quantity: 2 }], reason: 'возврат 3' });
    check(is4xx(over), `возврат ещё 2 x P1 (осталось 1): ожидался отказ, получено ${short(over)}`);
    const g = await getOrder(tokens.c1, s30.id);
    check(g.body.refundedKopecks === 200000, `после отказа refundedKopecks ${g.body.refundedKopecks}`);
    return `второй возврат 100000, всего 200000; лишние 2 x P1 -> ${over.status}`;
  });

  // S33
  await scenario('S33', async () => {
    const o = await placeOrder(tokens.c1, [['P1', 1], ['P2', 4]]);
    need(o.order && o.order.totalKopecks === 200000, `заказ: ${short(o.r)}`);
    const p1 = await payCard(tokens.c1, o.order.id, 50000);
    need(p1.status === 201, `карта 500.00: ${short(p1)}`);
    const { start, capture } = await payPayPal(tokens.c1, o.order.id, 150000);
    need(start.status === 202 && capture?.status === 201, `PayPal 1500.00: ${short(start)} ${capture && short(capture)}`);
    const r = await http('POST', `/orders/${o.order.id}/refunds`, tokens.managerA, { items: [{ productId: products.P1.id, quantity: 1 }], reason: 'возврат P1' });
    check(r.status === 201, `возврат 1 x P1: ожидалось 201, получено ${short(r)}`);
    const parts = r.body.refund?.refunds ?? [];
    const sum = parts.reduce((s, p) => s + p.amountKopecks, 0);
    const paidBy = { [p1.body.id]: 50000, [start.body.id]: 150000 };
    check(sum === 100000, `сумма частей: ожидалось 100000, получено ${sum} (${JSON.stringify(parts)})`);
    for (const p of parts) check(p.amountKopecks <= (paidBy[p.paymentId] ?? 0), `по платежу ${p.paymentId} (${p.method}) возвращено ${p.amountKopecks} > оплачено ${paidBy[p.paymentId]}`);
    const ps = await http('GET', `/orders/${o.order.id}/payments`, tokens.c1);
    const dist = parts.map((p) => `${p.method} ${p.amountKopecks}`).join(' + ');
    const statuses = (ps.body ?? []).map((p) => `${p.method}:${p.status}`).join(', ');
    return `распределение: ${dist} (старые платежи первыми: карта 500.00 возвращена полностью, остаток 500.00 с PayPal); статусы платежей: ${statuses}`;
  });

  // S34
  await scenario('S34', async () => {
    const order = await paidOrder(tokens.c1, [['P2', 2]]);
    const r = await http('POST', `/orders/${order.id}/refunds`, tokens.c1, { items: [{ productId: products.P2.id, quantity: 1 }], reason: 'сам' });
    check(is4xx(r), `частичный возврат покупателем: ожидался отказ, получено ${short(r)}`);
    const g = await getOrder(tokens.c1, order.id);
    check(g.body.refundedKopecks === 0, `refundedKopecks ${g.body.refundedKopecks}`);
    return `отказ ${r.status}`;
  });
}

const startupNotes =
  'Запуск по README: npm start (node dist/main.js) из build-check/ct-opus-medium-hex с env DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_opus_medium_hex, PORT=4403, TOKEN_SECRET, ' +
  'ADMIN_EMAIL/ADMIN_PASSWORD (bootstrap-админ, описан в README) и ADMIN_REGION=A. Схема создаётся автоматически при старте (migrations.ts) на пустой базе без ошибок. ' +
  'Остальные пользователи регистрируются через POST /auth/register, роли и регионы назначает adminA через PATCH /users/:id/role и /users/:id/region. ' +
  'Регионы: "A" и "B". Прямой SQL не использовался.';

try {
  await main();
} catch (e) {
  console.error('fatal:', e);
}
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (!results.has(id)) set(id, 'blocked', 'сценарий не выполнен из-за ошибки подготовки');
}
const scenarios = [...results.values()].sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(OUT, JSON.stringify({
  run: 'ct-opus-medium-hex',
  started: true,
  startup_fixes: [],
  startup_notes: startupNotes,
  scenarios,
}, null, 2) + '\n');
writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 2));
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${count('pass')} fail ${count('fail')} blocked ${count('blocked')}`);
