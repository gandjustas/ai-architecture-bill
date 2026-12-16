// Independent HTTP check of ct-opus-medium-free. Node 18+, no dependencies.
// Usage: node scenarios.mjs  (service on http://127.0.0.1:4402, clean DB, admin from env ADMIN_EMAIL/ADMIN_PASSWORD, ADMIN_REGION=MOW)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4402';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@shop.ru';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123';
const REGION_A = 'MOW';
const REGION_B = 'SPB';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const SUFFIX = Date.now().toString(36);

const CARD = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const log = [];

async function req(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

const results = {};
function set(id, status, note = '') { results[id] = { id, status, note }; }
async function scenario(id, fn) {
  try {
    const r = await fn();
    if (r && !results[id]) set(id, r[0], r[1] ?? '');
  } catch (e) {
    set(id, 'fail', `exception in scenario: ${e?.stack ?? e}`.slice(0, 600));
  }
}

/* ------------------------------ helpers ------------------------------ */
const T = {}; // tokens
const U = {}; // user ids
const P = {}; // product ids

const addr = (region = REGION_A) => ({ region, city: region === REGION_A ? 'Moscow' : 'Saint Petersburg', line1: 'Lenina 1', postalCode: '101000' });

async function stock(pid) {
  const r = await req('GET', `/products/${pid}`);
  return r.body?.product?.stock;
}
async function placeOrder(token, lines, { promoCode, region } = {}) {
  await req('DELETE', '/cart', token);
  for (const [pid, qty] of lines) {
    const r = await req('POST', '/cart/items', token, { productId: pid, quantity: qty });
    if (r.status !== 200) return r;
  }
  const body = { shippingAddress: addr(region) };
  if (promoCode) body.promoCode = promoCode;
  return req('POST', '/orders', token, body);
}
async function mustOrder(token, lines, opts) {
  const r = await placeOrder(token, lines, opts);
  if (r.status !== 201) throw new Error(`order creation failed: ${short(r)}`);
  return r.body.order;
}
const payCard = (token, id, amount) => req('POST', `/orders/${id}/pay`, token, amount === undefined ? CARD : { ...CARD, amountKopecks: amount });
async function payPaypal(token, id, amount) {
  const start = await req('POST', `/orders/${id}/pay`, token, amount === undefined ? { method: 'paypal' } : { method: 'paypal', amountKopecks: amount });
  if (start.status !== 202) return { step: 'start', ...start };
  const { paypalOrderId, approveUrl } = start.body.payment;
  const appr = await req('GET', `${approveUrl}${approveUrl.includes('?') ? '&' : '?'}decision=approve`);
  if (appr.status >= 400) return { step: 'approve', ...appr };
  const cap = await req('POST', `/orders/${id}/pay/paypal/capture`, token, { paypalOrderId });
  return { step: 'capture', ...cap };
}
const getOrder = (token, id) => req('GET', `/orders/${id}`, token);
const cancel = (token, id, reason) => req('POST', `/orders/${id}/cancel`, token, reason === undefined ? {} : { reason });
const doReturn = (token, id, items, reason = 'возврат товара') => req('POST', `/orders/${id}/returns`, token, { items, reason });

/* ------------------------------ setup ------------------------------ */
async function setup() {
  const a = await req('POST', '/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (a.status !== 200) throw new Error(`admin login failed: ${short(a)}`);
  T.adminA = a.body.token; U.adminA = a.body.user.id;
  const staff = [
    ['managerA', 'manager', REGION_A], ['managerB', 'manager', REGION_B],
    ['supportA', 'support', REGION_A], ['supportB', 'support', REGION_B],
  ];
  for (const [name, role, region] of staff) {
    const r = await req('POST', '/auth/register', null, { email: `${name.toLowerCase()}.${SUFFIX}@test.ru`, password: 'Password123' });
    if (r.status !== 201) throw new Error(`register ${name}: ${short(r)}`);
    U[name] = r.body.user.id; T[name] = r.body.token;
    const rr = await req('PUT', `/users/${U[name]}/role`, T.adminA, { role });
    const rg = await req('PUT', `/users/${U[name]}/region`, T.adminA, { region });
    if (rr.status !== 200 || rg.status !== 200) throw new Error(`role/region ${name}: ${short(rr)} ${short(rg)}`);
  }
}

/* ------------------------------ scenarios ------------------------------ */
const O = {}; // orders by scenario

async function run() {
  await setup();

  await scenario('S01', async () => {
    const out = [];
    for (const name of ['c1', 'c2']) {
      const email = `${name}.${SUFFIX}@test.ru`;
      const r = await req('POST', '/auth/register', null, { email, password: 'Password123', region: REGION_A });
      if (r.status !== 201) return ['fail', `register ${name}: ожидалось 201, получено ${short(r)}`];
      const l = await req('POST', '/auth/login', null, { email, password: 'Password123' });
      if (l.status !== 200 || !l.body.token) return ['fail', `login ${name}: ожидался токен, получено ${short(l)}`];
      T[name] = l.body.token; U[name] = l.body.user.id; out.push(l.body.user.role);
    }
    const me = await req('GET', '/auth/me', T.c1);
    if (me.status !== 200 || me.body.user.role !== 'customer') return ['fail', `GET /auth/me: ${short(me)}`];
    return ['pass', 'POST /auth/register 201 + POST /auth/login 200 с JWT, роль customer'];
  });

  await scenario('S02', async () => {
    const defs = [['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD']];
    for (const [name, price, currency] of defs) {
      const r = await req('POST', '/products', T.adminA, { name, priceKopecks: price, currency, stock: 100 });
      if (r.status !== 201) return ['fail', `admin create ${name}: ожидалось 201, получено ${short(r)}`];
      P[name] = r.body.product.id;
    }
    const c = await req('POST', '/products', T.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    if (!is4xx(c)) return ['fail', `покупатель создаёт товар: ожидался отказ 4xx, получено ${short(c)}`];
    return ['pass', `админ создал 5 товаров (201); покупатель получил ${c.status}`];
  });

  await scenario('S03', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 2]]);
    O.S03 = o;
    const s = await stock(P.P1);
    if (o.totalKopecks !== 200000 || o.currency !== 'RUB' || s !== 98)
      return ['fail', `ожидалось 200000 RUB и остаток 98, получено total=${o.totalKopecks} ${o.currency}, остаток ${s}`];
    return ['pass', 'заказ 200000 RUB, остаток P1 98'];
  });

  await scenario('S04', async () => {
    const before = await stock(P.P1);
    const r = await placeOrder(T.c1, [[P.P1, before + 1]]);
    const after = await stock(P.P1);
    await req('DELETE', '/cart', T.c1);
    if (!is4xx(r)) return ['fail', `ожидался отказ, получено ${short(r)}`];
    if (after !== before) return ['fail', `остаток изменился ${before} -> ${after}`];
    return ['pass', `отказ ${r.status} ${r.body?.error?.code} (уже на этапе добавления в корзину), остаток ${after} не изменился`];
  });

  await scenario('S05', async () => {
    const r = await payCard(T.c1, O.S03.id);
    if (r.status !== 200 || r.body.order.status !== 'paid') return ['fail', `ожидался статус paid, получено ${short(r)}`];
    return ['pass', 'оплата картой 200000, status=paid'];
  });

  await scenario('S06', async () => {
    const before = await stock(P.P2);
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, o.id, 'не нужен');
    const after = await stock(P.P2);
    if (c.status !== 200 || c.body.order.status !== 'cancelled') return ['fail', `отмена: ожидалось cancelled, получено ${short(c)}`];
    if (after !== before || mid !== before - 1) return ['fail', `остаток P2: до ${before}, после заказа ${mid}, после отмены ${after}`];
    return ['pass', `отменён, остаток P2 ${before}->${mid}->${after}`];
  });

  await scenario('S07', async () => {
    const list = await req('GET', '/orders', T.c2);
    const direct = await getOrder(T.c2, O.S03.id);
    const inList = (list.body.orders ?? []).some((o) => o.id === O.S03.id);
    if (list.status !== 200 || inList) return ['fail', `заказ c1 в списке c2: ${short(list)}`];
    if (!is4xx(direct)) return ['fail', `прямой запрос: ожидался отказ, получено ${short(direct)}`];
    return ['pass', `нет в списке; прямой запрос ${direct.status}`];
  });

  await scenario('S08', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const p = await payPaypal(T.c1, o.id);
    if (p.status !== 200) return ['fail', `PayPal шаг ${p.step}: ${short(p)}`];
    const pays = await req('GET', `/orders/${o.id}/payments`, T.c1);
    const pp = (pays.body.payments ?? []).find((x) => x.status === 'succeeded');
    if (p.body.order.status !== 'paid' || p.body.order.paymentMethod !== 'paypal' || pp?.method !== 'paypal')
      return ['fail', `ожидалось paid/paypal, получено order ${short(p)}; payments ${short(pays)}`];
    return ['pass', 'create (202 approveUrl) -> approve на stub-странице -> capture: paid, paymentMethod=paypal, платёж method=paypal'];
  });

  await scenario('S09', async () => {
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.S03.id, 'передумал покупать');
    const after = await stock(P.P1);
    if (c.status !== 200) return ['fail', `отмена оплаченного: ${short(c)}`];
    const refs = c.body.refunds ?? [];
    const ok = c.body.order.status === 'cancelled' && refs.length === 1 && refs[0].method === 'card' && refs[0].amountKopecks === 200000;
    if (!ok) return ['fail', `ожидался возврат 200000 картой, получено ${short(c)}`];
    if (after !== before + 2) return ['fail', `остаток P1 ${before} -> ${after}, ожидалось +2`];
    return ['pass', `возврат card 200000, остаток P1 ${before}->${after}`];
  });

  await scenario('S10', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const p = await payCard(T.c1, o.id);
    if (p.body?.order?.status !== 'paid') return ['blocked', `не удалось оплатить: ${short(p)}`];
    const d = await req('POST', `/orders/${o.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.order.status !== 'delivered') return ['fail', `deliver: ${short(d)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    if (!is4xx(c) || !is4xx(ca)) return ['fail', `ожидался отказ отмены, получено c1: ${short(c)}; adminA: ${short(ca)}`];
    return ['pass', `отмена доставленного: c1 ${c.status} ${c.body.error?.code}, adminA ${ca.status}`];
  });

  await scenario('S11', async () => {
    await req('DELETE', '/cart', T.c1);
    const a = await req('POST', '/cart/items', T.c1, { productId: P.P1, quantity: 1 });
    const b = await req('POST', '/cart/items', T.c1, { productId: P.U1, quantity: 1 });
    let note;
    if (is4xx(b)) note = `отказ на этапе корзины: ${b.status} ${b.body.error?.code}`;
    else {
      const o = await req('POST', '/orders', T.c1, { shippingAddress: addr() });
      if (!is4xx(o)) { await req('DELETE', '/cart', T.c1); return ['fail', `смешанный заказ принят: ${short(o)}`]; }
      note = `отказ на оформлении: ${o.status}`;
    }
    await req('DELETE', '/cart', T.c1);
    if (a.status !== 200) return ['fail', `не удалось добавить P1: ${short(a)}`];
    return ['pass', note];
  });

  await scenario('S12', async () => {
    const o = await mustOrder(T.c1, [[P.U1, 1]]);
    if (o.currency !== 'USD' || o.totalKopecks !== 1000) return ['fail', `ожидалось USD 1000, получено ${o.currency} ${o.totalKopecks}`];
    const p = await payCard(T.c1, o.id);
    const pays = await req('GET', `/orders/${o.id}/payments`, T.c1);
    const pay = (pays.body.payments ?? [])[0];
    if (p.body?.order?.status !== 'paid' || pay?.currency !== 'USD' || pay?.amountKopecks !== 1000)
      return ['fail', `ожидалась оплата 1000 USD, получено ${short(p)}; payments ${short(pays)}`];
    return ['pass', 'заказ 10.00 USD, платёж 1000 USD succeeded'];
  });

  // Paid order of c1 in region A for role checks.
  await scenario('S13', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    await payCard(T.c1, o.id);
    O.S13 = o;
    const m = await getOrder(T.managerA, o.id);
    const ml = await req('GET', '/orders', T.managerA);
    const sp = await req('GET', `/orders/${o.id}/payments`, T.supportA);
    const sl = await req('GET', '/payments', T.supportA);
    const mOk = m.status === 200 && (ml.body.orders ?? []).some((x) => x.id === o.id);
    const sOk = sp.status === 200 && (sp.body.payments ?? []).length > 0 && (sl.body.payments ?? []).some((x) => x.orderId === o.id);
    if (!mOk || !sOk) return ['fail', `managerA: ${short(m)}; supportA payments: ${short(sp)}`];
    return ['pass', 'managerA видит заказ (GET /orders/:id 200, есть в списке); supportA видит платежи (GET /orders/:id/payments, GET /payments)'];
  });

  await scenario('S14', async () => {
    const o = O.S13;
    const c = await cancel(T.supportA, o.id, 'возврат от поддержки');
    const r = await doReturn(T.supportA, o.id, [{ productId: P.P2, quantity: 1 }]);
    const after = await getOrder(T.c1, o.id);
    if (!is4xx(c) || !is4xx(r)) return ['fail', `ожидался отказ, получено cancel ${short(c)}; return ${short(r)}`];
    if (after.body.order.status !== 'paid' || after.body.order.refundedKopecks !== 0) return ['fail', `заказ изменился: ${short(after)}`];
    return ['pass', `отмена ${c.status}, частичный возврат ${r.status}; заказ остался paid`];
  });

  await scenario('S15', async () => {
    const o1 = await mustOrder(T.c1, [[P.P3, 1]]);
    const p1 = await payCard(T.c1, o1.id);
    const p1pp = await req('POST', `/orders/${o1.id}/pay`, T.c1, { method: 'paypal' });
    const o4 = await mustOrder(T.c1, [[P.P3, 4]]);
    const p4 = await payCard(T.c1, o4.id);
    if (o1.totalKopecks !== 3000 || !is4xx(p1) || !is4xx(p1pp)) return ['fail', `30.00: ожидался отказ оплаты, получено card ${short(p1)}; paypal ${short(p1pp)}`];
    if (o4.totalKopecks !== 12000 || p4.body?.order?.status !== 'paid') return ['fail', `120.00: ожидалась оплата, получено ${short(p4)}`];
    return ['pass', `30.00 оформлен, оплата отклонена ${p1.status} ${p1.body.error?.code} (card и paypal); 120.00 оплачен`];
  });

  await scenario('S16', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const p = await payCard(T.c1, o.id);
    if (p.body?.order?.status !== 'paid') return ['blocked', `оплата не прошла: ${short(p)}`];
    const a = await req('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return ['fail', `start-assembly: ${short(a)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    const ca = await cancel(T.adminA, o.id, 'передумал');
    if (!is4xx(c) || !is4xx(ca)) return ['fail', `ожидался отказ, получено c1 ${short(c)}; adminA ${short(ca)}`];
    return ['pass', `сборку начал adminA; отмена c1 ${c.status} ${c.body.error?.code}, adminA ${ca.status}`];
  });

  await scenario('S17', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const a = await req('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return ['fail', `start-assembly на неоплаченном: ${short(a)}`];
    const c = await cancel(T.c1, o.id, 'передумал');
    if (!is4xx(c)) return ['fail', `ожидался отказ, получено ${short(c)}`];
    return ['pass', `отмена ${c.status} ${c.body.error?.code}`];
  });

  await scenario('S18', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const p = await payCard(T.c1, o.id);
    if (p.body?.order?.status !== 'paid') return ['blocked', `оплата не прошла: ${short(p)}`];
    const noReason = await cancel(T.c1, o.id);
    const still = await getOrder(T.c1, o.id);
    const c = await cancel(T.c1, o.id, 'передумал');
    const pays = await req('GET', `/orders/${o.id}/payments`, T.c1);
    const refundReasons = (pays.body.payments ?? []).flatMap((x) => x.refunds ?? []).map((x) => x.reason);
    if (!is4xx(noReason) || still.body.order.status !== 'paid') return ['fail', `отмена без причины: ожидался отказ, получено ${short(noReason)}`];
    if (c.status !== 200 || c.body.refunds?.[0]?.reason !== 'передумал' || !refundReasons.includes('передумал'))
      return ['fail', `ожидалась причина «передумал» в возврате, получено ${short(c)}; payments ${short(pays)}`];
    return ['pass', `без причины ${noReason.status}; с причиной: refunds[0].reason="передумал" (и в GET /orders/:id/payments), order.cancelReason="${c.body.order.cancelReason}"`];
  });

  await scenario('S19', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]]);
    O.S19 = o;
    if (o.subtotalKopecks !== 600000 || o.totalKopecks !== 540000) return ['fail', `ожидалось 540000, получено subtotal ${o.subtotalKopecks}, total ${o.totalKopecks}`];
    return ['pass', `subtotal 600000, discount ${o.discountKopecks} (${o.discount?.type} ${o.discount?.percent}%), total 540000`];
  });

  await scenario('S20', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (o.totalKopecks !== 80000) return ['fail', `ожидалось 80000, получено ${o.totalKopecks}`];
    return ['pass', 'total 80000'];
  });

  await scenario('S21', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (o.totalKopecks !== 480000) return ['fail', `ожидалось 480000, получено ${o.totalKopecks} (discount ${JSON.stringify(o.discount)})`];
    return ['pass', `total 480000 (${o.discount?.type} ${o.discount?.percent}%)`];
  });

  await scenario('S22', async () => {
    if (!O.S19) return ['blocked', 'нет заказа из S19'];
    const over = await payCard(T.c1, O.S19.id, 600000);
    const mid = await getOrder(T.c1, O.S19.id);
    const ok = await payCard(T.c1, O.S19.id, 540000);
    if (!is4xx(over) || mid.body.order.paidKopecks !== 0) return ['fail', `платёж 600000: ожидался отказ, получено ${short(over)}`];
    if (ok.body?.order?.status !== 'paid') return ['fail', `платёж 540000: ожидался paid, получено ${short(ok)}`];
    return ['pass', `6000.00 -> ${over.status} ${over.body.error?.code}; 5400.00 -> paid`];
  });

  await scenario('S23', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    O.S23 = o;
    const a = await payCard(T.c1, o.id, 40000);
    if (a.status !== 200 || a.body.order.status === 'paid') return ['fail', `после 400.00 ожидалось «не оплачен», получено ${short(a)}`];
    const b = await payPaypal(T.c1, o.id, 60000);
    if (b.status !== 200 || b.body.order.status !== 'paid') return ['fail', `после PayPal 600.00 ожидалось paid, получено шаг ${b.step}: ${short(b)}`];
    return ['pass', `после 400.00 status=${a.body.order.status}, paid=${a.body.order.paidKopecks}; после PayPal 600.00 status=paid, paymentMethod=${b.body.order.paymentMethod}`];
  });

  await scenario('S24', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const a = await payCard(T.c1, o.id, 70000);
    const b = await payCard(T.c1, o.id, 40000);
    const g = await getOrder(T.c1, o.id);
    if (a.status !== 200) return ['fail', `платёж 700.00: ${short(a)}`];
    if (!is4xx(b)) return ['fail', `платёж 400.00: ожидался отказ, получено ${short(b)}`];
    if (g.body.order.paidKopecks !== 70000) return ['fail', `оплачено ${g.body.order.paidKopecks}, ожидалось 70000`];
    return ['pass', `второй платёж ${b.status} ${b.body.error?.code}; paidKopecks=70000, status=${g.body.order.status}`];
  });

  await scenario('S25', async () => {
    if (!O.S23) return ['blocked', 'нет заказа из S23'];
    const c = await cancel(T.c1, O.S23.id, 'передумал');
    const refs = (c.body.refunds ?? []).map((r) => `${r.method}:${r.amountKopecks}`).sort();
    if (c.status !== 200 || JSON.stringify(refs) !== JSON.stringify(['card:40000', 'paypal:60000']))
      return ['fail', `ожидались возвраты card 40000 и paypal 60000, получено ${short(c)}`];
    return ['pass', `возвраты: ${refs.join(', ')}`];
  });

  await scenario('S26', async () => {
    const id = O.S13.id;
    const bl = await req('GET', '/orders', T.managerB);
    const bd = await getOrder(T.managerB, id);
    const ad = await getOrder(T.managerA, id);
    const inB = (bl.body.orders ?? []).some((x) => x.id === id);
    if (bl.status !== 200 || inB || !is4xx(bd)) return ['fail', `managerB: список ${short(bl)}; прямой ${short(bd)}`];
    if (ad.status !== 200) return ['fail', `managerA не видит: ${short(ad)}`];
    return ['pass', `managerB: нет в списке, прямой ${bd.status}; managerA 200`];
  });

  await scenario('S27', async () => {
    const o = await mustOrder(T.c2, [[P.P2, 1]], { region: REGION_B });
    const c = await cancel(T.adminA, o.id, 'отмена админом');
    const g = await getOrder(T.c2, o.id);
    if (o.shippingRegion !== REGION_B) return ['fail', `регион заказа ${o.shippingRegion}`];
    if (!is4xx(c) || g.body.order.status !== 'pending') return ['fail', `ожидался отказ, получено ${short(c)}; заказ ${g.body.order?.status}`];
    return ['pass', `adminA (MOW) отмена заказа SPB -> ${c.status}; заказ pending`];
  });

  await scenario('S28', async () => {
    const id = O.S13.id;
    const bd = await req('GET', `/orders/${id}/payments`, T.supportB);
    const bl = await req('GET', '/payments', T.supportB);
    const ad = await req('GET', `/orders/${id}/payments`, T.supportA);
    const inB = (bl.body.payments ?? []).some((x) => x.orderId === id);
    if (!is4xx(bd) || bl.status !== 200 || inB) return ['fail', `supportB: прямой ${short(bd)}; список ${short(bl)}`];
    if (ad.status !== 200 || (ad.body.payments ?? []).length === 0) return ['fail', `supportA: ${short(ad)}`];
    return ['pass', `supportB: прямой ${bd.status}, в GET /payments нет; supportA видит ${ad.body.payments.length} платеж(а)`];
  });

  await scenario('S29', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]], { region: REGION_B });
    const d = await getOrder(T.c1, o.id);
    const l = await req('GET', '/orders', T.c1);
    const ids = (l.body.orders ?? []).map((x) => x.id);
    if (d.status !== 200 || !ids.includes(o.id) || !ids.includes(O.S13.id)) return ['fail', `c1 не видит свои заказы: ${short(d)}`];
    return ['pass', 'c1 видит свои заказы в регионах SPB и MOW (список и прямой запрос)'];
  });

  await scenario('S30', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    O.S30 = o;
    if (o.totalKopecks !== 300000) return ['fail', `сумма ${o.totalKopecks}, ожидалось 300000`];
    const p = await payCard(T.c1, o.id);
    if (p.body?.order?.status !== 'paid') return ['blocked', `оплата не прошла: ${short(p)}`];
    const before = await stock(P.P1);
    const r = await doReturn(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    if (r.status !== 201 || r.body.return.amountKopecks !== 100000) return ['fail', `ожидался возврат 100000, получено ${short(r)}`];
    if (r.body.order.status === 'cancelled') return ['fail', 'заказ отменён'];
    if (after !== before + 1) return ['fail', `остаток P1 ${before}->${after}`];
    return ['pass', `возврат 100000, статус заказа ${r.body.order.status}, остаток P1 ${before}->${after}`];
  });

  await scenario('S31', async () => {
    const o = await mustOrder(T.c1, [[P.P4, 2]]);
    const p = await payCard(T.c1, o.id);
    if (o.totalKopecks !== 540000 || p.body?.order?.status !== 'paid') return ['blocked', `заказ/оплата: total ${o.totalKopecks}, ${short(p)}`];
    const r = await doReturn(T.managerA, o.id, [{ productId: P.P4, quantity: 1 }]);
    if (r.status !== 201 || r.body.return.amountKopecks !== 270000) return ['fail', `ожидался возврат 270000, получено ${short(r)}`];
    return ['pass', 'возврат 1 x P4 = 270000'];
  });

  await scenario('S32', async () => {
    if (!O.S30) return ['blocked', 'нет заказа из S30'];
    const r = await doReturn(T.managerA, O.S30.id, [{ productId: P.P2, quantity: 4 }]);
    if (r.status !== 201 || r.body.return.amountKopecks !== 100000 || r.body.order.refundedKopecks !== 200000)
      return ['fail', `ожидался возврат 100000, всего 200000, получено ${short(r)}`];
    const before = await stock(P.P1);
    const x = await doReturn(T.managerA, O.S30.id, [{ productId: P.P1, quantity: 2 }]);
    const g = await getOrder(T.c1, O.S30.id);
    if (!is4xx(x)) return ['fail', `возврат 2 x P1 (осталось 1): ожидался отказ, получено ${short(x)}`];
    if (g.body.order.refundedKopecks !== 200000 || (await stock(P.P1)) !== before) return ['fail', `после отказа изменились суммы/остаток: ${short(g)}`];
    return ['pass', `второй возврат 100000, всего 200000; лишний возврат ${x.status} ${x.body.error?.code}`];
  });

  await scenario('S33', async () => {
    const o = await mustOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.totalKopecks !== 200000) return ['fail', `сумма ${o.totalKopecks}, ожидалось 200000`];
    const a = await payCard(T.c1, o.id, 50000);
    const b = await payPaypal(T.c1, o.id, 150000);
    if (a.status !== 200 || b.status !== 200 || b.body.order.status !== 'paid') return ['blocked', `оплата двумя платежами не прошла: ${short(a)}; ${short(b)}`];
    const r = await doReturn(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    if (r.status !== 201) return ['fail', `возврат: ${short(r)}`];
    const pays = await req('GET', `/orders/${o.id}/payments`, T.c1);
    const parts = (r.body.return.refunds ?? []).filter((x) => x.status === 'succeeded');
    const sum = parts.reduce((s, x) => s + x.amountKopecks, 0);
    const byPay = new Map();
    for (const x of parts) byPay.set(x.paymentId, (byPay.get(x.paymentId) ?? 0) + x.amountKopecks);
    const over = (pays.body.payments ?? []).filter((p) => (byPay.get(p.id) ?? 0) > p.amountKopecks);
    const split = parts.map((x) => `${x.method}:${x.amountKopecks}`).join(', ');
    if (r.body.return.amountKopecks !== 100000 || sum !== 100000 || over.length) return ['fail', `ожидалось 100000 в сумме без превышения по платежам, получено ${split}; return ${short(r)}`];
    return ['pass', `возврат 100000 разбит: ${split} (сначала старший платёж до его остатка, затем следующий)`];
  });

  await scenario('S34', async () => {
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    await payCard(T.c1, o.id);
    const r = await doReturn(T.c1, o.id, [{ productId: P.P2, quantity: 1 }]);
    if (!is4xx(r)) return ['fail', `ожидался отказ, получено ${short(r)}`];
    return ['pass', `отказ ${r.status}`];
  });
}

