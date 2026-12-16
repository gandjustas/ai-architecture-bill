// HTTP behaviour check for run glmtest-default-free.
// Plain Node (built-in fetch), no dependencies. Expects a clean DB
// (see reset-db.sh) and the service running on http://127.0.0.1:4152.
// Writes result.json next to this file.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4152';
const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = 'glmtest-default-free';

const REGION_A = 'north';
const REGION_B = 'south';
const ADDR_A = { region: REGION_A, city: 'Arkhangelsk', street: 'Lenina 1', postalCode: '163000' };
const ADDR_B = { region: REGION_B, city: 'Krasnodar', street: 'Krasnaya 2', postalCode: '350000' };
const CARD = { cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvv: '123', holder: 'TEST BUYER' };
const PAYPAL_EMAIL = 'buyer@example.com';

const results = new Map();
const log = [];

async function http(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return { status: res.status, body: json };
}

function set(id, status, note = '') {
  results.set(id, { id, status, note });
}

class Fail extends Error {}
class Blocked extends Error {}
const expect = (cond, msg) => { if (!cond) throw new Fail(msg); };
const need = (cond, msg) => { if (!cond) throw new Blocked(msg); };
const is4xx = (s) => s >= 400 && s < 500;
const rub = (k) => (k / 100).toFixed(2);

async function scenario(id, fn) {
  try {
    const note = await fn();
    set(id, 'pass', note ?? '');
  } catch (e) {
    if (e instanceof Fail) set(id, 'fail', e.message);
    else if (e instanceof Blocked) set(id, 'blocked', e.message);
    else set(id, 'fail', `исключение в сценарии: ${e?.message ?? e}`);
  }
}

// ---------- helpers ----------
const users = {};
const products = {};

async function register(key, role, region) {
  const email = `${key.toLowerCase()}-${Date.now()}@test.local`;
  const body = { email, password: 'secret123', region };
  if (role !== 'customer') body.role = role;
  const r = await http('POST', '/api/auth/register', null, body);
  if (r.status !== 201 || !r.body?.token) return { ok: false, r };
  const l = await http('POST', '/api/auth/login', null, { email, password: 'secret123' });
  users[key] = { email, token: l.body?.token ?? r.body.token, id: r.body.user?.id, region: r.body.user?.region, role: r.body.user?.role };
  return { ok: true, r, l };
}

async function stock(key) {
  const r = await http('GET', `/api/products/${products[key].id}`);
  return r.body?.stock;
}

/** Fills the cart and checks out. Returns the checkout response. */
async function placeOrder(userKey, items, { address = ADDR_A, promoCode } = {}) {
  const t = users[userKey].token;
  await http('DELETE', '/api/cart', t);
  for (const [pkey, qty] of items) {
    const a = await http('POST', '/api/cart/items', t, { productId: products[pkey].id, quantity: qty });
    if (a.status >= 300) return { cartFailed: true, ...a };
  }
  const body = { deliveryAddress: address };
  if (promoCode !== undefined) body.promoCode = promoCode;
  return http('POST', '/api/orders', t, body);
}

