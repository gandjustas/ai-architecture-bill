// Runs S01-S34 from http-check/SCENARIOS.md against the astra63-medium-free service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:5761, schema.sql applied to a clean DB)
// Setup that the service does not offer over HTTP is done with psql:
//  - staff roles: README says to register an account and UPDATE users SET role=..., region=... in PostgreSQL.
// Products P1..P4, U1 are created through POST /products by adminA.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5761';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:54329/cxh_astra63_medium_free';
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'RU-MOW';
const RB = 'RU-SPE';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

const results = new Map();
const log = [];
let current = 'setup';
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
function sql(statement) {
  return execFileSync(PSQL, ['--dbname=' + DATABASE_URL, '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], {
    encoding: 'utf8', env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
  }).trim();
}

const T = {};
const P = {};
function who(token) { return Object.keys(T).find((k) => T[k] === token) ?? (token ? 'unknown' : 'anonymous'); }
async function api(method, path, token, body, as) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ scenario: current, as: as ?? who(token), method, path, body: body ?? undefined, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const num = (v) => Number(v);

async function registerLogin(key, email, region) {
  const r = await api('POST', '/auth/register', null, { email, password: PWD, region }, key);
  const l = await api('POST', '/auth/login', null, { email, password: PWD }, key);
  if (l.status === 200 && l.body.token) T[key] = l.body.token;
  return { r, l };
}
const addr = (region) => ({ region, city: 'Тестоград', line1: 'ул. Тестовая, д. 1' });

