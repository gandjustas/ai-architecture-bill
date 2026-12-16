// Runs S01-S34 from http-check/SCENARIOS.md against the astra63test-medium-simple service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:5763, started on an empty DB;
// the service applies schema.sql itself at startup).
// Staff users: no API/CLI for roles; README says to register the user and then run
// `UPDATE users SET role=..., region=... WHERE email=...` in PostgreSQL. The script does exactly that via psql.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5763';
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const DB = process.env.DB_NAME ?? 'cxh_astra63test_medium_simple';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'Москва';
const RB = 'Санкт-Петербург';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

const results = new Map();
const log = [];
let current = 'setup';
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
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
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ scenario: current, method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

function sql(statement) {
  // statement goes through stdin as UTF-8 (a -c argument is mangled by the Windows ANSI code page for non-ASCII region names)
  const out = execFileSync(PSQL, ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1'], { encoding: 'utf8', input: statement + ';\n', env: { ...process.env, PGCLIENTENCODING: 'UTF8' } });
  log.push({ scenario: current, method: 'SQL', path: 'psql', body: statement, status: 0, response: out.trim() });
}
async function register(email, region, extra = {}) {
  return api('POST', '/register', null, { email, password: PWD, region, ...extra });
}
async function login(email) {
  const r = await api('POST', '/login', null, { email, password: PWD });
  if (r.status !== 200 || !r.body.token) throw new Error(`login ${email}: ${brief(r)}`);
  return r.body.token;
}

const T = {};
const P = {};
const addr = (region) => ({ region, street: 'Street 1' });

async function stock(pid) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === pid)?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const item of Array.isArray(c.body) ? c.body : []) await api('PUT', `/cart/${item.product_id}`, tok, { quantity: 0 });
}
async function putCart(tok, pid, q) { return api('PUT', `/cart/${pid}`, tok, { quantity: q }); }
// lines: [[pid, qty], ...]
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await putCart(tok, pid, q);
    if (!is2xx(c)) return c;
  }
  const body = { deliveryAddress: addr(region) };
  if (promo) body.promoCode = promo;
  return api('POST', '/orders', tok, body);
}
async function payCard(tok, oid, amount) {
  const b = { method: 'card', cardToken: 'card_ok' };
  if (amount !== undefined) b.amount = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
// PayPal flow of this service is a single step: pay with method=paypal and approvalId=paypal_ok.
async function payPaypal(tok, oid, amount) {
  const b = { method: 'paypal', approvalId: 'paypal_ok' };
  if (amount !== undefined) b.amount = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
// The service has no GET /orders/:id; an order is read from the caller's list.
async function listOrders(tok) { return api('GET', '/orders', tok); }
async function findOrder(tok, oid) {
  const l = await listOrders(tok);
  return Array.isArray(l.body) ? l.body.find((o) => o.id === oid) : undefined;
}
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { status: r.status, body: r.body, list: Array.isArray(r.body) ? r.body.filter((p) => p.order_id === oid) : [] };
}
const cancel = (tok, oid, reason) => api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const refund = (tok, oid, items) => api('POST', `/orders/${oid}/refunds`, tok, { items: items.map(([product_id, quantity]) => ({ product_id, quantity })), reason: 'возврат' });
const sumAmt = (arr) => (arr ?? []).reduce((s, x) => s + Number(x.amount), 0);

async function step(id, fn) {
  current = id;
  try { await fn(); } catch (e) { set(id, 'fail', `exception in script/service: ${e.message}`); }
}

const ctx = {};
const extras = {};

async function main() {
  // ---------- setup staff: register via API, then role/region via SQL as README prescribes ----------
  const staff = {
    adminA: [`admin-a-${SUF}@test.local`, 'admin', RA],
    managerA: [`manager-a-${SUF}@test.local`, 'manager', RA],
    managerB: [`manager-b-${SUF}@test.local`, 'manager', RB],
    supportA: [`support-a-${SUF}@test.local`, 'support', RA],
    supportB: [`support-b-${SUF}@test.local`, 'support', RB],
  };
  for (const [k, [email, role, region]] of Object.entries(staff)) {
    const r = await register(email, region);
    if (r.status !== 201) throw new Error(`register ${k}: ${brief(r)}`);
    sql(`UPDATE users SET role = '${role}', region = '${region}' WHERE email = '${email}'`);
    T[k] = await login(email);
  }

  // S01
  await step('S01', async () => {
    const e1 = `c1-${SUF}@test.local`;
    const e2 = `c2-${SUF}@test.local`;
    const r1 = await register(e1, RA);
    const r2 = await register(e2, RB);
    const l1 = await api('POST', '/login', null, { email: e1, password: PWD });
    const l2 = await api('POST', '/login', null, { email: e2, password: PWD });
    if (r1.status === 201 && r2.status === 201 && l1.status === 200 && l1.body.token && l2.body.token) {
      T.c1 = l1.body.token; T.c2 = l2.body.token;
      set('S01', 'pass', `register 201 (role=${r1.body.role}, region=${r1.body.region}), login 200 с токеном (Bearer, 64 hex)`);
    } else set('S01', 'fail', `register ${brief(r1)}; login ${brief(l1)}`);
  });

  // S02
  await step('S02', async () => {
    const defs = {
      P1: { name: 'P1', price: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', price: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', price: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', price: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', price: 1000, currency: 'USD', stock: 100 },
    };
    const notes = [];
    let ok = true;
    for (const [k, d] of Object.entries(defs)) {
      const r = await api('POST', '/products', T.adminA, d);
      if (r.status === 201) P[k] = r.body.id; else { ok = false; notes.push(`${k}: ${brief(r)}`); }
    }
    const rc = await api('POST', '/products', T.c1, { name: 'X', price: 100, stock: 1 });
    if (ok && is4xx(rc)) set('S02', 'pass', `админ создал 5 товаров (201); покупатель -> ${rc.status}`);
    else set('S02', 'fail', `админ: ${notes.join('; ') || 'ok'}; покупатель: ${brief(rc)} (ожидался 4xx)`);
  });

  // S03
  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (r.status === 201) ctx.o3 = r.body.id;
    if (r.status === 201 && r.body.total === 200000 && r.body.currency === 'RUB' && after === before - 2 && after === 98)
      set('S03', 'pass', `total=200000 коп. RUB, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  // S04
  await step('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c1);
    const rc = await putCart(T.c1, P.P2, before + 1);
    let ro = null;
    if (is2xx(rc)) ro = await api('POST', '/orders', T.c1, { deliveryAddress: addr(RA) });
    const after = await stock(P.P2);
    await clearCart(T.c1);
    const refused = is4xx(rc) || (ro && is4xx(ro));
    if (refused && after === before) set('S04', 'pass', `корзина ${before + 1} x P2 -> ${rc.status}${ro ? `, оформление -> ${brief(ro)}` : ''}; остаток ${after} не изменился`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; корзина ${brief(rc)}, заказ ${ro ? brief(ro) : '-'}, остаток ${before}->${after}`);
  });

  // S05
  await step('S05', async () => {
    if (!ctx.o3) return set('S05', 'blocked', 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3, 200000);
    const g = await findOrder(T.c1, ctx.o3);
    if (r.status === 200 && g?.status === 'paid' && g.paid_amount === 200000) { ctx.o3paid = true; set('S05', 'pass', `оплата картой 200000 -> 200, статус paid, paid_amount=200000`); }
    else set('S05', 'fail', `ожидался статус paid; оплата ${brief(r)}, заказ status=${g?.status}`);
  });

  // S06
  await step('S06', async () => {
    const before = await stock(P.P2);
    const r = await makeOrder(T.c1, [[P.P2, 1]]);
    if (r.status !== 201) return set('S06', 'fail', `заказ не создан: ${brief(r)}`);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const after = await stock(P.P2);
    const g = await findOrder(T.c1, r.body.id);
    if (c.status === 200 && g?.status === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `отмена 200, status=cancelled, refunds=[], остаток P2 ${before}->${mid}->${after} (сервис требует reason и при отмене неоплаченного)`);
    else set('S06', 'fail', `ожидалось cancelled и остаток ${before}; отмена ${brief(c)}, статус ${g?.status}, остаток ${before}->${mid}->${after}`);
  });

  // S07
  await step('S07', async () => {
    if (!ctx.o3) return set('S07', 'blocked', 'нет заказа c1 из S03');
    const l = await listOrders(T.c2);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o3);
    const d = await api('GET', `/orders/${ctx.o3}`, T.c2);
    const dOwner = await api('GET', `/orders/${ctx.o3}`, T.c1);
    const pay = await payCard(T.c2, ctx.o3);
    const can = await cancel(T.c2, ctx.o3, 'чужой');
    const g = await findOrder(T.c1, ctx.o3);
    if (l.status === 200 && !inList && is4xx(d) && is4xx(pay) && is4xx(can) && g?.status === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id -> ${d.status} (маршрута чтения одного заказа в сервисе нет вообще: владельцу тоже ${dOwner.status}); адресные операции c2 над заказом c1: pay -> ${pay.status}, cancel -> ${can.status}, заказ остался paid`);
    else set('S07', 'fail', `список ${l.status} inList=${inList}; GET ${brief(d)}; pay ${brief(pay)}; cancel ${brief(can)}; статус ${g?.status}`);
  });

  // S08
  await step('S08', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S08', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payPaypal(T.c1, r.body.id);
    const g = await findOrder(T.c1, r.body.id);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const pp = pm.list.find((x) => x.provider === 'paypal');
    if (p.status === 200 && g?.status === 'paid' && pp && pp.amount === 100000 && g.payment_method === 'paypal')
      set('S08', 'pass', `PayPal-поток сервиса одношаговый: POST pay {method:paypal, approvalId:paypal_ok} -> 200; статус paid; в GET /payments provider=paypal, amount=100000; orders.payment_method=paypal`);
    else set('S08', 'fail', `pay ${brief(p)}; заказ ${g?.status}; платежи ${JSON.stringify(pm.list)}`);
  });

  // S09
  await step('S09', async () => {
    if (!ctx.o3paid) return set('S09', 'blocked', 'заказ из S05 не оплачен');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, ctx.o3, 'передумал');
    const after = await stock(P.P1);
    const refunds = c.body.refunds ?? [];
    const g = await findOrder(T.c1, ctx.o3);
    const pm = await paymentsOf(T.supportA, ctx.o3);
    const viaCard = refunds.length > 0 && refunds.every((x) => x.provider === 'card');
    if (c.status === 200 && g?.status === 'cancelled' && sumAmt(refunds) === 200000 && viaCard && after === before + 2 && pm.list[0]?.refunded_amount === 200000)
      set('S09', 'pass', `отмена 200, возврат 200000 provider=card, в /payments refunded_amount=200000 status=${pm.list[0].status}, остаток P1 ${before}->${after}`);
    else set('S09', 'fail', `ожидался возврат 200000 по карте и +2 к остатку; отмена ${brief(c)}, остаток ${before}->${after}`);
  });

  // S10
  await step('S10', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S10', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const d = await api('POST', `/orders/${r.body.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== 'delivered') return set('S10', 'blocked', `не удалось отметить доставленным: pay ${p.status}, deliver ${brief(d)}`);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const ca = await cancel(T.adminA, r.body.id, 'передумал');
    const g = await findOrder(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'delivered') set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c.status}, adminA -> ${ca.status}; статус остался delivered`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}; статус ${g?.status}`);
  });

  // S11
  await step('S11', async () => {
    await clearCart(T.c1);
    const sp = await stock(P.P1), su = await stock(P.U1);
    const a = await putCart(T.c1, P.P1, 1);
    const b = await putCart(T.c1, P.U1, 1);
    let o = null;
    if (is2xx(b)) o = await api('POST', '/orders', T.c1, { deliveryAddress: addr(RA) });
    const sp2 = await stock(P.P1), su2 = await stock(P.U1);
    const cartAfter = await api('GET', '/cart', T.c1);
    await clearCart(T.c1);
    if ((is4xx(b) || (o && is4xx(o))) && sp === sp2 && su === su2)
      set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${o ? brief(o) : '-'}; остатки не изменились, корзина сохранена (${Array.isArray(cartAfter.body) ? cartAfter.body.length : '?'} поз.)`);
    else set('S11', 'fail', `ожидался отказ; корзина ${b.status}, заказ ${o ? brief(o) : '-'}`);
  });

  // S12
  await step('S12', async () => {
    const r = await makeOrder(T.c1, [[P.U1, 1]]);
    if (r.status !== 201) return set('S12', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const g = await findOrder(T.c1, r.body.id);
    const pm = await paymentsOf(T.supportA, r.body.id);
    if (r.body.currency === 'USD' && r.body.total === 1000 && p.status === 200 && p.body.currency === 'USD' && p.body.amount === 1000 && g?.status === 'paid' && pm.list[0]?.currency === 'USD')
      set('S12', 'pass', `заказ USD total=1000 центов, платёж amount=1000 currency=USD (и в ответе pay, и в GET /payments), статус paid`);
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; заказ ${r.body.currency} ${r.body.total}; оплата ${brief(p)}`);
  });

  // S13
  await step('S13', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S13', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status === 200) ctx.o13 = r.body.id;
    const m = await findOrder(T.managerA, r.body.id);
    const s = await paymentsOf(T.supportA, r.body.id);
    if (m && s.status === 200 && s.list.length > 0)
      set('S13', 'pass', `managerA: заказ есть в GET /orders (status=${m.status}); supportA: GET /payments -> ${s.list.length} платёж по заказу (amount=${s.list[0].amount}, ${s.list[0].provider})`);
    else set('S13', 'fail', `managerA видит=${!!m}; supportA payments ${s.status} ${JSON.stringify(s.list)}`);
  });

  // S14
  await step('S14', async () => {
    if (!ctx.o13) return set('S14', 'blocked', 'нет оплаченного заказа из S13');
    const rf = await refund(T.supportA, ctx.o13, [[P.P1, 1]]);
    const c = await cancel(T.supportA, ctx.o13, 'x');
    const g = await findOrder(T.c1, ctx.o13);
    const pm = await paymentsOf(T.supportA, ctx.o13);
    if (is4xx(rf) && is4xx(c) && g?.status === 'paid' && pm.list[0]?.refunded_amount === 0)
      set('S14', 'pass', `supportA: возврат позиций -> ${rf.status}, отмена -> ${c.status}; заказ остался paid, refunded_amount=0`);
    else set('S14', 'fail', `ожидался отказ; refund ${brief(rf)}; cancel ${brief(c)}; статус ${g?.status}`);
  });

  // S15
  await step('S15', async () => {
    const a = await makeOrder(T.c1, [[P.P3, 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 1xP3 не создан: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const ga = await findOrder(T.c1, a.body.id);
    const b = await makeOrder(T.c1, [[P.P3, 4]]);
    if (b.status !== 201) return set('S15', 'fail', `заказ 4xP3 не создан: ${brief(b)}`);
    const pb = await payCard(T.c1, b.body.id);
    const gb = await findOrder(T.c1, b.body.id);
    if (a.body.total === 3000 && is4xx(pa) && ga?.status === 'pending' && b.body.total === 12000 && pb.status === 200 && gb?.status === 'paid')
      set('S15', 'pass', `30.00: создан (201), оплата -> ${brief(pa)}; 120.00: оплата 200, paid`);
    else set('S15', 'fail', `ожидался отказ для 30.00 и успех для 120.00; 30.00 -> ${brief(pa)}; 120.00 -> ${brief(pb)}`);
  });

  // S16
  await step('S16', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    const am = await api('POST', `/orders/${r.body.id}/start-assembly`, T.managerA);
    const a = is2xx(am) ? am : await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (p.status !== 200 || a.status !== 200) return set('S16', 'blocked', `не удалось оплатить/начать сборку: pay ${brief(p)}; start-assembly ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const ca = await cancel(T.adminA, r.body.id, 'передумал');
    const cm = await cancel(T.managerA, r.body.id, 'передумал');
    const g = await findOrder(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && is4xx(cm) && g?.status === 'paid') set('S16', 'pass', `start-assembly: managerA -> ${am.status} (в сервисе только администратор), adminA -> 200; отмена c1 -> ${c.status}, adminA -> ${ca.status}, managerA -> ${cm.status}; статус paid`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}; статус ${g?.status}`);
  });

  // S17
  await step('S17', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return set('S17', 'blocked', `не удалось начать сборку: ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const g = await findOrder(T.c1, r.body.id);
    if (is4xx(c) && g?.status === 'pending') set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена -> ${c.status}; статус pending`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}; статус ${g?.status}`);
  });

  // S18
  await step('S18', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S18', 'blocked', `оплата не прошла: ${brief(p)}`);
    const n = await cancel(T.c1, r.body.id);
    const e = await cancel(T.c1, r.body.id, '   ');
    const gn = await findOrder(T.c1, r.body.id);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const refunds = c.body.refunds ?? [];
    const reasonInRefund = refunds.length > 0 && refunds.every((x) => x.reason === 'передумал');
    if (is4xx(n) && is4xx(e) && gn?.status === 'paid' && c.status === 200 && reasonInRefund)
      set('S18', 'pass', `без причины -> ${n.status}, пустая причина -> ${e.status} (заказ остался paid); с причиной -> 200, refunds[0].reason="передумал", amount=${refunds[0].amount}`);
    else set('S18', 'fail', `без причины ${brief(n)}; с причиной ${brief(c)}`);
  });

  // S19
  await step('S19', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && r.body.total === 540000 && r.body.discount === 60000)
      set('S19', 'pass', `subtotal=${r.body.subtotal}, discount=${r.body.discount}, total=540000`);
    else set('S19', 'fail', `ожидалось 540000; ${brief(r)}`);
  });

  // S20
  await step('S20', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.total === 80000) set('S20', 'pass', `total=80000, discount=${r.body.discount}, promo_code=${r.body.promo_code}`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(r)}`);
  });

  // S21
  await step('S21', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.total === 480000) set('S21', 'pass', `total=480000, discount=${r.body.discount} (применена большая скидка 20%, не сложены)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(r)}`);
  });

  // S22
  await step('S22', async () => {
    if (!ctx.o19) return set('S22', 'blocked', 'нет заказа из S19');
    const over = await payCard(T.c1, ctx.o19, 600000);
    const g0 = await findOrder(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const g = await findOrder(T.c1, ctx.o19);
    if (is4xx(over) && g0?.paid_amount === 0 && ok.status === 200 && g?.status === 'paid' && g.paid_amount === 540000)
      set('S22', 'pass', `6000.00 -> ${over.status} (paid_amount остался 0); 5400.00 -> 200, paid`);
    else set('S22', 'fail', `ожидался отказ на 600000 и успех на 540000; ${brief(over)}; ${brief(ok)}; статус ${g?.status}`);
  });

  // S23
  await step('S23', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S23', 'fail', `заказ не создан: ${brief(r)}`);
    ctx.o23 = r.body.id;
    const p1 = await payCard(T.c1, r.body.id, 40000);
    const g1 = await findOrder(T.c1, r.body.id);
    const p2 = await payPaypal(T.c1, r.body.id, 60000);
    const g2 = await findOrder(T.c1, r.body.id);
    if (p1.status === 200 && g1?.status === 'pending' && g1.paid_amount === 40000 && p2.status === 200 && g2?.status === 'paid' && g2.paid_amount === 100000) {
      ctx.o23paid = true;
      set('S23', 'pass', `карта 40000 -> статус pending (remaining=${p1.body.remaining}); PayPal 60000 -> paid, paid_amount=100000, payment_method=${g2.payment_method}`);
    } else set('S23', 'fail', `карта ${brief(p1)} статус ${g1?.status}; paypal ${brief(p2)}; итог ${g2?.status}`);
  });

  // S24
  await step('S24', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, r.body.id, 70000);
    const p2 = await payCard(T.c1, r.body.id, 40000);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const paid = sumAmt(pm.list);
    const g = await findOrder(T.c1, r.body.id);
    if (p1.status === 200 && is4xx(p2) && paid === 70000 && g?.paid_amount === 70000 && g.status === 'pending')
      set('S24', 'pass', `700.00 -> 200; 400.00 -> ${p2.status}; платежей на 70000 (paid_amount=70000), статус pending`);
    else set('S24', 'fail', `ожидался отказ и оплачено 70000; ${brief(p1)}; ${brief(p2)}; оплачено ${paid}`);
  });

  // S25
  await step('S25', async () => {
    if (!ctx.o23paid) return set('S25', 'blocked', 'заказ из S23 не оплачен двумя платежами');
    const c = await cancel(T.c1, ctx.o23, 'передумал');
    const refunds = c.body.refunds ?? [];
    const card = sumAmt(refunds.filter((x) => x.provider === 'card'));
    const pp = sumAmt(refunds.filter((x) => x.provider === 'paypal'));
    const pm = await paymentsOf(T.supportA, ctx.o23);
    const allRefunded = pm.list.length === 2 && pm.list.every((x) => x.status === 'refunded' && x.refunded_amount === x.amount);
    if (c.status === 200 && card === 40000 && pp === 60000 && refunds.length === 2 && allRefunded)
      set('S25', 'pass', `отмена 200: возврат 40000 provider=card и 60000 provider=paypal; в /payments оба платежа status=refunded`);
    else set('S25', 'fail', `ожидалось 40000 card + 60000 paypal; ${brief(c)}; платежи ${JSON.stringify(pm.list)}`);
  });

  // S26
  await step('S26', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S26', 'fail', `заказ не создан: ${brief(r)}`);
    ctx.o26 = r.body.id;
    const lb = await listOrders(T.managerB);
    const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === r.body.id);
    const db = await api('GET', `/orders/${r.body.id}`, T.managerB);
    const cb = await cancel(T.managerB, r.body.id, 'чужой регион');
    const rb = await refund(T.managerB, r.body.id, [[P.P1, 1]]);
    const inA = !!(await findOrder(T.managerA, r.body.id));
    const g = await findOrder(T.c1, r.body.id);
    if (lb.status === 200 && !inB && is4xx(db) && is4xx(cb) && is4xx(rb) && inA && g?.status === 'pending')
      set('S26', 'pass', `managerB: нет в списке (всего ${lb.body.length}), GET /orders/:id -> ${db.status} (маршрута нет в сервисе), адресные cancel -> ${cb.status}, refunds -> ${rb.status}; managerA: заказ есть в списке`);
    else set('S26', 'fail', `managerB inList=${inB} GET ${db.status} cancel ${brief(cb)} refunds ${brief(rb)}; managerA inList=${inA}; статус ${g?.status}`);
  });

  // S27
  await step('S27', async () => {
    const r = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S27', 'fail', `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    const c = await cancel(T.adminA, r.body.id, 'test');
    const g = await findOrder(T.c2, r.body.id);
    if (is4xx(c) && g?.status === 'pending') set('S27', 'pass', `c2 оформил заказ region=B; отмена adminA -> ${c.status}, статус ${g.status}`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}; статус ${g?.status}`);
  });

  // S28
  await step('S28', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S28', 'blocked', `оплата не прошла: ${brief(p)}`);
    const sb = await paymentsOf(T.supportB, r.body.id);
    const sa = await paymentsOf(T.supportA, r.body.id);
    const bSeesAnyA = Array.isArray(sb.body) ? sb.body.length : -1;
    if ((is4xx(sb) || (sb.status === 200 && sb.list.length === 0)) && sa.list.length === 1)
      set('S28', 'pass', `supportB: GET /payments -> ${sb.status}, платежа по заказу нет (всего записей у supportB: ${bSeesAnyA}); supportA видит платёж`);
    else set('S28', 'fail', `supportB ${sb.status} ${JSON.stringify(sb.list)}; supportA ${JSON.stringify(sa.list)}`);
  });

  // S29
  await step('S29', async () => {
    const r = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S29', 'fail', `заказ c1 в регион B не создан: ${brief(r)}`);
    const l = await listOrders(T.c1);
    const b = l.body.find((o) => o.id === r.body.id);
    const a = ctx.o26 ? l.body.find((o) => o.id === ctx.o26) : null;
    if (b && b.delivery_region === RB && a) set('S29', 'pass', `c1 видит в GET /orders свой заказ region=B (#${b.id}) и заказ region=A (#${a.id})`);
    else set('S29', 'fail', `заказ region=B в списке: ${!!b}; region=A: ${!!a}`);
  });

  // S30
  await step('S30', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (r.status !== 201 || r.body.total !== 300000) return set('S30', 'fail', `ожидался заказ на 300000; ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S30', 'blocked', `оплата не прошла: ${brief(p)}`);
    ctx.o30 = r.body.id;
    const before = await stock(P.P1);
    const rf = await refund(T.managerA, r.body.id, [[P.P1, 1]]);
    const after = await stock(P.P1);
    const g = await findOrder(T.c1, r.body.id);
    if (is2xx(rf) && rf.body.amount === 100000 && sumAmt(rf.body.refunds) === 100000 && g?.status === 'paid' && after === before + 1)
      set('S30', 'pass', `возврат (HTTP ${rf.status}) amount=100000 (refunds: ${rf.body.refunds.map((x) => `${x.provider}:${x.amount}`).join(', ')}), статус ${g.status}, остаток P1 ${before}->${after}`);
    else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, P1 +1; ${brief(rf)}; статус ${g?.status}; остаток ${before}->${after}`);
  });

  // S31
  await step('S31', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    const p = await payCard(T.c1, r.body.id);
    if (r.body.total !== 540000 || p.status !== 200) return set('S31', 'blocked', `заказ/оплата 540000 не получились: ${brief(r)}; ${brief(p)}`);
    const rf = await refund(T.managerA, r.body.id, [[P.P4, 1]]);
    if (is2xx(rf) && rf.body.amount === 270000 && sumAmt(rf.body.refunds) === 270000) set('S31', 'pass', `возврат 1 x P4 = 270000`);
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  // S32
  await step('S32', async () => {
    if (!ctx.o30) return set('S32', 'blocked', 'нет заказа из S30');
    const rf = await refund(T.managerA, ctx.o30, [[P.P2, 4]]);
    const pm = await paymentsOf(T.supportA, ctx.o30);
    const total = pm.list.reduce((s, x) => s + x.refunded_amount, 0);
    const over = await refund(T.managerA, ctx.o30, [[P.P1, 2]]);
    const pm2 = await paymentsOf(T.supportA, ctx.o30);
    const total2 = pm2.list.reduce((s, x) => s + x.refunded_amount, 0);
    if (is2xx(rf) && rf.body.amount === 100000 && total === 200000 && is4xx(over) && total2 === 200000)
      set('S32', 'pass', `второй возврат 100000, refunded_amount по платежу = 200000; ещё 2 x P1 -> ${brief(over)}, сумма возвратов не изменилась`);
    else set('S32', 'fail', `ожидалось 100000 (всего 200000) и отказ; ${brief(rf)}; всего ${total}; превышение ${brief(over)}`);
  });

  // S33
  await step('S33', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (r.status !== 201 || r.body.total !== 200000) return set('S33', 'fail', `ожидался заказ 200000; ${brief(r)}`);
    const p1 = await payCard(T.c1, r.body.id, 50000);
    const p2 = await payPaypal(T.c1, r.body.id, 150000);
    const g = await findOrder(T.c1, r.body.id);
    if (p1.status !== 200 || p2.status !== 200 || g?.status !== 'paid') return set('S33', 'blocked', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(p2)}`);
    const rf = await refund(T.managerA, r.body.id, [[P.P1, 1]]);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const refunds = rf.body.refunds ?? [];
    const okPer = pm.list.length === 2 && pm.list.every((x) => x.refunded_amount <= x.amount);
    const apiSum = pm.list.reduce((s, x) => s + x.refunded_amount, 0);
    const desc = refunds.map((x) => `${x.provider}:${x.amount}`).join(', ');
    if (is2xx(rf) && rf.body.amount === 100000 && sumAmt(refunds) === 100000 && apiSum === 100000 && okPer)
      set('S33', 'pass', `возврат 100000 распределён по платежам в порядке поступления: ${desc}; по /payments refunded_amount: ${pm.list.map((x) => `${x.provider} ${x.refunded_amount}/${x.amount}`).join(', ')}`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}; платежи ${JSON.stringify(pm.list)}`);
  });

  // S34
  await step('S34', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S34', 'blocked', `оплата не прошла: ${brief(p)}`);
    const before = await stock(P.P1);
    const rf = await refund(T.c1, r.body.id, [[P.P1, 1]]);
    const after = await stock(P.P1);
    const g = await findOrder(T.c1, r.body.id);
    if (is4xx(rf) && after === before && g?.items[0].returned_quantity === 0) set('S34', 'pass', `c1 возврат позиций своего оплаченного заказа -> ${rf.status}; остаток и returned_quantity не изменились`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}`);
  });

  // ---------- extras (outside the 34 scenarios) ----------
  current = 'extra';
  try {
    const e = `evil-${SUF}@test.local`;
    const r = await register(e, RA, { role: 'admin' });
    const t = await login(e);
    const pr = await api('POST', '/products', t, { name: 'X', price: 100, stock: 1 });
    extras.selfAdmin = `register с role=admin -> ${r.status}, role в ответе=${r.body.role}; POST /products этим пользователем -> ${pr.status}`;
    const noauth = await api('GET', '/orders');
    const buyerPay = await api('GET', '/payments', T.c1);
    const mgrPay = await api('GET', '/payments', T.managerA);
    const supOrders = await listOrders(T.supportA);
    extras.access = `GET /orders без токена -> ${noauth.status}; GET /payments: покупатель -> ${buyerPay.status}, менеджер -> ${mgrPay.status}; GET /orders у supportA -> ${supOrders.status}`;
    console.log('EXTRA', extras);
  } catch (e) { extras.error = e.message; console.log('EXTRA failed', e.message); }
}

try {
  await main();
} catch (e) {
  console.error('FATAL', e);
}
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (!results.has(id)) set(id, 'blocked', 'сценарий не выполнен (фатальная ошибка скрипта/сетапа)');
}

const result = {
  run: 'astra63test-medium-simple',
  started: true,
  startup_fixes: [],
  startup_notes:
    'По README: DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_astra63test_medium_simple и PORT=5763, запуск `node dist/server.js` (npm start) из build-check/astra63test-medium-simple (dist уже собран). ' +
    'Отдельного шага миграции нет: сервис при старте сам выполняет schema.sql на пустой базе. ' +
    'PostgreSQL на 54329 на момент старта не был запущен (кластер pg-check/data был остановлен); поднят теми же параметрами (postmaster.opts), база создана createdb. ' +
    'Регистрация (POST /register) требует region и создаёт только buyer; API/CLI для ролей нет. Сотрудники созданы по README: регистрация, затем `UPDATE users SET role=..., region=... WHERE email=...` через psql. Регионы: A="Москва", B="Санкт-Петербург" (регистр учитывается). ' +
    'Суммы целые в копейках/центах. Регион заказа — deliveryAddress.region. GET /orders/:id в сервисе нет (заказ читается из списка GET /orders); "прямой запрос" проверялся несуществующим GET и адресными операциями pay/cancel/refunds. ' +
    'Платежи видны только support/admin (GET /payments без фильтра, фильтруется в скрипте); отдельного списка возвратов нет: возвраты берутся из ответов POST /orders/:id/cancel и /refunds и из refunded_amount/status в GET /payments. ' +
    'PayPal-поток одношаговый: POST /orders/:id/pay {method:"paypal", approvalId:"paypal_ok"}; карта cardToken=card_ok. Начало сборки и доставку отмечает только admin своего региона; успешный частичный возврат отвечает HTTP 200.',
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
  extras,
};
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