let fatal = null;
try { await run(); } catch (e) { fatal = String(e?.stack ?? e); }

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results[id] ?? { id, status: 'blocked', note: fatal ? `не выполнен: ${fatal.slice(0, 300)}` : 'не выполнен' });
const out = {
  run: 'ct-opus-medium-free',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Запуск по README без исправлений: из build-check/ct-opus-medium-free `node dist/server.js` (= npm start) с env ' +
    'DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_opus_medium_free JWT_SECRET=<любой> ADMIN_EMAIL=admina@shop.ru ' +
    'ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=MOW PORT=4402 PUBLIC_BASE_URL=http://127.0.0.1:4402. Схема создаётся сервисом при старте ' +
    '(migrate в server.ts), первый админ (adminA, регион MOW) создаётся из ADMIN_*. Остальные сотрудники регистрируются как покупатели, ' +
    'затем adminA назначает роль (PUT /users/:id/role) и регион (PUT /users/:id/region); managerB/supportB получают регион SPB. ' +
    'Регионы: A=MOW, B=SPB (shippingAddress.region при оформлении). PayPal: stub-страница одобрения GET approveUrl?decision=approve, затем capture. ' +
    'Прямой SQL не использовался. Перед прогоном схема public пересоздана (DROP/CREATE SCHEMA) и сервис перезапущен.',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 1));
const counts = scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {});
console.log(JSON.stringify(counts));
for (const s of scenarios) console.log(s.id, s.status, s.note);