async function stock(pid) {
  const r = await api('GET', '/products?limit=100', null);
  const v = Array.isArray(r.body) ? r.body.find((p) => p.id === pid)?.stock : undefined;
  return v === undefined ? undefined : Number(v);
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const i of Array.isArray(c.body) ? c.body : []) await api('DELETE', `/cart/items/${i.product_id}`, tok);
}
const putCart = (tok, pid, q) => api('PUT', `/cart/items/${pid}`, tok, { quantity: q });
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await putCart(tok, pid, q);
    if (!is2xx(c)) return c;
  }
  const body = { delivery_address: addr(region) };
  if (promo) body.promo_code = promo;
  return api('POST', '/orders', tok, body);
}
function payCard(tok, oid, amount) {
  const b = { method: 'card', card_token: 'card_success' };
  if (amount !== undefined) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
function payPaypal(tok, oid, amount) {
  const b = { method: 'paypal', approval_token: 'paypal_success' };
  if (amount !== undefined) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
const getOrder = (tok, oid) => api('GET', `/orders/${oid}`, tok);
const listOrders = async (tok) => {
  const l = await api('GET', '/orders?limit=100', tok);
  return { status: l.status, rows: Array.isArray(l.body) ? l.body : [] };
};
async function paymentsOf(tok, oid) {
  const l = await api('GET', '/payments?limit=100', tok);
  return { status: l.status, rows: Array.isArray(l.body) ? l.body.filter((p) => p.order_id === oid) : [] };
}
const cancel = (tok, oid, reason = 'передумал') => api('POST', `/orders/${oid}/cancel`, tok, reason === null ? {} : { reason });
const refund = (tok, oid, items, reason = 'возврат') => api('POST', `/orders/${oid}/refunds`, tok, { items, reason });
function refundedByMethod(order) {
  const out = { card: 0, paypal: 0 };
  for (const p of order.payments ?? []) out[p.payment_method] += num(p.refunded_kopecks);
  return out;
}
async function paidOrder(tok, lines, opts) {
  const o = await makeOrder(tok, lines, opts);
  if (o.status !== 201) return { o, p: o };
  const p = await payCard(tok, o.body.id);
  return { o, p };
}

async function step(id, fn) {
  current = id;
  try { await fn(); } catch (e) { set(id, 'fail', `исключение в скрипте/сервисе: ${e.message}`); }
}
const ctx = {};

async function main() {
  // ---------- setup: staff (register via API, role via SQL as README prescribes) ----------
  const staff = {
    adminA: ['admin', RA], managerA: ['manager', RA], managerB: ['manager', RB],
    supportA: ['support', RA], supportB: ['support', RB],
  };
  for (const [k, [role, region]] of Object.entries(staff)) {
    const email = `${k.toLowerCase()}-${SUF}@test.local`;
    const { l } = await registerLogin(k, email, region);
    if (!T[k]) throw new Error(`staff login ${k}: ${brief(l)}`);
    sql(`UPDATE users SET role='${role}', region='${region}' WHERE email='${email}'`);
  }

  await step('S01', async () => {
    const a = await registerLogin('c1', `c1-${SUF}@test.local`, RA);
    const b = await registerLogin('c2', `c2-${SUF}@test.local`, RB);
    if (a.r.status === 201 && b.r.status === 201 && T.c1 && T.c2)
      set('S01', 'pass', `register 201 (role=${a.r.body.role}), login 200 с Bearer-токеном`);
    else set('S01', 'fail', `register ${brief(a.r)}; login ${brief(a.l)}`);
  });

  await step('S02', async () => {
    const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
    let ra;
    for (const [k, [price, cur]] of Object.entries(defs)) {
      const r = await api('POST', '/products', T.adminA, { name: `${k}-${SUF}`, price_kopecks: price, currency: cur, stock: 100 });
      if (k === 'P1') ra = r;
      if (is2xx(r)) P[k] = r.body.id;
    }
    const rc = await api('POST', '/products', T.c1, { name: 'X', price_kopecks: 100, currency: 'RUB', stock: 1 });
    const have = Object.keys(defs).every((k) => P[k]);
    if (have && ra.status === 201 && is4xx(rc)) set('S02', 'pass', `админ POST /products ${ra.status} (все 5 товаров созданы); покупатель ${rc.status}`);
    else set('S02', 'fail', `админ ${brief(ra)}; покупатель ${brief(rc)}`);
    if (!have) throw new Error('товары не созданы');
  });

  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (r.status === 201) ctx.o3 = r.body.id;
    if (r.status === 201 && num(r.body.total_kopecks) === 200000 && r.body.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', `total_kopecks=200000 RUB, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  await step('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c1);
    const rc = await putCart(T.c1, P.P2, before + 1);
    let ro = null;
    if (is2xx(rc)) ro = await api('POST', '/orders', T.c1, { delivery_address: addr(RA) });
    // второй путь: в корзине допустимое количество, затем остаток уменьшается, оформление должно отказать
    await clearCart(T.c1);
    const rc2 = await putCart(T.c1, P.P2, before);
    await api('PATCH', `/products/${P.P2}`, T.adminA, { stock: before - 50 });
    const ro2 = await api('POST', '/orders', T.c1, { delivery_address: addr(RA) });
    const mid = await stock(P.P2);
    await api('PATCH', `/products/${P.P2}`, T.adminA, { stock: before });
    await clearCart(T.c1);
    const after = await stock(P.P2);
    if ((is4xx(rc) || (ro && is4xx(ro))) && is4xx(ro2) && mid === before - 50 && after === before)
      set('S04', 'pass', `корзина ${before + 1} x P2 -> ${rc.status} "${rc.body?.error ?? ''}"; оформление при уменьшенном остатке -> ${ro2.status}; остаток не менялся заказом (${before}->${mid}->${after}, правки остатка делал админ через PATCH и вернул)`);
    else set('S04', 'fail', `корзина ${brief(rc)}, заказ ${ro ? brief(ro) : '-'}; корзина2 ${rc2.status}, заказ2 ${brief(ro2)}, остаток ${before}->${mid}->${after}`);
  });

  await step('S05', async () => {
    const r = await payCard(T.c1, ctx.o3);
    if (is2xx(r) && r.body.status === 'paid' && num(r.body.paid_kopecks) === 200000)
      set('S05', 'pass', `pay card 200 status=paid, paid_kopecks=200000`);
    else set('S05', 'fail', brief(r));
  });

  await step('S06', async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = o.status === 201 ? await cancel(T.c1, o.body.id) : o;
    const after = await stock(P.P2);
    if (o.status === 201 && is2xx(c) && c.body.status === 'cancelled' && mid === before - 1 && after === before)
      set('S06', 'pass', `остаток P2 ${before}->${mid}->${after}, статус cancelled`);
    else set('S06', 'fail', `заказ ${brief(o)}; отмена ${brief(c)}; остаток ${before}->${mid}->${after}`);
  });

  await step('S07', async () => {
    const l = await listOrders(T.c2);
    const d = await getOrder(T.c2, ctx.o3);
    if (l.status === 200 && !l.rows.some((o) => o.id === ctx.o3) && is4xx(d))
      set('S07', 'pass', `в списке c2 заказа нет, GET /orders/:id -> ${d.status}`);
    else set('S07', 'fail', `список ${l.status} содержит=${l.rows.some((o) => o.id === ctx.o3)}, прямой ${brief(d)}`);
  });

  await step('S08', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = o.status === 201 ? await payPaypal(T.c1, o.body.id) : o;
    if (o.status === 201) ctx.o8 = o.body.id;
    if (is2xx(p) && p.body.status === 'paid' && p.body.payments?.length === 1 && p.body.payments[0].payment_method === 'paypal')
      set('S08', 'pass', 'PayPal-поток: один запрос pay с method=paypal, approval_token=paypal_success (create+capture внутри сервиса), статус paid, payments[0].payment_method=paypal');
    else set('S08', 'fail', `заказ ${brief(o)}; оплата ${brief(p)}`);
  });

  await step('S09', async () => {
    const before = await stock(P.P1);
    const c = await cancel(T.c1, ctx.o3, 'передумал');
    const after = await stock(P.P1);
    const rb = c.status === 200 ? refundedByMethod(c.body) : null;
    if (is2xx(c) && c.body.status === 'cancelled' && rb.card === 200000 && rb.paypal === 0 && num(c.body.refunded_kopecks) === 200000 && after === before + 2)
      set('S09', 'pass', `отмена 200, возврат 200000 через card, остаток P1 ${before}->${after}`);
    else set('S09', 'fail', `${brief(c)}; остаток ${before}->${after}`);
  });

  await step('S10', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P2, 1]]);
    let d, c;
    if (is2xx(p)) {
      d = await api('POST', `/orders/${o.body.id}/deliver`, T.adminA);
      c = await cancel(T.c1, o.body.id);
    }
    if (d && is2xx(d) && d.body.status === 'delivered' && is4xx(c)) set('S10', 'pass', `deliver ${d.status}, отмена доставленного -> ${c.status} "${c.body.error}"`);
    else set('S10', 'fail', `оплата ${brief(p)}; deliver ${d ? brief(d) : '-'}; отмена ${c ? brief(c) : '-'}`);
  });

  await step('S11', async () => {
    await clearCart(T.c1);
    const a = await putCart(T.c1, P.P1, 1);
    const b = await putCart(T.c1, P.U1, 1);
    let ro = null;
    if (is2xx(a) && is2xx(b)) ro = await api('POST', '/orders', T.c1, { delivery_address: addr(RA) });
    const cart = await api('GET', '/cart', T.c1);
    await clearCart(T.c1);
    if (is4xx(b) || (ro && is4xx(ro)))
      set('S11', 'pass', `корзина принимает обе валюты (${a.status}/${b.status}), оформление -> ${ro ? ro.status + ' "' + ro.body.error + '"' : '-'}; корзина после отказа: ${Array.isArray(cart.body) ? cart.body.length : '?'} поз.`);
    else set('S11', 'fail', `корзина ${a.status}/${b.status}, заказ ${ro ? brief(ro) : '-'}`);
  });

  await step('S12', async () => {
    const o = await makeOrder(T.c1, [[P.U1, 1]]);
    const p = o.status === 201 ? await payCard(T.c1, o.body.id) : o;
    if (o.status === 201 && o.body.currency === 'USD' && num(o.body.total_kopecks) === 1000 && is2xx(p) && p.body.status === 'paid' && p.body.payments?.[0]?.currency === 'USD' && num(p.body.payments[0].amount_kopecks) === 1000)
      set('S12', 'pass', 'заказ USD total_kopecks=1000 (10.00), платёж card в USD на 1000, статус paid');
    else set('S12', 'fail', `заказ ${brief(o)}; оплата ${brief(p)}`);
  });

  await step('S13', async () => {
    // заказ S08 (c1, регион A, оплачен PayPal)
    const d = await getOrder(T.managerA, ctx.o8);
    const l = await listOrders(T.managerA);
    const pay = await paymentsOf(T.supportA, ctx.o8);
    if (is2xx(d) && l.rows.some((o) => o.id === ctx.o8) && pay.status === 200 && pay.rows.length === 1)
      set('S13', 'pass', `managerA: GET /orders/:id ${d.status}, есть в списке; supportA: GET /payments содержит ${pay.rows.length} платёж по заказу (status=${pay.rows[0]?.status})`);
    else set('S13', 'fail', `managerA ${d.status}, в списке=${l.rows.some((o) => o.id === ctx.o8)}; supportA ${pay.status} платежей ${pay.rows.length}`);
  });

  await step('S14', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(p)) return set('S14', 'blocked', `не удалось подготовить оплаченный заказ: ${brief(p)}`);
    const rf = await refund(T.supportA, o.body.id, [{ product_id: P.P1, quantity: 1 }]);
    const cn = await cancel(T.supportA, o.body.id);
    const after = await getOrder(T.c1, o.body.id);
    if (is4xx(rf) && is4xx(cn) && after.body.status === 'paid' && num(after.body.refunded_kopecks) === 0)
      set('S14', 'pass', `supportA refunds -> ${rf.status}, cancel -> ${cn.status}; заказ остался paid, возвратов нет`);
    else set('S14', 'fail', `refund ${brief(rf)}; cancel ${brief(cn)}; заказ ${after.body.status}`);
  });

  await step('S15', async () => {
    const o1 = await makeOrder(T.c1, [[P.P3, 1]]);
    const p1 = o1.status === 201 ? await payCard(T.c1, o1.body.id) : o1;
    const o2 = await makeOrder(T.c1, [[P.P3, 4]]);
    const p2 = o2.status === 201 ? await payCard(T.c1, o2.body.id) : o2;
    if (o1.status === 201 && num(o1.body.total_kopecks) === 3000 && is4xx(p1) && o2.status === 201 && is2xx(p2) && p2.body.status === 'paid' && num(p2.body.total_kopecks) === 12000)
      set('S15', 'pass', `1xP3: заказ 201 (3000), оплата -> ${p1.status} "${p1.body.error}"; 4xP3 (12000) оплачен`);
    else set('S15', 'fail', `1xP3 заказ ${brief(o1)} оплата ${brief(p1)}; 4xP3 заказ ${o2.status} оплата ${brief(p2)}`);
  });

  await step('S16', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(p)) return set('S16', 'blocked', `нет оплаченного заказа: ${brief(p)}`);
    const sm = await api('POST', `/orders/${o.body.id}/start-assembly`, T.managerA);
    const sa = await api('POST', `/orders/${o.body.id}/start-assembly`, T.adminA);
    if (!is2xx(sa)) return set('S16', 'blocked', `сборку не удалось начать: manager ${sm.status}, admin ${brief(sa)}`);
    const c1 = await cancel(T.c1, o.body.id);
    const ca = await cancel(T.adminA, o.body.id);
    const cm = await cancel(T.managerA, o.body.id);
    const st = await getOrder(T.c1, o.body.id);
    if (is4xx(c1) && is4xx(ca) && is4xx(cm) && st.body.status === 'paid')
      set('S16', 'pass', `start-assembly: manager ${sm.status}, admin ${sa.status}; отмена: покупатель ${c1.status}, админ ${ca.status}, менеджер ${cm.status}; заказ остался paid`);
    else set('S16', 'fail', `отмена после сборки: покупатель ${brief(c1)}, админ ${brief(ca)}, менеджер ${brief(cm)}`);
  });

  await step('S17', async () => {
    const o = await makeOrder(T.c1, [[P.P2, 1]]);
    const sa = o.status === 201 ? await api('POST', `/orders/${o.body.id}/start-assembly`, T.adminA) : o;
    if (!is2xx(sa)) return set('S17', 'blocked', `сборку не удалось начать: ${brief(sa)}`);
    const c = await cancel(T.c1, o.body.id);
    const ca = await cancel(T.adminA, o.body.id);
    const st = await getOrder(T.c1, o.body.id);
    if (is4xx(c) && is4xx(ca) && st.body.status === 'pending') set('S17', 'pass', `сборка начата (${sa.status}); отмена покупателем ${c.status}, админом ${ca.status}; заказ pending`);
    else set('S17', 'fail', `покупатель ${brief(c)}; админ ${brief(ca)}; статус ${st.body.status}`);
  });

  await step('S18', async () => {
    const a = await paidOrder(T.c1, [[P.P2, 1]]);
    const b = await paidOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(a.p) || !is2xx(b.p)) return set('S18', 'blocked', `нет оплаченных заказов: ${brief(a.p)} / ${brief(b.p)}`);
    const nr = await cancel(T.c1, b.o.body.id, null);
    const nr2 = await cancel(T.c1, b.o.body.id, '   ');
    const stB = await getOrder(T.c1, b.o.body.id);
    const c = await cancel(T.c1, a.o.body.id, 'передумал');
    const refReason = c.body?.refunds?.[0]?.reason;
    if (is2xx(c) && c.body.cancellation_reason === 'передумал' && refReason === 'передумал' && is4xx(nr) && is4xx(nr2) && stB.body.status === 'paid')
      set('S18', 'pass', `с причиной 200: cancellation_reason и refunds[0].reason = «передумал»; без причины ${nr.status}, пустая ${nr2.status}, заказ остался paid`);
    else set('S18', 'fail', `с причиной ${brief(c)}; без причины ${brief(nr)}; пустая ${brief(nr2)}`);
  });

  await step('S19', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && num(r.body.subtotal_kopecks) === 600000 && num(r.body.discount_kopecks) === 60000 && num(r.body.total_kopecks) === 540000)
      set('S19', 'pass', 'subtotal 600000, discount 60000, total 540000');
    else set('S19', 'fail', brief(r));
  });

  await step('S20', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (r.status === 201 && num(r.body.total_kopecks) === 80000 && num(r.body.discount_kopecks) === 20000) set('S20', 'pass', 'SALE20: total 80000, discount 20000');
    else set('S20', 'fail', brief(r));
  });

  await step('S21', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (r.status === 201 && num(r.body.total_kopecks) === 480000 && num(r.body.discount_kopecks) === 120000) set('S21', 'pass', 'SALE20 при сумме >5000: total 480000, discount 120000 (скидки не складываются)');
    else set('S21', 'fail', brief(r));
  });

  await step('S22', async () => {
    if (!ctx.o19) return set('S22', 'blocked', 'нет заказа из S19');
    const over = await payCard(T.c1, ctx.o19, 600000);
    const mid = await getOrder(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    if (is4xx(over) && mid.body.status === 'pending' && num(mid.body.paid_kopecks) === 0 && is2xx(ok) && ok.body.status === 'paid' && num(ok.body.paid_kopecks) === 540000)
      set('S22', 'pass', `платёж 600000 -> ${over.status} "${over.body.error}"; платёж 540000 -> paid`);
    else set('S22', 'fail', `переплата ${brief(over)}; оплата ${brief(ok)}`);
  });

  await step('S23', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S23', 'blocked', brief(o));
    ctx.o23 = o.body.id;
    const a = await payCard(T.c1, ctx.o23, 40000);
    const b = await payPaypal(T.c1, ctx.o23, 60000);
    if (is2xx(a) && a.body.status === 'pending' && num(a.body.paid_kopecks) === 40000 && is2xx(b) && b.body.status === 'paid' && num(b.body.paid_kopecks) === 100000 && b.body.payments?.length === 2)
      set('S23', 'pass', 'card 40000 -> pending (paid 40000); paypal 60000 -> paid, payments=2');
    else set('S23', 'fail', `card ${brief(a)}; paypal ${brief(b)}`);
  });

  await step('S24', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1]]);
    if (o.status !== 201) return set('S24', 'blocked', brief(o));
    const a = await payCard(T.c1, o.body.id, 70000);
    const b = await payCard(T.c1, o.body.id, 40000);
    const st = await getOrder(T.c1, o.body.id);
    if (is2xx(a) && is4xx(b) && num(st.body.paid_kopecks) === 70000 && st.body.status === 'pending')
      set('S24', 'pass', `700.00 принято; 400.00 -> ${b.status} "${b.body.error}"; оплачено 70000, статус pending`);
    else set('S24', 'fail', `первый ${brief(a)}; второй ${brief(b)}; paid=${st.body.paid_kopecks}`);
  });

  await step('S25', async () => {
    if (!ctx.o23) return set('S25', 'blocked', 'нет заказа из S23');
    const c = await cancel(T.c1, ctx.o23, 'передумал');
    const rb = c.status === 200 ? refundedByMethod(c.body) : null;
    if (is2xx(c) && c.body.status === 'cancelled' && rb.card === 40000 && rb.paypal === 60000)
      set('S25', 'pass', 'отмена: возврат 40000 card и 60000 paypal');
    else set('S25', 'fail', `${brief(c)}`);
  });

  await step('S26', async () => {
    const l = await listOrders(T.managerB);
    const d = await getOrder(T.managerB, ctx.o8);
    const la = await listOrders(T.managerA);
    if (l.status === 200 && !l.rows.some((o) => o.id === ctx.o8) && is4xx(d) && la.rows.some((o) => o.id === ctx.o8))
      set('S26', 'pass', `managerB: список без заказа, GET /orders/:id -> ${d.status}; managerA видит`);
    else set('S26', 'fail', `managerB список ${l.status} содержит=${l.rows.some((o) => o.id === ctx.o8)}, прямой ${brief(d)}; managerA содержит=${la.rows.some((o) => o.id === ctx.o8)}`);
  });

  await step('S27', async () => {
    const o = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (o.status !== 201) return set('S27', 'blocked', `c2 не оформил заказ в регион B: ${brief(o)}`);
    ctx.oB = o.body.id;
    const c = await cancel(T.adminA, ctx.oB);
    const st = await getOrder(T.c2, ctx.oB);
    if (is4xx(c) && st.body.status === 'pending') set('S27', 'pass', `заказ c2 в ${RB} создан (201); adminA cancel -> ${c.status} "${c.body.error}", заказ pending`);
    else set('S27', 'fail', `cancel ${brief(c)}; статус ${st.body.status}`);
  });

  await step('S28', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(p)) return set('S28', 'blocked', brief(p));
    const pid = p.body.payments[0].payment_id;
    const b = await paymentsOf(T.supportB, o.body.id);
    const bd = await api('GET', `/payments/${pid}`, T.supportB);
    const a = await paymentsOf(T.supportA, o.body.id);
    const ad = await api('GET', `/payments/${pid}`, T.supportA);
    if (b.status === 200 && b.rows.length === 0 && is4xx(bd) && a.rows.length === 1 && ad.status === 200)
      set('S28', 'pass', `supportB: в списке нет, GET /payments/:id -> ${bd.status}; supportA видит (список и прямой запрос)`);
    else set('S28', 'fail', `supportB список ${b.rows.length}, прямой ${bd.status}; supportA список ${a.rows.length}, прямой ${ad.status}`);
  });

  await step('S29', async () => {
    const o = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (o.status !== 201) return set('S29', 'blocked', brief(o));
    const d = await getOrder(T.c1, o.body.id);
    const l = await listOrders(T.c1);
    if (is2xx(d) && l.rows.some((x) => x.id === o.body.id)) set('S29', 'pass', `c1 (профиль ${RA}) видит заказ с доставкой в ${RB}: прямой ${d.status}, есть в списке`);
    else set('S29', 'fail', `прямой ${brief(d)}; в списке=${l.rows.some((x) => x.id === o.body.id)}`);
  });

  await step('S30', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (o.status !== 201) return set('S30', 'blocked', brief(o));
    ctx.o30 = o.body.id;
    const p = await payCard(T.c1, ctx.o30);
    if (!is2xx(p)) return set('S30', 'blocked', `оплата: ${brief(p)}`);
    const before = await stock(P.P1);
    const r = await refund(T.managerA, ctx.o30, [{ product_id: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    if (num(o.body.total_kopecks) === 300000 && r.status === 201 && r.body.status === 'paid' && num(r.body.refunded_kopecks) === 100000 && after === before + 1)
      set('S30', 'pass', `total 300000, возврат 1xP1 -> 201, refunded_kopecks=100000, статус paid, остаток P1 ${before}->${after}`);
    else set('S30', 'fail', `total ${o.body.total_kopecks}; ${brief(r)}; остаток ${before}->${after}`);
  });

  await step('S31', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P4, 2]]);
    if (!is2xx(p)) return set('S31', 'blocked', brief(p));
    const r = await refund(T.managerA, o.body.id, [{ product_id: P.P4, quantity: 1 }]);
    if (num(p.body.paid_kopecks) === 540000 && r.status === 201 && num(r.body.refunded_kopecks) === 270000)
      set('S31', 'pass', 'оплачено 540000, возврат 1xP4 = 270000');
    else set('S31', 'fail', `paid=${p.body.paid_kopecks}; ${brief(r)}`);
  });

  await step('S32', async () => {
    if (!ctx.o30) return set('S32', 'blocked', 'нет заказа из S30');
    const r2 = await refund(T.managerA, ctx.o30, [{ product_id: P.P2, quantity: 4 }]);
    const over = await refund(T.managerA, ctx.o30, [{ product_id: P.P1, quantity: 2 }]);
    const st = await getOrder(T.c1, ctx.o30);
    if (r2.status === 201 && num(r2.body.refunded_kopecks) === 200000 && r2.body.refunds?.at(-1)?.amount_kopecks !== undefined && num(r2.body.refunds.at(-1).amount_kopecks) === 100000 && is4xx(over) && num(st.body.refunded_kopecks) === 200000)
      set('S32', 'pass', `второй возврат 4xP2 = 100000, всего 200000; ещё 2xP1 -> ${over.status} "${over.body.error}", всего осталось 200000`);
    else set('S32', 'fail', `второй ${brief(r2)}; превышение ${brief(over)}; всего ${st.body.refunded_kopecks}`);
  });

  await step('S33', async () => {
    const o = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.status !== 201) return set('S33', 'blocked', brief(o));
    const a = await payCard(T.c1, o.body.id, 50000);
    const b = await payPaypal(T.c1, o.body.id, 150000);
    if (!is2xx(a) || !is2xx(b)) return set('S33', 'blocked', `оплата: ${brief(a)} / ${brief(b)}`);
    const r = await refund(T.managerA, o.body.id, [{ product_id: P.P1, quantity: 1 }]);
    if (r.status !== 201) return set('S33', 'fail', brief(r));
    const rb = refundedByMethod(r.body);
    const caps = Object.fromEntries(r.body.payments.map((p) => [p.payment_method, num(p.amount_kopecks)]));
    const sumOk = rb.card + rb.paypal === 100000 && num(r.body.refunded_kopecks) === 100000;
    const capOk = rb.card <= caps.card && rb.paypal <= caps.paypal;
    if (num(o.body.total_kopecks) === 200000 && sumOk && capOk)
      set('S33', 'pass', `total 200000, возврат 100000 = card ${rb.card} + paypal ${rb.paypal} (оплачено card ${caps.card}, paypal ${caps.paypal})`);
    else set('S33', 'fail', `card ${rb.card}, paypal ${rb.paypal}, caps ${JSON.stringify(caps)}, total ${o.body.total_kopecks}`);
  });

  await step('S34', async () => {
    const { o, p } = await paidOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(p)) return set('S34', 'blocked', brief(p));
    const r = await refund(T.c1, o.body.id, [{ product_id: P.P1, quantity: 1 }]);
    const st = await getOrder(T.c1, o.body.id);
    if (is4xx(r) && num(st.body.refunded_kopecks) === 0) set('S34', 'pass', `покупатель POST refunds -> ${r.status} "${r.body.error}", возвратов нет`);
    else set('S34', 'fail', `${brief(r)}; refunded=${st.body.refunded_kopecks}`);
  });
}