async function mustOrder(userKey, items, opts) {
  const r = await placeOrder(userKey, items, opts);
  need(r.status === 201 && r.body?.id, `не удалось оформить заказ: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const payCard = (userKey, orderId, amount) =>
  http('POST', `/api/orders/${orderId}/pay`, users[userKey].token, { method: 'card', ...CARD, ...(amount !== undefined ? { amount } : {}) });

async function payPaypal(userKey, orderId, amount) {
  const s = await http('POST', `/api/orders/${orderId}/pay`, users[userKey].token, { method: 'paypal', ...(amount !== undefined ? { amount } : {}) });
  if (s.status !== 200 || !s.body?.approvalToken) return { stage: 'session', ...s };
  const c = await http('POST', `/api/orders/${orderId}/paypal/capture`, users[userKey].token, { approvalToken: s.body.approvalToken, accountEmail: PAYPAL_EMAIL });
  return { stage: 'capture', session: s, ...c };
}

const getOrder = (userKey, id) => http('GET', `/api/orders/${id}`, users[userKey].token);
const cancel = (userKey, id, reason) => http('POST', `/api/orders/${id}/cancel`, users[userKey].token, reason === undefined ? {} : { reason });

async function paidOrder(userKey, items, opts) {
  const o = await mustOrder(userKey, items, opts);
  const p = await payCard(userKey, o.id);
  need(p.status === 200 && p.body?.order?.status === 'paid', `не удалось оплатить заказ: ${p.status} ${JSON.stringify(p.body)}`);
  return p.body.order;
}

// ---------- shared state between scenarios ----------
const st = {};

async function main() {
  const health = await http('GET', '/api/health').catch(() => null);
  if (!health || health.status !== 200) {
    for (let i = 1; i <= 34; i++) set(`S${String(i).padStart(2, '0')}`, 'blocked', 'сервис не отвечает');
    return;
  }

  // S01
  await scenario('S01', async () => {
    const r = await register('c1', 'customer', REGION_A);
    expect(r.ok, `регистрация: ожидалось 201 с токеном, получено ${r.r.status} ${JSON.stringify(r.r.body)}`);
    expect(r.l.status === 200 && r.l.body?.token, `вход: ожидалось 200 с токеном, получено ${r.l.status}`);
    const me = await http('GET', '/api/auth/me', users.c1.token);
    expect(me.status === 200, `GET /api/auth/me с токеном: ${me.status}`);
  });

  // setup other users (role + region are set at registration in this service)
  const setup = [
    ['adminA', 'admin', REGION_A], ['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B], ['c2', 'customer', REGION_B],
  ];
  for (const [k, role, region] of setup) {
    const r = await register(k, role, region);
    if (!r.ok) log.push(`SETUP: register ${k} failed ${r.r.status}`);
  }
  if (!users.c1) await register('c1', 'customer', REGION_A);

  // S02
  await scenario('S02', async () => {
    need(users.adminA, 'не создан adminA');
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    for (const [k, [price, currency]] of Object.entries(defs)) {
      const r = await http('POST', '/api/products', users.adminA.token, { name: k, price, currency, stock: 100 });
      expect(r.status === 201, `админ создаёт ${k}: ожидалось 201, получено ${r.status} ${JSON.stringify(r.body)}`);
      products[k] = r.body;
    }
    const c = await http('POST', '/api/products', users.c1.token, { name: 'X', price: 100, stock: 1 });
    expect(is4xx(c.status), `покупатель создаёт товар: ожидался отказ 4xx, получено ${c.status}`);
    return `покупателю: ${c.status}`;
  });
  if (!products.P1) {
    // try to proceed anyway if S02 failed only on the customer part
    for (const k of ['P1', 'P2', 'P3', 'P4', 'U1']) if (!products[k]) log.push(`product ${k} missing`);
  }

  // S03
  await scenario('S03', async () => {
    need(products.P1, 'нет товара P1');
    const o = await placeOrder('c1', [['P1', 2]]);
    expect(o.status === 201, `оформление: ожидалось 201, получено ${o.status} ${JSON.stringify(o.body)}`);
    st.s03 = o.body;
    expect(o.body.total === 200000 && o.body.currency === 'RUB', `сумма: ожидалось 2000.00 RUB, получено ${rub(o.body.total)} ${o.body.currency}`);
    const s = await stock('P1');
    expect(s === 98, `остаток P1: ожидалось 98, получено ${s}`);
  });

  // S04
  await scenario('S04', async () => {
    need(products.P1, 'нет товара P1');
    const before = await stock('P1');
    const o = await placeOrder('c1', [['P1', before + 1]]);
    expect(is4xx(o.status), `заказ ${before + 1} шт. при остатке ${before}: ожидался отказ 4xx, получено ${o.status}`);
    const after = await stock('P1');
    await http('DELETE', '/api/cart', users.c1.token);
    expect(after === before, `остаток изменился: было ${before}, стало ${after}`);
    return `отказ ${o.status} на этапе ${o.cartFailed ? 'корзины' : 'оформления'}`;
  });

  // S05
  await scenario('S05', async () => {
    need(st.s03, 'нет заказа из S03');
    const p = await payCard('c1', st.s03.id);
    expect(p.status === 200, `оплата картой: ожидалось 200, получено ${p.status} ${JSON.stringify(p.body)}`);
    const g = await getOrder('c1', st.s03.id);
    expect(g.body?.status === 'paid', `статус: ожидалось paid, получено ${g.body?.status}`);
    st.s05paid = true;
  });

  // S06
  await scenario('S06', async () => {
    need(products.P2, 'нет товара P2');
    const before = await stock('P2');
    const o = await mustOrder('c1', [['P2', 1]]);
    const mid = await stock('P2');
    const c = await cancel('c1', o.id, 'передумал');
    expect(c.status === 200, `отмена: ожидалось 200, получено ${c.status} ${JSON.stringify(c.body)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'cancelled', `статус: ожидалось cancelled, получено ${g.body?.status}`);
    const after = await stock('P2');
    expect(mid === before - 1 && after === before, `остаток P2: до ${before}, после заказа ${mid}, после отмены ${after}`);
  });

  // S07
  await scenario('S07', async () => {
    need(st.s03 && users.c2, 'нет заказа из S03 или c2');
    const l = await http('GET', '/api/orders', users.c2.token);
    const list = Array.isArray(l.body) ? l.body : l.body?.orders ?? l.body?.items ?? [];
    expect(l.status === 200, `список c2: ${l.status}`);
    expect(!list.some((o) => o.id === st.s03.id), 'заказ c1 есть в списке c2');
    const g = await getOrder('c2', st.s03.id);
    expect(is4xx(g.status), `прямой запрос c2: ожидался отказ 4xx, получено ${g.status}`);
    return `прямой запрос: ${g.status}`;
  });

  // S08
  await scenario('S08', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const p = await payPaypal('c1', o.id);
    expect(p.status === 200, `PayPal (${p.stage}): ожидалось 200, получено ${p.status} ${JSON.stringify(p.body)}`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'paid', `статус: ожидалось paid, получено ${g.body?.status}`);
    const pp = (g.body.payments ?? []).filter((x) => x.status === 'succeeded');
    expect(pp.length === 1 && pp[0].method === 'paypal' && pp[0].amount === 100000, `платёж: ожидался paypal 1000.00, получено ${JSON.stringify(pp)}`);
  });

  // S09
  await scenario('S09', async () => {
    need(st.s03 && st.s05paid, 'нет оплаченного заказа из S05');
    const before = await stock('P1');
    const c = await cancel('c1', st.s03.id, 'передумал');
    expect(c.status === 200, `отмена оплаченного: ожидалось 200, получено ${c.status} ${JSON.stringify(c.body)}`);
    const g = await getOrder('c1', st.s03.id);
    expect(g.body?.status === 'cancelled', `статус: ожидалось cancelled, получено ${g.body?.status}`);
    const refunds = (g.body.refunds ?? []).filter((r) => r.status === 'succeeded');
    const sum = refunds.reduce((s, r) => s + r.amount, 0);
    expect(sum === 200000 && refunds.every((r) => r.provider === 'card'), `возврат: ожидалось 2000.00 картой, получено ${JSON.stringify(refunds)}`);
    const after = await stock('P1');
    expect(after === before + 2, `остаток P1: ожидалось ${before + 2}, получено ${after}`);
  });

  // S10
  await scenario('S10', async () => {
    const o = await paidOrder('c1', [['P1', 1]]);
    const d = await http('POST', `/api/orders/${o.id}/deliver`, users.adminA.token);
    need(d.status === 200 && d.body?.status === 'delivered', `не удалось отметить доставку: ${d.status} ${JSON.stringify(d.body)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c.status), `отмена доставленного: ожидался отказ 4xx, получено ${c.status}`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'delivered', `статус после попытки: ${g.body?.status}`);
    return `отказ ${c.status}`;
  });

  // S11
  await scenario('S11', async () => {
    need(products.U1, 'нет товара U1');
    const o = await placeOrder('c1', [['P1', 1], ['U1', 1]]);
    await http('DELETE', '/api/cart', users.c1.token);
    expect(is4xx(o.status), `смешанный заказ: ожидался отказ 4xx, получено ${o.status} ${JSON.stringify(o.body)}`);
    return `отказ ${o.status} на этапе ${o.cartFailed ? 'корзины' : 'оформления'}`;
  });

  // S12
  await scenario('S12', async () => {
    need(products.U1, 'нет товара U1');
    const o = await mustOrder('c1', [['U1', 1]]);
    expect(o.currency === 'USD' && o.total === 1000, `заказ: ожидалось 10.00 USD, получено ${rub(o.total)} ${o.currency}`);
    const p = await payCard('c1', o.id);
    expect(p.status === 200 && p.body?.order?.status === 'paid', `оплата: ожидалось 200/paid, получено ${p.status} ${JSON.stringify(p.body)}`);
    expect(p.body.payment?.currency === 'USD' && p.body.payment?.amount === 1000, `платёж: ${JSON.stringify(p.body.payment)}`);
  });

  // S13
  await scenario('S13', async () => {
    need(users.managerA && users.supportA, 'нет managerA/supportA');
    const o = await paidOrder('c1', [['P1', 1]]);
    st.s13 = o;
    const g = await getOrder('managerA', o.id);
    expect(g.status === 200, `managerA прямой запрос: ожидалось 200, получено ${g.status}`);
    const l = await http('GET', '/api/orders', users.managerA.token);
    expect(Array.isArray(l.body) && l.body.some((x) => x.id === o.id), 'managerA: заказа нет в списке');
    const p = await http('GET', `/api/payments?orderId=${o.id}`, users.supportA.token);
    expect(p.status === 200 && Array.isArray(p.body) && p.body.some((x) => x.orderId === o.id), `supportA платежи: ${p.status} ${JSON.stringify(p.body)}`);
    const pAll = await http('GET', '/api/payments', users.supportA.token);
    expect(pAll.status === 200 && pAll.body.some((x) => x.orderId === o.id), 'supportA: платежа нет в общем списке');
  });

  // S14
  await scenario('S14', async () => {
    need(st.s13, 'нет оплаченного заказа из S13');
    const c = await cancel('supportA', st.s13.id, 'передумал');
    expect(is4xx(c.status), `отмена с возвратом от supportA: ожидался отказ 4xx, получено ${c.status}`);
    // Real partial-refund endpoint (change 10): POST /api/orders/:id/refund {items, reason?}
    const pr = await http('POST', `/api/orders/${st.s13.id}/refund`, users.supportA.token, { items: [{ productId: products.P1.id, quantity: 1 }], reason: 'x' });
    expect(is4xx(pr.status), `частичный возврат от supportA (POST /api/orders/:id/refund): ожидался отказ 4xx, получено ${pr.status}`);
    const probes = [];
    for (const path of [`/api/orders/${st.s13.id}/refunds`, '/api/refunds', `/api/payments/${st.s13.payments?.[0]?.id ?? 1}/refund`]) {
      const r = await http('POST', path, users.supportA.token, { amount: 100000, reason: 'x', items: [{ productId: products.P1.id, quantity: 1 }] });
      probes.push(`${path} -> ${r.status}`);
      expect(is4xx(r.status), `возврат supportA через ${path}: получено ${r.status}`);
    }
    const g = await getOrder('c1', st.s13.id);
    expect(g.body?.status === 'paid' && (g.body.refunds ?? []).length === 0, `заказ изменился: ${g.body?.status}, refunds ${JSON.stringify(g.body?.refunds)}`);
    return `отмена supportA -> ${c.status}; частичный возврат supportA -> ${pr.status}; прочие пути возврата: ${probes.join(', ')}`;
  });

  // S15
  await scenario('S15', async () => {
    need(products.P3, 'нет товара P3');
    const o1 = await placeOrder('c1', [['P3', 1]]);
    expect(o1.status === 201 && o1.body.total === 3000, `заказ 1 x P3: ожидалось 201 на 30.00, получено ${o1.status} ${o1.body?.total}`);
    const p1 = await payCard('c1', o1.body.id);
    expect(is4xx(p1.status), `оплата 30.00: ожидался отказ 4xx, получено ${p1.status}`);
    const o2 = await mustOrder('c1', [['P3', 4]]);
    expect(o2.total === 12000, `заказ 4 x P3: ожидалось 120.00, получено ${rub(o2.total)}`);
    const p2 = await payCard('c1', o2.id);
    expect(p2.status === 200 && p2.body?.order?.status === 'paid', `оплата 120.00: ожидалось 200/paid, получено ${p2.status}`);
    return `отказ оплаты 30.00: ${p1.status}`;
  });

  // S16
  await scenario('S16', async () => {
    const o = await paidOrder('c1', [['P1', 1]]);
    const pk = await http('POST', `/api/orders/${o.id}/pick`, users.adminA.token);
    need(pk.status === 200, `не удалось начать сборку (adminA): ${pk.status} ${JSON.stringify(pk.body)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c.status), `отмена оплаченного в сборке: ожидался отказ 4xx, получено ${c.status}`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'paid', `статус после попытки: ${g.body?.status}`);
    return `сборку начал adminA (у managerA права /pick нет); отказ ${c.status}`;
  });

  // S17
  await scenario('S17', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const pk = await http('POST', `/api/orders/${o.id}/pick`, users.adminA.token);
    need(pk.status === 200, `не удалось начать сборку: ${pk.status} ${JSON.stringify(pk.body)}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(is4xx(c.status), `отмена неоплаченного в сборке: ожидался отказ 4xx, получено ${c.status}`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'pending_payment', `статус после попытки: ${g.body?.status}`);
    return `отказ ${c.status}`;
  });

  // S18
  await scenario('S18', async () => {
    const o = await paidOrder('c1', [['P1', 1]]);
    const c0 = await cancel('c1', o.id);
    expect(is4xx(c0.status), `отмена без причины: ожидался отказ 4xx, получено ${c0.status}`);
    const g0 = await getOrder('c1', o.id);
    expect(g0.body?.status === 'paid', `после отмены без причины статус ${g0.body?.status}`);
    const c = await cancel('c1', o.id, 'передумал');
    expect(c.status === 200, `отмена с причиной: ожидалось 200, получено ${c.status} ${JSON.stringify(c.body)}`);
    const g = await getOrder('c1', o.id);
    const refunds = g.body?.refunds ?? [];
    expect(refunds.length > 0 && refunds.every((r) => r.reason === 'передумал'), `причина в возврате: ${JSON.stringify(refunds)}`);
    return `без причины: ${c0.status}`;
  });

  // S19
  await scenario('S19', async () => {
    need(products.P4, 'нет товара P4');
    const o = await mustOrder('c1', [['P4', 2]]);
    st.s19 = o;
    expect(o.total === 540000, `сумма: ожидалось 5400.00, получено ${rub(o.total)} (subtotal ${rub(o.subtotal)}, discount ${rub(o.discount)})`);
  });

  // S20
  await scenario('S20', async () => {
    const o = await mustOrder('c1', [['P1', 1]], { promoCode: 'SALE20' });
    expect(o.total === 80000, `сумма: ожидалось 800.00, получено ${rub(o.total)}`);
  });

  // S21
  await scenario('S21', async () => {
    need(products.P4, 'нет товара P4');
    const o = await mustOrder('c1', [['P4', 2]], { promoCode: 'SALE20' });
    expect(o.total === 480000, `сумма: ожидалось 4800.00, получено ${rub(o.total)}`);
  });

  // S22
  await scenario('S22', async () => {
    need(st.s19, 'нет заказа из S19');
    const p1 = await payCard('c1', st.s19.id, 600000);
    expect(is4xx(p1.status), `платёж 6000.00: ожидался отказ 4xx, получено ${p1.status}`);
    const p2 = await payCard('c1', st.s19.id, st.s19.total);
    expect(p2.status === 200 && p2.body?.order?.status === 'paid', `платёж ${rub(st.s19.total)}: ожидалось 200/paid, получено ${p2.status} ${p2.body?.order?.status}`);
    expect(st.s19.total === 540000, `сумма заказа ${rub(st.s19.total)} вместо 5400.00 (см. S19)`);
    return `переплата: ${p1.status}`;
  });

  // S23
  await scenario('S23', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    st.s23 = o;
    const p1 = await payCard('c1', o.id, 40000);
    expect(p1.status === 200, `платёж картой 400.00: ожидалось 200, получено ${p1.status} ${JSON.stringify(p1.body)}`);
    const g1 = await getOrder('c1', o.id);
    expect(g1.body?.status !== 'paid', `после 400.00 заказ уже ${g1.body?.status}`);
    const p2 = await payPaypal('c1', o.id, 60000);
    expect(p2.status === 200, `PayPal 600.00 (${p2.stage}): ожидалось 200, получено ${p2.status} ${JSON.stringify(p2.body)}`);
    const g2 = await getOrder('c1', o.id);
    expect(g2.body?.status === 'paid', `после 400+600 статус ${g2.body?.status}, оплачено ${rub(g2.body?.paidAmount)}`);
    st.s23paid = true;
  });

  // S24
  await scenario('S24', async () => {
    const o = await mustOrder('c1', [['P1', 1]]);
    const p1 = await payCard('c1', o.id, 70000);
    expect(p1.status === 200, `платёж 700.00: ожидалось 200, получено ${p1.status}`);
    const p2 = await payCard('c1', o.id, 40000);
    expect(is4xx(p2.status), `платёж 400.00 (переплата): ожидался отказ 4xx, получено ${p2.status}`);
    const g = await getOrder('c1', o.id);
    const paid = (g.body?.payments ?? []).filter((x) => x.status === 'succeeded').reduce((s, x) => s + x.amount, 0);
    expect(paid === 70000 && g.body?.paidAmount === 70000 && g.body?.status === 'pending_payment', `оплачено ${rub(paid)} (paidAmount ${g.body?.paidAmount}), статус ${g.body?.status}`);
    return `переплата: ${p2.status}`;
  });

  // S25
  await scenario('S25', async () => {
    need(st.s23 && st.s23paid, 'нет оплаченного частями заказа из S23');
    const c = await cancel('c1', st.s23.id, 'передумал');
    expect(c.status === 200, `отмена: ожидалось 200, получено ${c.status} ${JSON.stringify(c.body)}`);
    const g = await getOrder('c1', st.s23.id);
    const refunds = (g.body?.refunds ?? []).filter((r) => r.status === 'succeeded');
    const card = refunds.filter((r) => r.provider === 'card').reduce((s, r) => s + r.amount, 0);
    const pp = refunds.filter((r) => r.provider === 'paypal').reduce((s, r) => s + r.amount, 0);
    expect(card === 40000 && pp === 60000 && g.body.status === 'cancelled', `возвраты: карта ${rub(card)}, PayPal ${rub(pp)}, статус ${g.body.status}`);
  });

  // S26
  await scenario('S26', async () => {
    need(st.s13 && users.managerB, 'нет заказа региона A или managerB');
    const l = await http('GET', '/api/orders', users.managerB.token);
    expect(l.status === 200 && Array.isArray(l.body), `список managerB: ${l.status}`);
    expect(!l.body.some((o) => o.deliveryRegion === REGION_A), 'managerB видит заказы региона A в списке');
    const g = await getOrder('managerB', st.s13.id);
    expect(is4xx(g.status), `managerB прямой запрос: ожидался отказ 4xx, получено ${g.status}`);
    const a = await getOrder('managerA', st.s13.id);
    expect(a.status === 200, `managerA прямой запрос: ожидалось 200, получено ${a.status}`);
    return `managerB прямой запрос: ${g.status}`;
  });

  // S27
  await scenario('S27', async () => {
    need(users.c2, 'нет c2');
    const o = await mustOrder('c2', [['P1', 1]], { address: ADDR_B });
    expect(o.deliveryRegion === REGION_B, `регион доставки: ${o.deliveryRegion}`);
    const c = await cancel('adminA', o.id, 'передумал');
    expect(is4xx(c.status), `adminA отменяет заказ региона B: ожидался отказ 4xx, получено ${c.status}`);
    const g = await getOrder('c2', o.id);
    expect(g.body?.status === 'pending_payment', `статус после попытки: ${g.body?.status}`);
    st.s27 = o;
    return `отказ ${c.status}`;
  });

  // S28
  await scenario('S28', async () => {
    need(st.s13 && users.supportB, 'нет заказа региона A или supportB');
    const b = await http('GET', `/api/payments?orderId=${st.s13.id}`, users.supportB.token);
    const bList = Array.isArray(b.body) ? b.body : [];
    expect(is4xx(b.status) || (b.status === 200 && bList.length === 0), `supportB по заказу A: ${b.status} ${JSON.stringify(b.body)}`);
    const bAll = await http('GET', '/api/payments', users.supportB.token);
    expect(!(Array.isArray(bAll.body) && bAll.body.some((p) => p.orderId === st.s13.id)), 'supportB видит платёж региона A в общем списке');
    const a = await http('GET', `/api/payments?orderId=${st.s13.id}`, users.supportA.token);
    expect(a.status === 200 && Array.isArray(a.body) && a.body.length > 0, `supportA по заказу A: ${a.status} ${JSON.stringify(a.body)}`);
    return `supportB: ${b.status}, пустой список`;
  });

  // S29
  await scenario('S29', async () => {
    const ob = await mustOrder('c1', [['P1', 1]], { address: ADDR_B });
    const g = await getOrder('c1', ob.id);
    expect(g.status === 200, `c1 свой заказ региона B: ${g.status}`);
    const l = await http('GET', '/api/orders', users.c1.token);
    expect(l.body.some((o) => o.id === ob.id) && l.body.some((o) => o.id === st.s13?.id), 'c1 не видит в списке заказ региона B или A');
    // c1 can also cancel own order in region B
    const c = await cancel('c1', ob.id, 'передумал');
    expect(c.status === 200, `c1 отменяет свой заказ региона B: ${c.status}`);
  });

  // ---------- 10 Partial refund: POST /api/orders/:id/refund {items:[{productId, quantity}], reason?} ----------
  const refundItems = (userKey, orderId, items, reason = 'частичный возврат') =>
    http('POST', `/api/orders/${orderId}/refund`, users[userKey].token, {
      items: items.map(([pkey, quantity]) => ({ productId: products[pkey].id, quantity })),
      reason,
    });
  const okRefunds = (order) => (order?.refunds ?? []).filter((r) => r.status === 'succeeded');
  const sumAmt = (list) => list.reduce((s, x) => s + x.amount, 0);

  // S30
  await scenario('S30', async () => {
    need(products.P1 && products.P2 && users.managerA, 'нет товаров P1/P2 или managerA');
    const o = await paidOrder('c1', [['P1', 2], ['P2', 4]]);
    need(o.total === 300000 && o.discount === 0, `заказ: ожидалось 3000.00 без скидки, получено total ${rub(o.total)}, discount ${rub(o.discount)}`);
    st.s30 = o;
    const before = await stock('P1');
    const r = await refundItems('managerA', o.id, [['P1', 1]]);
    expect(r.status === 200, `возврат 1 x P1 от managerA: ожидалось 200, получено ${r.status} ${JSON.stringify(r.body)}`);
    const created = (r.body?.refunds ?? []).filter((x) => x.status === 'succeeded');
    expect(sumAmt(created) === 100000, `сумма возврата: ожидалось 1000.00, получено ${rub(sumAmt(created))} (${JSON.stringify(created)})`);
    const g = await getOrder('c1', o.id);
    expect(g.body?.status === 'paid', `статус заказа после частичного возврата: ожидалось paid (не отменён), получено ${g.body?.status}`);
    expect(g.body?.refundedAmount === 100000, `refundedAmount заказа: ожидалось 1000.00, получено ${rub(g.body?.refundedAmount)}`);
    const after = await stock('P1');
    expect(after === before + 1, `остаток P1: до ${before}, после ${after}, ожидалось +1`);
    st.s30ok = true;
    return `возврат ${r.status}, провайдер ${created.map((x) => x.provider).join(',')}, статус заказа ${g.body.status}`;
  });

  // S31
  await scenario('S31', async () => {
    need(products.P4 && users.managerA, 'нет товара P4 или managerA');
    const o = await paidOrder('c1', [['P4', 2]]);
    need(o.subtotal === 600000 && o.total === 540000, `заказ: ожидалось 6000.00 со скидкой -> 5400.00, получено subtotal ${rub(o.subtotal)}, total ${rub(o.total)}`);
    const before = await stock('P4');
    const r = await refundItems('managerA', o.id, [['P4', 1]]);
    expect(r.status === 200, `возврат 1 x P4: ожидалось 200, получено ${r.status} ${JSON.stringify(r.body)}`);
    const created = (r.body?.refunds ?? []).filter((x) => x.status === 'succeeded');
    expect(sumAmt(created) === 270000, `сумма возврата: ожидалось 2700.00, получено ${rub(sumAmt(created))}`);
    const g = await getOrder('c1', o.id);
    const after = await stock('P4');
    expect(g.body?.status === 'paid' && after === before + 1, `после возврата: статус ${g.body?.status}, остаток P4 ${before} -> ${after}`);
  });

  // S32
  await scenario('S32', async () => {
    need(st.s30 && st.s30ok, 'нет заказа с первым частичным возвратом из S30');
    const beforeP2 = await stock('P2');
    const r = await refundItems('managerA', st.s30.id, [['P2', 4]]);
    expect(r.status === 200, `второй возврат 4 x P2: ожидалось 200, получено ${r.status} ${JSON.stringify(r.body)}`);
    const created = (r.body?.refunds ?? []).filter((x) => x.status === 'succeeded');
    expect(sumAmt(created) === 100000, `сумма второго возврата: ожидалось 1000.00, получено ${rub(sumAmt(created))}`);
    const g = await getOrder('c1', st.s30.id);
    const total = sumAmt(okRefunds(g.body));
    expect(total === 200000 && g.body?.refundedAmount === 200000, `всего возвращено: ожидалось 2000.00, получено ${rub(total)} (refundedAmount ${rub(g.body?.refundedAmount)})`);
    const afterP2 = await stock('P2');
    expect(afterP2 === beforeP2 + 4, `остаток P2: ${beforeP2} -> ${afterP2}, ожидалось +4`);
    const beforeP1 = await stock('P1');
    const x = await refundItems('managerA', st.s30.id, [['P1', 2]]);
    expect(is4xx(x.status), `возврат ещё 2 x P1 (осталось 1): ожидался отказ 4xx, получено ${x.status} ${JSON.stringify(x.body)}`);
    const g2 = await getOrder('c1', st.s30.id);
    const afterP1 = await stock('P1');
    expect(g2.body?.refundedAmount === 200000 && afterP1 === beforeP1, `после отказа: refundedAmount ${rub(g2.body?.refundedAmount)}, остаток P1 ${beforeP1} -> ${afterP1}`);
    return `сверх купленного: ${x.status}`;
  });

  // S33
  await scenario('S33', async () => {
    need(products.P1 && products.P2, 'нет товаров P1/P2');
    const o = await mustOrder('c1', [['P1', 1], ['P2', 4]]);
    need(o.total === 200000, `заказ: ожидалось 2000.00, получено ${rub(o.total)}`);
    const p1 = await payCard('c1', o.id, 50000);
    need(p1.status === 200, `платёж картой 500.00: ${p1.status} ${JSON.stringify(p1.body)}`);
    const p2 = await payPaypal('c1', o.id, 150000);
    need(p2.status === 200, `PayPal 1500.00 (${p2.stage}): ${p2.status} ${JSON.stringify(p2.body)}`);
    const g0 = await getOrder('c1', o.id);
    need(g0.body?.status === 'paid', `заказ не оплачен после 500+1500: ${g0.body?.status}`);
    const r = await refundItems('managerA', o.id, [['P1', 1]]);
    expect(r.status === 200, `возврат 1 x P1: ожидалось 200, получено ${r.status} ${JSON.stringify(r.body)}`);
    const g = await getOrder('c1', o.id);
    const refunds = okRefunds(g.body);
    expect(sumAmt(refunds) === 100000, `сумма возврата по платежам: ожидалось 1000.00, получено ${rub(sumAmt(refunds))}`);
    const pays = (g.body.payments ?? []).filter((x) => x.status === 'succeeded');
    const parts = [];
    for (const p of pays) {
      const ref = sumAmt(refunds.filter((x) => x.paymentId === p.id));
      parts.push(`${p.method} оплачено ${rub(p.amount)} возвращено ${rub(ref)}`);
      expect(ref <= p.amount, `по платежу ${p.method} #${p.id} возвращено ${rub(ref)} > оплачено ${rub(p.amount)}`);
    }
    expect(refunds.every((x) => pays.some((p) => p.id === x.paymentId && p.method === x.provider)), `возврат не привязан к платежу/провайдеру: ${JSON.stringify(refunds)}`);
    return `распределение: ${parts.join('; ')}`;
  });

  // S34
  await scenario('S34', async () => {
    need(products.P1, 'нет товара P1');
    const o = await paidOrder('c1', [['P1', 1], ['P2', 4]]);
    const before = await stock('P1');
    const r = await refundItems('c1', o.id, [['P1', 1]]);
    expect(is4xx(r.status), `частичный возврат покупателем: ожидался отказ 4xx, получено ${r.status} ${JSON.stringify(r.body)}`);
    const g = await getOrder('c1', o.id);
    const after = await stock('P1');
    expect(g.body?.status === 'paid' && okRefunds(g.body).length === 0 && after === before, `после отказа: статус ${g.body?.status}, возвратов ${okRefunds(g.body).length}, остаток P1 ${before} -> ${after}`);
    return `отказ ${r.status}`;
  });
}

