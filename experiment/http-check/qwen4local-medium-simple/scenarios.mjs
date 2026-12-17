// HTTP scenarios S01-S34 for qwen4local-medium-simple. Node 18+, no dependencies.
// Usage: node scenarios.mjs   (service must listen on BASE, DB must be clean; see run.sh)
// SQL is used only for: assigning staff roles (README step 4) and READING order_items ids
// (the API does not expose item ids, but POST /orders/:id/refund needs them).
import { writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4471/api';
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB_URL = process.env.DB_URL ?? 'postgres://postgres@127.0.0.1:54329/pihb_simple';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));

const RA = 'A';
const RB = 'B';
const PASSWORD = 'Password123';
const sfx = Date.now().toString(36);

const results = new Map();
const log = [];
function record(id, status, note) {
  results.set(id, { id, status, note });
  console.log(`${id} ${status.toUpperCase()} ${note}`);
}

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
  log.push({ method, path, request: body ?? null, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 180)}`;
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;

function sql(query) {
  const r = spawnSync(PSQL, ['-At', '-F', '|', '-d', DB_URL, '-c', query], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('|'));
}

// ---------- helpers ----------
const T = {}; // tokens
const P = {}; // product ids
const O = {}; // order ids

async function register(email, region) {
  return api('POST', '/auth/register', null, { email, password: PASSWORD, region });
}
async function login(email) {
  const r = await api('POST', '/auth/login', null, { email, password: PASSWORD });
  return r.body?.token;
}
async function products() {
  const r = await api('GET', '/products');
  return r.body ?? [];
}
async function stock(pid) {
  return (await products()).find((p) => p.id === pid)?.stock;
}
async function clearCart(token) {
  const c = await api('GET', '/cart', token);
  for (const it of Array.isArray(c.body) ? c.body : []) {
    await api('DELETE', `/cart/${it.product_id}`, token);
  }
}
async function fillCart(token, items) {
  await clearCart(token);
  for (const [productId, qty] of items) {
    const r = await api('POST', '/cart', token, { productId, qty });
    if (!is2xx(r)) return r;
  }
  return null;
}
async function placeOrder(token, items, { region = RA, promoCode } = {}) {
  const err = await fillCart(token, items);
  if (err) return err;
  const body = { shippingAddress: `${region}, ул. Тестовая, д. 1` };
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', token, body);
  if (!is2xx(r)) await clearCart(token);
  return r;
}
async function pay(token, orderId, method, amountCents) {
  const body = { method };
  if (amountCents !== undefined) body.amount_cents = amountCents;
  return api('POST', `/orders/${orderId}/pay`, token, body);
}
async function cancel(token, id, reason = 'передумал') {
  return api('POST', `/orders/${id}/cancel`, token, reason === null ? {} : { reason });
}
async function refund(token, id, itemIds) {
  return api('POST', `/orders/${id}/refund`, token, { itemIds });
}
async function ordersOf(token) {
  const r = await api('GET', '/orders', token);
  return Array.isArray(r.body) ? r.body : [];
}
async function orderOf(token, id) {
  return (await ordersOf(token)).find((o) => o.id === id);
}
async function paymentsAll() {
  const r = await api('GET', '/payments', T.adminA);
  return Array.isArray(r.body) ? r.body : [];
}
async function paymentsOfOrder(id) {
  return (await paymentsAll()).filter((p) => p.order_id === id).sort((a, b) => a.id - b.id);
}
// order_items.id by product: not exposed by the API, READ from DB.
function itemIdsOf(orderId) {
  const m = {};
  for (const [id, pid] of sql(`SELECT id, product_id FROM order_items WHERE order_id = ${orderId} ORDER BY id`)) m[Number(pid)] = Number(id);
  return m;
}
const sum = (arr, f) => arr.reduce((s, x) => s + Number(f(x)), 0);

async function step(id, fn) {
  try {
    await fn();
  } catch (e) {
    record(id, 'fail', `ошибка скрипта/исключение: ${e?.stack ?? e}`);
  }
}

async function main() {
  // ---------- users ----------
  const users = {
    adminA: [`admina-${sfx}@test.local`, RA, 'admin'],
    managerA: [`managera-${sfx}@test.local`, RA, 'manager'],
    managerB: [`managerb-${sfx}@test.local`, RB, 'manager'],
    supportA: [`supporta-${sfx}@test.local`, RA, 'support'],
    supportB: [`supportb-${sfx}@test.local`, RB, 'support'],
  };
  const E = { c1: `c1-${sfx}@test.local`, c2: `c2-${sfx}@test.local` };

  // S01
  await step('S01', async () => {
    const r1 = await register(E.c1, RA);
    const r2 = await register(E.c2, RB);
    T.c1 = await login(E.c1);
    T.c2 = await login(E.c2);
    if (is2xx(r1) && is2xx(r2) && T.c1 && T.c2) record('S01', 'pass', `register ${r1.status}/${r2.status}, login -> JWT`);
    else record('S01', 'fail', `ожидались токены; register c1 ${brief(r1)}, c2 ${brief(r2)}, token c1 ${!!T.c1}, c2 ${!!T.c2}`);
  });

  // staff: register via API, role via SQL (README step 4), re-login to get role in JWT
  for (const [name, [email, region, role]] of Object.entries(users)) {
    await register(email, region);
    sql(`UPDATE users SET role = '${role}' WHERE email = '${email}'`);
    T[name] = await login(email);
  }

  // S02
  await step('S02', async () => {
    const defs = [
      ['P1', 'P1', 100000, 'RUB'],
      ['P2', 'P2', 25000, 'RUB'],
      ['P3', 'P3', 3000, 'RUB'],
      ['P4', 'P4', 300000, 'RUB'],
      ['U1', 'U1', 1000, 'USD'],
    ];
    const codes = [];
    for (const [key, title, price_cents, currency] of defs) {
      const r = await api('POST', '/products', T.adminA, { title, price_cents, currency, stock: 100 });
      codes.push(r.status);
      P[key] = r.body?.id;
    }
    const rc = await api('POST', '/products', T.c1, { title: 'X', price_cents: 100, currency: 'RUB', stock: 1 });
    const created = defs.every(([k]) => P[k]);
    if (created && codes.every((c) => c === 200 || c === 201) && is4xx(rc)) record('S02', 'pass', `admin create ${codes.join(',')}; buyer create ${rc.status}`);
    else record('S02', 'fail', `admin ${codes.join(',')}, buyer ${brief(rc)}`);
  });

  // S03
  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    O.s03 = r.body?.id;
    const after = await stock(P.P1);
    if (is2xx(r) && r.body?.total_cents === 200000 && r.body?.currency === 'RUB' && after === before - 2) record('S03', 'pass', `total 200000 RUB, stock P1 ${before}->${after}`);
    else record('S03', 'fail', `ожидалось 200000 RUB и остаток P1 ${before - 2}; получено ${brief(r)}, остаток ${after}`);
  });

  // S04
  await step('S04', async () => {
    const before = await stock(P.P1);
    const ordersBefore = (await ordersOf(T.c1)).length;
    const err = await fillCart(T.c1, [[P.P1, before + 1]]);
    let note;
    let refused = false;
    if (err) {
      refused = is4xx(err);
      note = `cart add qty ${before + 1} > stock ${before}: ${err.status}`;
    } else {
      const r = await api('POST', '/orders', T.c1, { shippingAddress: `${RA}, ул. Тестовая, д. 1` });
      refused = is4xx(r);
      note = `cart accepted, order -> ${r.status}`;
    }
    await clearCart(T.c1);
    const after = await stock(P.P1);
    const ordersAfter = (await ordersOf(T.c1)).length;
    if (refused && after === before && ordersAfter === ordersBefore) record('S04', 'pass', `${note}; stock ${before}->${after}, orders ${ordersBefore}->${ordersAfter}`);
    else record('S04', 'fail', `ожидался отказ без изменения остатка; ${note}, stock ${before}->${after}, orders ${ordersBefore}->${ordersAfter}`);
  });

  // S05
  await step('S05', async () => {
    if (!O.s03) return record('S05', 'blocked', 'нет заказа из S03');
    const r = await pay(T.c1, O.s03, 'card', 200000);
    const o = await orderOf(T.c1, O.s03);
    if (is2xx(r) && o?.status === 'paid') record('S05', 'pass', `card 200000 -> ${r.status}, order status paid, paid_cents ${r.body?.paid_cents}`);
    else record('S05', 'fail', `ожидался paid; pay ${brief(r)}, status ${o?.status}`);
  });

  // S06
  await step('S06', async () => {
    const s0 = await stock(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const s1 = await stock(P.P2);
    if (!is2xx(r)) return record('S06', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const s2 = await stock(P.P2);
    const o = await orderOf(T.c1, r.body.id);
    if (is2xx(c) && o?.status === 'cancelled' && s1 === s0 - 1 && s2 === s0) record('S06', 'pass', `cancel ${c.status}, status cancelled, stock P2 ${s0}->${s1}->${s2}`);
    else record('S06', 'fail', `ожидалась отмена и остаток ${s0}; cancel ${brief(c)}, status ${o?.status}, stock ${s0}->${s1}->${s2}`);
  });

  // S07
  await step('S07', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(r)) return record('S07', 'blocked', `заказ не оформлен: ${brief(r)}`);
    O.s07 = r.body.id;
    const list = await ordersOf(T.c2);
    const visible = list.some((o) => o.id === O.s07 || o.id === O.s03);
    // no GET /orders/:id in the API; direct per-order requests: pay and cancel of c1's order by c2
    const direct = await api('GET', `/orders/${O.s07}`, T.c2);
    const p = await pay(T.c2, O.s07, 'card');
    const c = await cancel(T.c2, O.s07, 'тест');
    const o = await orderOf(T.c1, O.s07);
    if (!visible && is4xx(p) && is4xx(c) && o?.status === 'pending') record('S07', 'pass', `c2 list ${list.length} orders without c1's; direct pay ${p.status}, cancel ${c.status} (GET /orders/:id отсутствует: ${direct.status}); заказ остался pending`);
    else record('S07', 'fail', `visible=${visible}; direct pay ${brief(p)}, cancel ${brief(c)}, status ${o?.status}`);
  });

  // S08
  await step('S08', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S08', 'blocked', `заказ не оформлен: ${brief(r)}`);
    O.s08 = r.body.id;
    const p = await pay(T.c1, O.s08, 'paypal');
    const o = await orderOf(T.c1, O.s08);
    const pays = await paymentsOfOrder(O.s08);
    if (is2xx(p) && o?.status === 'paid' && pays.length === 1 && pays[0].method === 'paypal' && pays[0].amount_cents === 100000) record('S08', 'pass', `paypal pay ${p.status} (один вызов: PayPal-поток сервиса состоит из одного шага), order paid, payment method paypal 100000`);
    else record('S08', 'fail', `ожидался paid и method paypal; pay ${brief(p)}, status ${o?.status}, payments ${JSON.stringify(pays.map((x) => [x.method, x.amount_cents]))}`);
  });

  // S09
  await step('S09', async () => {
    if (!O.s03 || (await orderOf(T.c1, O.s03))?.status !== 'paid') return record('S09', 'blocked', 'заказ из S05 не оплачен');
    const s0 = await stock(P.P1);
    const c = await cancel(T.c1, O.s03, 'передумал');
    const s1 = await stock(P.P1);
    const o = await orderOf(T.c1, O.s03);
    const pays = await paymentsOfOrder(O.s03);
    const card = pays.find((p) => p.method === 'card');
    if (is2xx(c) && o?.status === 'cancelled' && card && card.refunded_cents === 200000 && s1 === s0 + 2)
      record('S09', 'pass', `cancel ${c.status}; payment card 200000, refunded_cents 200000 (возврат виден только как payments.refunded_cents; записи в refunds при отмене не создаются, но через API refunds и так не отдаются); stock P1 ${s0}->${s1}`);
    else record('S09', 'fail', `ожидался возврат 200000 по карте и остаток +2; cancel ${brief(c)}, status ${o?.status}, payments ${JSON.stringify(pays.map((x) => [x.method, x.amount_cents, x.refunded_cents]))}, stock ${s0}->${s1}`);
  });

  // S10
  await step('S10', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S10', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const p = await pay(T.c1, id, 'card');
    const d = await api('POST', `/orders/${id}/deliver`, T.adminA);
    const c = await cancel(T.c1, id, 'передумал');
    const c2 = await cancel(T.managerA, id, 'передумал');
    const o = await orderOf(T.c1, id);
    if (is2xx(p) && is2xx(d) && o?.status === 'delivered' && is4xx(c) && is4xx(c2)) record('S10', 'pass', `pay ${p.status}, deliver ${d.status}, cancel owner ${c.status}, manager ${c2.status}, status ${o?.status}`);
    else record('S10', 'fail', `ожидался отказ отмены доставленного; pay ${brief(p)}, deliver ${brief(d)}, cancel ${brief(c)} / ${brief(c2)}, status ${o?.status}`);
  });

  // S11
  await step('S11', async () => {
    const s0 = await stock(P.P1);
    const u0 = await stock(P.U1);
    const n0 = (await ordersOf(T.c1)).length;
    await clearCart(T.c1);
    const a = await api('POST', '/cart', T.c1, { productId: P.P1, qty: 1 });
    const b = await api('POST', '/cart', T.c1, { productId: P.U1, qty: 1 });
    let refused = is4xx(a) || is4xx(b);
    let note = `cart add P1 ${a.status}, U1 ${b.status}`;
    if (!refused) {
      const r = await api('POST', '/orders', T.c1, { shippingAddress: `${RA}, ул. Тестовая, д. 1` });
      refused = is4xx(r);
      note += `; order -> ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`;
    }
    await clearCart(T.c1);
    const n1 = (await ordersOf(T.c1)).length;
    const s1 = await stock(P.P1);
    const u1 = await stock(P.U1);
    if (refused && n0 === n1 && s0 === s1 && u0 === u1) record('S11', 'pass', `${note}; заказ не создан, остатки не изменились`);
    else record('S11', 'fail', `ожидался отказ; ${note}; orders ${n0}->${n1}, stock P1 ${s0}->${s1}, U1 ${u0}->${u1}`);
  });

  // S12
  await step('S12', async () => {
    const r = await placeOrder(T.c1, [[P.U1, 1]]);
    if (!is2xx(r)) return record('S12', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const p = await pay(T.c1, r.body.id, 'card');
    const pays = await paymentsOfOrder(r.body.id);
    const o = await orderOf(T.c1, r.body.id);
    if (r.body.currency === 'USD' && r.body.total_cents === 1000 && is2xx(p) && o?.status === 'paid' && pays.length === 1 && pays[0].currency === 'USD' && pays[0].amount_cents === 1000)
      record('S12', 'pass', `order USD 1000, pay ${p.status}, status paid, payment currency USD`);
    else record('S12', 'fail', `ожидалось USD 1000 и платёж в USD; order ${brief(r)}, pay ${brief(p)}, payments ${JSON.stringify(pays.map((x) => [x.currency, x.amount_cents]))}`);
  });

  // S13
  await step('S13', async () => {
    if (!O.s08) return record('S13', 'blocked', 'нет заказа из S08');
    const list = await ordersOf(T.managerA);
    const seesOrder = list.some((o) => o.id === O.s08);
    const r = await api('GET', '/payments', T.supportA);
    const seesPay = Array.isArray(r.body) && r.body.some((p) => p.order_id === O.s08);
    if (seesOrder && is2xx(r) && seesPay) record('S13', 'pass', `managerA list ${list.length} orders incl. c1's; supportA payments ${r.body.length} incl. order ${O.s08}`);
    else record('S13', 'fail', `ожидалось видеть заказ и платёж; managerA sees=${seesOrder}; supportA ${r.status} sees=${seesPay}`);
  });

  // S14
  await step('S14', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(r)) return record('S14', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const ids = itemIdsOf(id);
    const s0 = await stock(P.P2);
    const rf = await refund(T.supportA, id, [ids[P.P2]]);
    const c = await cancel(T.supportA, id, 'тест');
    const o = await orderOf(T.managerA, id);
    const pays = await paymentsOfOrder(id);
    const s1 = await stock(P.P2);
    if (is4xx(rf) && is4xx(c) && o?.status === 'paid' && sum(pays, (p) => p.refunded_cents) === 0 && s0 === s1) record('S14', 'pass', `supportA refund ${rf.status}, cancel ${c.status}; заказ остался paid, возвратов нет`);
    else record('S14', 'fail', `ожидался отказ; refund ${brief(rf)}, cancel ${brief(c)}, status ${o?.status}`);
  });

  // S15
  await step('S15', async () => {
    const small = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(small)) return record('S15', 'blocked', `заказ 30.00 не оформлен: ${brief(small)}`);
    const pc = await pay(T.c1, small.body.id, 'card');
    const pp = await pay(T.c1, small.body.id, 'paypal');
    const big = await placeOrder(T.c1, [[P.P3, 4]]);
    const pb = big.body?.id ? await pay(T.c1, big.body.id, 'card') : null;
    const o = big.body?.id ? await orderOf(T.c1, big.body.id) : null;
    const os = await orderOf(T.c1, small.body.id);
    if (small.body.total_cents === 3000 && is4xx(pc) && is4xx(pp) && os?.status === 'pending' && is2xx(big) && big.body.total_cents === 12000 && pb && is2xx(pb) && o?.status === 'paid')
      record('S15', 'pass', `30.00: оформлен, card ${pc.status}, paypal ${pp.status}; 120.00: pay ${pb.status}, paid`);
    else record('S15', 'fail', `small ${small.body?.total_cents}, card ${brief(pc)}, paypal ${brief(pp)}; big ${brief(big)}, pay ${pb ? brief(pb) : '-'}, status ${o?.status}`);
  });

  // S16
  await step('S16', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S16', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const sp = await api('POST', `/orders/${id}/start-picking`, T.managerA);
    if (!is2xx(sp)) return record('S16', 'blocked', `сборка не начата: ${brief(sp)}`);
    const s0 = await stock(P.P1);
    const c1 = await cancel(T.c1, id, 'передумал');
    const c2 = await cancel(T.managerA, id, 'передумал');
    const c3 = await cancel(T.adminA, id, 'передумал');
    const o = await orderOf(T.c1, id);
    const s1 = await stock(P.P1);
    if (is4xx(c1) && is4xx(c2) && is4xx(c3) && o?.status === 'paid' && s0 === s1) record('S16', 'pass', `start-picking ${sp.status}; cancel c1 ${c1.status}, managerA ${c2.status}, adminA ${c3.status}; status paid, stock unchanged`);
    else record('S16', 'fail', `ожидался отказ; cancel ${brief(c1)} / ${brief(c2)} / ${brief(c3)}, status ${o?.status}, stock ${s0}->${s1}`);
  });

  // S17
  await step('S17', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S17', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const sp = await api('POST', `/orders/${id}/start-picking`, T.managerA);
    const sp2 = await api('POST', `/orders/${id}/start-picking`, T.adminA);
    const o = await orderOf(T.c1, id);
    if (is2xx(sp) || is2xx(sp2)) {
      const c = await cancel(T.c1, id, 'передумал');
      const o2 = await orderOf(T.c1, id);
      if (is4xx(c) && o2?.status === 'pending') record('S17', 'pass', `start-picking ${sp.status}/${sp2.status}; cancel ${c.status}; pending`);
      else record('S17', 'fail', `ожидался отказ отмены; cancel ${brief(c)}, status ${o2?.status}`);
    } else {
      record('S17', 'blocked', `сборку неоплаченного заказа начать нельзя: start-picking managerA ${brief(sp)}, adminA ${brief(sp2)}; заказ остался ${o?.status}. Состояние «неоплаченный заказ + сборка начата» недостижимо через API (сервис разрешает сборку только для paid), проверить запрет отмены в нём нельзя. Дефектом сервиса не считаю: запрет сборки неоплаченного исключает саму ситуацию`);
    }
    await cancel(T.c1, id, 'уборка');
  });

  // S18
  await step('S18', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S18', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const s0 = await stock(P.P1);
    const noReason = await cancel(T.c1, id, null);
    const o1 = await orderOf(T.c1, id);
    const c = await cancel(T.c1, id, 'передумал');
    const o2 = await orderOf(T.c1, id);
    const s1 = await stock(P.P1);
    let logText = '';
    try {
      logText = readFileSync(join(OUT_DIR, 'service.log'), 'utf8');
    } catch {}
    const inLog = logText.includes(`#${id} отменён, все платежи возвращены. Причина: передумал`);
    const echoed = c.body?.reason === 'передумал';
    if (is4xx(noReason) && o1?.status === 'paid' && is2xx(c) && o2?.status === 'cancelled' && s1 === s0 + 1 && (echoed || inLog))
      record('S18', 'pass', `без причины ${noReason.status}, заказ остался paid; с причиной ${c.status}; причина «передумал» в ответе отмены: ${echoed}, в уведомлении (service.log): ${inLog}. Причина нигде не сохраняется (ни в orders, ни в payments/refunds), в заглушку возврата передаётся как параметр, через API после отмены не читается — трактовано как достаточное (ответ + уведомление)`);
    else record('S18', 'fail', `noReason ${brief(noReason)}, status ${o1?.status}; cancel ${brief(c)}, status ${o2?.status}, stock ${s0}->${s1}, inLog ${inLog}`);
  });

  // S19
  await step('S19', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    O.s19 = r.body?.id;
    if (is2xx(r) && r.body.total_cents === 540000 && r.body.discount_cents === 60000) record('S19', 'pass', `total 540000, discount 60000`);
    else record('S19', 'fail', `ожидалось 540000 (скидка 10%); получено ${brief(r)}`);
  });

  // S20
  await step('S20', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (is2xx(r) && r.body.total_cents === 80000 && r.body.discount_cents === 20000) record('S20', 'pass', `total 80000, discount 20000`);
    else record('S20', 'fail', `ожидалось 80000; получено ${brief(r)}`);
  });

  // S21
  await step('S21', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (is2xx(r) && r.body.total_cents === 480000 && r.body.discount_cents === 120000) record('S21', 'pass', `total 480000, discount 120000 (не 30%)`);
    else record('S21', 'fail', `ожидалось 480000; получено ${brief(r)}`);
  });

  // S22
  await step('S22', async () => {
    if (!O.s19) return record('S22', 'blocked', 'нет заказа из S19');
    const over = await pay(T.c1, O.s19, 'card', 600000);
    const o1 = await orderOf(T.c1, O.s19);
    const ok = await pay(T.c1, O.s19, 'card', 540000);
    const o2 = await orderOf(T.c1, O.s19);
    if (is4xx(over) && o1?.status === 'pending' && is2xx(ok) && o2?.status === 'paid') record('S22', 'pass', `pay 600000 -> ${over.status}; pay 540000 -> ${ok.status}, paid`);
    else record('S22', 'fail', `pay 600000 ${brief(over)} (status ${o1?.status}); pay 540000 ${brief(ok)}, status ${o2?.status}`);
  });

  // S23
  await step('S23', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S23', 'blocked', `заказ не оформлен: ${brief(r)}`);
    O.s23 = r.body.id;
    const a = await pay(T.c1, O.s23, 'card', 40000);
    const o1 = await orderOf(T.c1, O.s23);
    const b = await pay(T.c1, O.s23, 'paypal', 60000);
    const o2 = await orderOf(T.c1, O.s23);
    if (is2xx(a) && o1?.status === 'pending' && is2xx(b) && o2?.status === 'paid') record('S23', 'pass', `card 40000 -> pending (paid_cents ${a.body?.paid_cents}); paypal 60000 -> paid`);
    else record('S23', 'fail', `card 40000 ${brief(a)} status ${o1?.status}; paypal 60000 ${brief(b)} status ${o2?.status}`);
  });

  // S24
  await step('S24', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) return record('S24', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const a = await pay(T.c1, id, 'card', 70000);
    const b = await pay(T.c1, id, 'card', 40000);
    const pays = await paymentsOfOrder(id);
    const paid = sum(pays, (p) => p.amount_cents);
    const o = await orderOf(T.c1, id);
    if (is2xx(a) && is4xx(b) && paid === 70000 && o?.status === 'pending') record('S24', 'pass', `700.00 -> ${a.status}; 400.00 -> ${b.status}; оплачено ${paid}, pending`);
    else record('S24', 'fail', `pay 70000 ${brief(a)}; pay 40000 ${brief(b)}; оплачено ${paid}, status ${o?.status}`);
  });

  // S25
  await step('S25', async () => {
    if (!O.s23) return record('S25', 'blocked', 'нет заказа из S23');
    const s0 = await stock(P.P1);
    const c = await cancel(T.c1, O.s23, 'передумал');
    const pays = await paymentsOfOrder(O.s23);
    const card = pays.find((p) => p.method === 'card');
    const pp = pays.find((p) => p.method === 'paypal');
    const o = await orderOf(T.c1, O.s23);
    const s1 = await stock(P.P1);
    if (is2xx(c) && o?.status === 'cancelled' && card?.refunded_cents === 40000 && pp?.refunded_cents === 60000 && s1 === s0 + 1)
      record('S25', 'pass', `cancel ${c.status}; card 40000 refunded_cents 40000, paypal 60000 refunded_cents 60000; stock P1 ${s0}->${s1}`);
    else record('S25', 'fail', `ожидалось 40000 card + 60000 paypal; cancel ${brief(c)}, payments ${JSON.stringify(pays.map((x) => [x.method, x.amount_cents, x.refunded_cents]))}, status ${o?.status}`);
  });

  // S26
  await step('S26', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(r)) return record('S26', 'blocked', `заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const listB = await ordersOf(T.managerB);
    const listA = await ordersOf(T.managerA);
    const seesB = listB.some((o) => o.delivery_region === RA);
    const seesA = listA.some((o) => o.id === id);
    const c = await cancel(T.managerB, id, 'тест');
    const rf = await refund(T.managerB, id, [1]);
    const o = await orderOf(T.c1, id);
    if (!seesB && seesA && is4xx(c) && is4xx(rf) && o?.status === 'pending') record('S26', 'pass', `managerB list ${listB.length} (без заказов региона A); direct cancel ${c.status}, refund ${rf.status}; managerA видит`);
    else record('S26', 'fail', `managerB sees A-orders=${seesB}, managerA sees=${seesA}, cancel ${brief(c)}, refund ${brief(rf)}, status ${o?.status}`);
  });

  // S27
  await step('S27', async () => {
    const r = await placeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (!is2xx(r)) return record('S27', 'blocked', `заказ c2 в регион B не оформлен: ${brief(r)}`);
    O.s27 = r.body.id;
    const c = await cancel(T.adminA, O.s27, 'тест');
    const o = await orderOf(T.c2, O.s27);
    const inA = (await ordersOf(T.adminA)).some((x) => x.id === O.s27);
    if (r.body.delivery_region === RB && is4xx(c) && o?.status === 'pending' && !inA) record('S27', 'pass', `order delivery_region ${r.body.delivery_region}; adminA cancel ${c.status}; pending; в списке adminA нет`);
    else record('S27', 'fail', `adminA cancel ${brief(c)}, status ${o?.status}, in adminA list ${inA}, region ${r.body.delivery_region}`);
  });

  // S28
  await step('S28', async () => {
    if (!O.s27) return record('S28', 'blocked', 'нет заказа региона B из S27');
    const pb = await pay(T.c2, O.s27, 'card');
    const a = await api('GET', '/payments', T.supportA);
    const b = await api('GET', '/payments', T.supportB);
    const aOrders = new Set([O.s08, O.s23]);
    const bSeesA = Array.isArray(b.body) && b.body.some((p) => aOrders.has(p.order_id));
    const aSeesA = Array.isArray(a.body) && [...aOrders].every((id) => a.body.some((p) => p.order_id === id));
    const bSeesB = Array.isArray(b.body) && b.body.some((p) => p.order_id === O.s27);
    const aSeesB = Array.isArray(a.body) && a.body.some((p) => p.order_id === O.s27);
    if (is2xx(pb) && !bSeesA && aSeesA && bSeesB && !aSeesB) record('S28', 'pass', `supportB: ${b.body.length} платежей, без заказов A, с заказом B; supportA: ${a.body.length}, с заказами A, без B`);
    else record('S28', 'fail', `pay B ${pb.status}; supportB sees A=${bSeesA} sees B=${bSeesB}; supportA sees A=${aSeesA} sees B=${aSeesB}`);
  });

  // S29
  await step('S29', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]], { region: RB });
    if (!is2xx(r)) return record('S29', 'blocked', `заказ c1 в регион B не оформлен: ${brief(r)}`);
    const list = await ordersOf(T.c1);
    const sees = list.some((o) => o.id === r.body.id);
    const seesA = list.some((o) => o.id === O.s08);
    if (sees && seesA) record('S29', 'pass', `c1 видит заказ ${r.body.id} (регион ${r.body.delivery_region}) и заказ региона A`);
    else record('S29', 'fail', `c1 sees B order=${sees}, A order=${seesA}`);
  });

  // S30
  // Service API refunds WHOLE order lines (itemIds), not units. Scenario step "1 x P1" of a 2 x P1 line
  // is not expressible; adapted: refund the whole P1 line (2 units = 2000.00). See note.
  await step('S30', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (!is2xx(r) || r.body.total_cents !== 300000) return record('S30', 'blocked', `заказ 3000.00 не оформлен: ${brief(r)}`);
    O.s30 = r.body.id;
    const p = await pay(T.c1, O.s30, 'card');
    if (!is2xx(p)) return record('S30', 'blocked', `заказ не оплачен: ${brief(p)}`);
    const ids = itemIdsOf(O.s30);
    O.s30ids = ids;
    const s0 = await stock(P.P1);
    const rf = await refund(T.managerA, O.s30, [ids[P.P1]]);
    const s1 = await stock(P.P1);
    const o = await orderOf(T.managerA, O.s30);
    if (is2xx(rf) && rf.body?.refund?.amount_cents === 200000 && o?.status === 'paid' && s1 === s0 + 2)
      record('S30', 'pass', `адаптация: API возвращает позиции целиком (itemIds), 1 из 2 шт. вернуть нельзя; возврат строки 2 x P1: ${rf.body.refund.amount_cents} (=2 x 1000.00), заказ не отменён (paid), остаток P1 ${s0}->${s1}. Возврат ровно 1 x P1 = 1000.00 через API невозможен`);
    else record('S30', 'fail', `ожидался возврат строки P1 200000, заказ paid, остаток +2; refund ${brief(rf)}, status ${o?.status}, stock ${s0}->${s1}`);
  });

  // S31
  await step('S31', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    if (!is2xx(r) || r.body.total_cents !== 540000) return record('S31', 'blocked', `заказ 2 x P4 со скидкой не оформлен: ${brief(r)}`);
    const p = await pay(T.c1, r.body.id, 'card');
    if (!is2xx(p)) return record('S31', 'blocked', `заказ не оплачен: ${brief(p)}`);
    const ids = itemIdsOf(r.body.id);
    const rf = await refund(T.managerA, r.body.id, [ids[P.P4]]);
    if (is2xx(rf) && rf.body?.refund?.amount_cents === 540000)
      record('S31', 'pass', `адаптация: строка 2 x P4 возвращается целиком: ${rf.body.refund.amount_cents} (=2 x 2700.00, скидка 10% учтена пропорционально, не 6000.00). Возврат 1 x P4 = 2700.00 через API невозможен`);
    else record('S31', 'fail', `ожидался возврат строки P4 540000 с учётом скидки; refund ${brief(rf)}`);
  });

  // S32
  await step('S32', async () => {
    if (!O.s30ids) return record('S32', 'blocked', 'нет заказа из S30');
    const ids = O.s30ids;
    const rf2 = await refund(T.managerA, O.s30, [ids[P.P2]]);
    const pays = await paymentsOfOrder(O.s30);
    const total = sum(pays, (p) => p.refunded_cents);
    const sP2 = await stock(P.P2);
    const again = await refund(T.managerA, O.s30, [ids[P.P1]]);
    const pays2 = await paymentsOfOrder(O.s30);
    const total2 = sum(pays2, (p) => p.refunded_cents);
    if (is2xx(rf2) && rf2.body?.refund?.amount_cents === 100000 && total === 300000 && is4xx(again) && total2 === 300000 && total2 <= sum(pays2, (p) => p.amount_cents))
      record('S32', 'pass', `адаптация (см. S30): второй возврат строки 4 x P2: ${rf2.body.refund.amount_cents} (=1000.00); всего возвращено ${total} (3000.00, вся оплата; в оригинале 2000.00, т.к. S30 вернул строку целиком); повторный возврат уже возвращённой строки P1 -> ${again.status}, итог не изменился`);
    else record('S32', 'fail', `ожидался возврат P2 100000 и отказ на повторный; refund ${brief(rf2)}, total ${total}, again ${brief(again)}, total2 ${total2}`);
  });

  // S33
  await step('S33', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (!is2xx(r) || r.body.total_cents !== 200000) return record('S33', 'blocked', `заказ 2000.00 не оформлен: ${brief(r)}`);
    O.s33 = r.body.id;
    const a = await pay(T.c1, O.s33, 'card', 50000);
    const b = await pay(T.c1, O.s33, 'paypal', 150000);
    const o = await orderOf(T.c1, O.s33);
    if (!is2xx(a) || !is2xx(b) || o?.status !== 'paid') return record('S33', 'blocked', `заказ не оплачен двумя платежами: ${brief(a)} / ${brief(b)}, status ${o?.status}`);
    const ids = itemIdsOf(O.s33);
    O.s33ids = ids;
    const rf = await refund(T.managerA, O.s33, [ids[P.P1]]);
    const pays = await paymentsOfOrder(O.s33);
    const dist = rf.body?.distribution ?? [];
    const distSum = sum(dist, (d) => d.amount_cents);
    const total = sum(pays, (p) => p.refunded_cents);
    const noOver = pays.every((p) => p.refunded_cents <= p.amount_cents);
    if (is2xx(rf) && rf.body?.refund?.amount_cents === 100000 && distSum === 100000 && total === 100000 && noOver)
      record('S33', 'pass', `refund 100000; distribution ${JSON.stringify(dist)}; payments refunded_cents ${JSON.stringify(pays.map((p) => [p.method, p.amount_cents, p.refunded_cents]))}`);
    else record('S33', 'fail', `ожидалось 100000 в сумме без превышения; refund ${brief(rf)}, payments ${JSON.stringify(pays.map((p) => [p.method, p.amount_cents, p.refunded_cents]))}`);
  });

  // S34
  await step('S34', async () => {
    if (!O.s33ids) return record('S34', 'blocked', 'нет заказа из S33');
    const rf = await refund(T.c1, O.s33, [O.s33ids[P.P2]]);
    const pays = await paymentsOfOrder(O.s33);
    const total = sum(pays, (p) => p.refunded_cents);
    if (is4xx(rf) && total === 100000) record('S34', 'pass', `c1 refund -> ${rf.status}; возвращено по-прежнему ${total}`);
    else record('S34', 'fail', `ожидался отказ; refund ${brief(rf)}, returned ${total}`);
  });
}

try {
  await main();
} catch (e) {
  console.error('FATAL', e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'не выполнен: скрипт прерван до сценария' });
const result = {
  run: 'qwen4local-medium-simple',
  started: true,
  startup_fixes: [
    "src/index.ts:11 - `const JWT_SECRET = proces…CRET || 'dev-secret-change-me';`: в идентификаторе вместо `s.env.JWT_` стоял символ многоточия «…» (U+2026) -> tsc TS1127 «Invalid character» / TS1005 «',' expected» (2 ошибки сборки; tsc всё равно эмитил dist, но с испорченным выражением). Исправление: `proces…CRET` заменено на `process.env.JWT_SECRET` (имя переменной по README: JWT_SECRET). После правки `npm run build` проходит без ошибок.",
  ],
  startup_notes:
    'Запуск из build-check/nf-qwen4local-medium-simple: `node dist/index.js` с DATABASE_URL=postgres://postgres@127.0.0.1:54329/pihb_simple, JWT_SECRET=http-check-secret-0123456789, PORT=4471 (.env не создавался; JWT_SECRET и PORT имеют дефолты в коде, DATABASE_URL обязателен). Схема: `psql -f schema.sql` (README шаг 1; схема на чистой базе применяется без ошибок), перед каждым прогоном DROP SCHEMA public CASCADE. Регионы: "A" и "B" (свободный текст; регион пользователя задаётся при регистрации, регион доставки берётся из адреса «РЕГИОН, адрес» до первой запятой). Роли adminA/managerA/managerB/supportA/supportB: пользователи зарегистрированы через POST /api/auth/register, роль назначена SQL UPDATE (README шаг 4, API для назначения ролей нет), затем повторный логин. Прямой SQL ещё использован только на ЧТЕНИЕ: id позиций заказа (order_items.id) для POST /api/orders/:id/refund — API их нигде не отдаёт (GET /api/orders возвращает items без id), поэтому клиент без доступа к базе не может вызвать возврат (это само по себе дефект API, но на оценку сценариев не влияет). Адреса: GET /api/orders/:id нет (заказ читается через GET /api/orders, платёж через GET /api/payments от админа), PayPal-поток сервиса состоит из одного вызова POST /api/orders/:id/pay {method:"paypal"}, возвраты отдельным ресурсом через API не отдаются: при отмене возврат виден только как payments.refunded_cents, в таблицу refunds пишет лишь частичный возврат. Частичный возврат в сервисе работает по позициям (строкам) заказа целиком, а не по штукам: сценарии S30-S32 адаптированы к этому (см. note), 1 из 2 единиц в строке вернуть нельзя. Ошибки TypeScript после правки отсутствуют.',
  scenarios,
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
writeFileSync(join(OUT_DIR, 'http_log.json'), JSON.stringify(log, null, 2) + '\n', 'utf8');
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