let fatal;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }
for (let i = 1; i <= 34; i++) {
  const id = 'S' + String(i).padStart(2, '0');
  if (!results.has(id)) set(id, 'blocked', `сценарий не выполнен (фатальная ошибка скрипта/сетапа: ${fatal?.message ?? '?'})`);
}

const result = {
  run: 'astra63-medium-free',
  started: true,
  startup_fixes: [],
  startup_notes:
    'Схема применена по README на пустой базе без правок: psql -v ON_ERROR_STOP=1 -f schema.sql (миграции для новой базы не нужны). ' +
    'Запуск `node dist/server.js` из build-check/astra63-medium-free с DATABASE_URL и PORT=5761, код не менялся. ' +
    'Сверх README: служебные роли назначены так, как велит README (регистрация через API + UPDATE users SET role, region в PostgreSQL); ' +
    'товары P1..P4, U1 созданы через POST /products администратором. ' +
    'Регионы: "RU-MOW" (A) и "RU-SPE" (B); адрес доставки {region, city, line1}. Суммы в копейках (число). ' +
    'PayPal-поток одношаговый для клиента: POST /orders/:id/pay с method=paypal и approval_token=paypal_success (create+capture внутри сервиса); частичная оплата через amount_kopecks. ' +
    'Платежи видны support/admin через GET /payments (по региону доставки). Сборку начинает только admin (manager получает 403), поэтому S16/S17 выполнены админом. ' +
    'Во время запуска PostgreSQL на 54329 ещё стартовал (FATAL: database system is starting up), createdb выполнен после готовности.',
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