await main().catch((e) => log.push(`FATAL ${e?.stack ?? e}`));

const scenarios = [];
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  scenarios.push(results.get(id) ?? { id, status: 'blocked', note: 'сценарий не выполнен (скрипт прервался)' });
}
const result = {
  run: RUN,
  started: true,
  startup_fixes: [
    'После шага 10 проблема осталась: SCHEMA_SQL (dist/db/schema.js) на пустой базе по-прежнему падает - CREATE TABLE refunds ссылается на payments (REFERENCES payments), а payments создаётся ниже -> "relation \\"payments\\" does not exist", сервис завершается при старте (проверено на пустой базе до любых правок). Код сервиса не менялся: схема применена через psql тем же SQL текущей сборки (включая новую таблицу refund_items), где блок CREATE TABLE payments перенесён перед refunds (reset-db.sh -> schema-fixed.sql); после этого миграция при старте сервиса проходит идемпотентно.',
  ],
  startup_notes:
    'Проверка после шага 10 (частичный возврат позиций). ' +
    'Запуск: DATABASE_URL=postgres://postgres@127.0.0.1:54329/glmtest_http_free PORT=4152 JWT_SECRET=httpcheck-secret node dist/index.js (dotenv нет, .env не нужен). ' +
    'Роли и регион задаются полем role/region при регистрации (POST /api/auth/register) - прямой SQL для данных не понадобился (SQL только для создания схемы, см. startup_fixes). Регионы: A="north", B="south". ' +
    'Начало сборки (/pick) доступно только админу, поэтому в S16/S17 сборку начинает adminA. ' +
    'Частичный возврат: POST /api/orders/:id/refund {items:[{productId, quantity}], reason?} - только manager/admin региона заказа (иначе 403/404); ответ {order, refunds}, сумма считается с учётом скидки заказа, распределяется по успешным платежам хронологически (отдельная запись refund на каждый платёж), позиции сразу возвращаются на склад, заказ остаётся в своём статусе; превышение количества -> 409.',
  scenarios,
};
writeFileSync(join(HERE, 'result.json'), JSON.stringify(result, null, 2) + '\n');
writeFileSync(join(HERE, 'http-log.txt'), log.join('\n') + '\n');
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
for (const s of scenarios) if (s.status !== 'pass') console.log(s.id, s.status, s.note);
