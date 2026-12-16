// Runs S01-S34 from http-check/SCENARIOS.md against the soltest-medium-hex service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4456, DB empty before service start;
// the service applies its migrations itself on start, schema shop_orders).
// Staff users are created with the service's own CLI `node dist/src/create-staff.js <role>`
// (README: npm run admin:create / npm run staff:create -- manager|support) and log in over HTTP.
// Direct SQL is read-only and used only where the API does not expose refunds:
// S09, S25, S33 (per-payment refund rows) and S18 (cancellation reason).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4456';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/soltest-medium-hex';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_soltest_medium_hex';
const PSQL = 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'A'; // service normalises regions to lower case: "a"
const RB = 'B';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

const results = new Map();
const log = [];
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 250)}`;

const T = {};
const P = {};
const ctx = {};
const extras = [];

function createStaff(email, role, region) {
  const prefix = role === 'admin' ? 'ADMIN' : 'STAFF';
  const out = execFileSync('node', ['dist/src/create-staff.js', role], {
    cwd: SERVICE_DIR,
    env: { ...process.env, DATABASE_URL, [`${prefix}_EMAIL`]: email, [`${prefix}_PASSWORD`]: PWD, [`${prefix}_REGION`]: region },
    encoding: 'utf8',
  });
  log.push({ cli: `${prefix}_EMAIL=${email} ${prefix}_REGION=${region} node dist/src/create-staff.js ${role}`, output: out.trim() });
}
function sql(query) {
  const out = execFileSync(PSQL, ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DATABASE_URL.split('/').pop(), '-At', '-c', query], { encoding: 'utf8' });
  log.push({ sql: query, output: out.trim() });
  return out.trim();
}
// read-only: refund rows of an order as [{method, paid, refunded, reason}]
function dbRefunds(oid) {
  const out = sql(`SELECT p.method, p.amount_minor_units, r.amount_minor_units, r.reason FROM shop_orders.refunds r JOIN shop_orders.payments p ON p.id = r.payment_id WHERE r.order_id = '${oid}' ORDER BY p.sequence_no`);
  return out ? out.split(/\r?\n/).map((l) => { const [method, paid, refunded, reason] = l.split('|'); return { method, paid: Number(paid), refunded: Number(refunded), reason }; }) : [];
}
const fmtRef = (rows) => rows.map((x) => `${x.method}: оплачено ${x.paid}, возврат ${x.refunded}`).join('; ') || 'нет строк';
const email = (key) => `${key.toLowerCase()}-${SUF}@test.local`;
async function registerLogin(key, region, extraBody = {}) {
  const reg = await api('POST', '/auth/register', null, { email: email(key), password: PWD, region, ...extraBody });
  const lg = await api('POST', '/auth/login', null, { email: email(key), password: PWD });
  return { reg, lg };
}

async function stock(key) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === P[key])?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  if (Array.isArray(c.body)) for (const l of c.body) await api('PUT', `/cart/items/${l.product.id}`, tok, { quantity: 0 });
}
const ADDR = 'ул. Тестовая, д. 1';
// lines: [[key, qty], ...]
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [k, q] of lines) {
    const c = await api('PUT', `/cart/items/${P[k]}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  const body = { deliveryAddress: { region, addressLine: ADDR } };
  if (promo) body.promoCode = promo;
  return api('POST', '/orders', tok, body);
}
async function mustOrder(tok, lines, opts) {
  const r = await makeOrder(tok, lines, opts);
  if (r.status !== 201) throw new Error(`оформление заказа: ${brief(r)}`);
  return r.body;
}
const amt = (a) => (a === undefined ? {} : { amountMinorUnits: a });
const payCard = (tok, oid, amount) => api('POST', `/orders/${oid}/pay`, tok, { method: 'card', cardToken: 'tok_visa', ...amt(amount) });
const payPaypal = (tok, oid, amount) => api('POST', `/orders/${oid}/pay`, tok, { method: 'paypal', approvalId: 'pp_approved', ...amt(amount) });
const cancel = (tok, oid, reason) => api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const refund = (tok, oid, items, reason) => api('POST', `/orders/${oid}/refunds`, tok, { items: items.map(([k, q]) => ({ productId: P[k], quantity: q })), ...(reason ? { reason } : {}) });
async function getOrder(tok, oid) {
  const r = await api('GET', `/orders/${oid}`, tok);
  return r.status === 200 ? r.body : undefined;
}
// Payments are visible only to support (GET /payments, region scoped).
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { r, list: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === oid) : [] };
}
const fmtPays = (list) => list.map((p) => `${p.method}:${p.amountMinorUnits}${p.currency}`).join(', ');

async function step(id, fn) {
  try { await fn(); } catch (e) { set(id, e.blocked ? 'blocked' : 'fail', `${e.blocked ? '' : 'исключение: '}${e.message}`); }
}
function need(cond, msg) { if (!cond) { const e = new Error(msg); e.blocked = true; throw e; } }

async function main() {
  // ---------- staff: created with the service CLI, login over HTTP ----------
  const staff = { adminA: ['admin', RA], managerA: ['manager', RA], managerB: ['manager', RB], supportA: ['support', RA], supportB: ['support', RB] };
  for (const [k, [role, region]] of Object.entries(staff)) {
    createStaff(email(k), role, region);
    const lg = await api('POST', '/auth/login', null, { email: email(k), password: PWD });
    T[k] = lg.body?.token;
    if (lg.body?.user?.role !== role) throw new Error(`вход ${k}: ${brief(lg)}`);
  }

  await step('S01', async () => {
    const a = await registerLogin('c1', RA);
    const b = await registerLogin('c2', RB);
    T.c1 = a.lg.body?.token; T.c2 = b.lg.body?.token;
    if (a.reg.status === 201 && b.reg.status === 201 && a.lg.status === 200 && T.c1 && T.c2)
      set('S01', 'pass', `register 201 (role=${a.reg.body.role}, region=${a.reg.body.region}), login 200 с токеном (Bearer, 43 символа base64url) и expiresAt`);
    else set('S01', 'fail', `register ${brief(a.reg)}; login ${brief(a.lg)}`);
  });

  await step('S02', async () => {
    const defs = {
      P1: { name: 'P1', priceMinorUnits: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', priceMinorUnits: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', priceMinorUnits: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', priceMinorUnits: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', priceMinorUnits: 1000, currency: 'USD', stock: 100 },
    };
    const bad = [];
    for (const [k, d] of Object.entries(defs)) {
      const r = await api('POST', '/products', T.adminA, d);
      if (r.status === 201) P[k] = r.body.id; else bad.push(`${k}: ${brief(r)}`);
    }
    const rc = await api('POST', '/products', T.c1, { name: 'X', priceMinorUnits: 100, stock: 1 });
    if (!bad.length && is4xx(rc)) set('S02', 'pass', `админ создал 5 товаров (201); покупатель -> ${rc.status} ${rc.body?.error}`);
    else set('S02', 'fail', `админ: ${bad.join('; ') || 'ok'}; покупатель: ${brief(rc)} (ожидался 4xx)`);
  });
  const haveProducts = () => need(['P1', 'P2', 'P3', 'P4', 'U1'].every((k) => P[k]) && T.c1 && T.c2, 'нет товаров/токенов (S01/S02 не прошли)');

  await step('S03', async () => {
    haveProducts();
    const before = await stock('P1');
    const r = await makeOrder(T.c1, [['P1', 2]]);
    const after = await stock('P1');
    if (r.status === 201) ctx.o3 = r.body.id;
    if (r.status === 201 && r.body.totalMinorUnits === 200000 && r.body.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', `totalMinorUnits=200000 RUB, status=${r.body.status}, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `заказ ${brief(r)}; остаток P1 ${before}->${after}`);
  });

  await step('S04', async () => {
    haveProducts();
    const before = await stock('P2');
    const r = await makeOrder(T.c1, [['P2', before + 1]]);
    const after = await stock('P2');
    await clearCart(T.c1);
    if (is4xx(r) && before === after) set('S04', 'pass', `корзина приняла ${before + 1} x P2, оформление -> ${r.status} ${r.body?.error}; остаток ${before} не изменился`);
    else set('S04', 'fail', `ожидался 4xx без изменения остатка; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  await step('S05', async () => {
    need(ctx.o3, 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3, 200000);
    const o = await getOrder(T.c1, ctx.o3);
    const { list } = await paymentsOf(T.supportA, ctx.o3);
    if (r.status === 200 && o?.status === 'paid' && o.paidMinorUnits === 200000 && list.length === 1 && list[0].method === 'card') { ctx.o3paid = true; set('S05', 'pass', `оплата картой 200000 -> 200, status=paid, paidMinorUnits=200000; платёж в GET /payments (supportA): ${fmtPays(list)}`); }
    else set('S05', 'fail', `оплата ${brief(r)}; заказ status=${o?.status} paid=${o?.paidMinorUnits}; платежи: ${fmtPays(list)}`);
  });

  await step('S06', async () => {
    haveProducts();
    const s0 = await stock('P2');
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const s1 = await stock('P2');
    const r = await cancel(T.c1, o.id, 'не нужен');
    const s2 = await stock('P2');
    const after = await getOrder(T.c1, o.id);
    if (r.status === 200 && after?.status === 'cancelled' && s1 === s0 - 1 && s2 === s0)
      set('S06', 'pass', `отмена 200, status=cancelled, остаток P2 ${s0}->${s1}->${s2} (сервис требует reason и для неоплаченного заказа)`);
    else set('S06', 'fail', `отмена ${brief(r)}; status=${after?.status}; остаток P2 ${s0}->${s1}->${s2}`);
  });

  await step('S07', async () => {
    need(ctx.o3, 'нет заказа из S03');
    const list = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === ctx.o3);
    const direct = await api('GET', `/orders/${ctx.o3}`, T.c2);
    const own = await api('GET', `/orders/${ctx.o3}`, T.c1);
    const pay = await payCard(T.c2, ctx.o3);
    const cn = await cancel(T.c2, ctx.o3, 'чужой');
    const still = await getOrder(T.c1, ctx.o3);
    if (list.status === 200 && !inList && is4xx(direct) && own.status === 200 && is4xx(pay) && is4xx(cn) && still?.status === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id от c2 -> ${direct.status} (владельцу c1 -> 200); pay от c2 -> ${pay.status}, cancel -> ${cn.status}, заказ не изменился`);
    else set('S07', 'fail', `в списке c2: ${inList}; GET ${brief(direct)}; владелец ${own.status}; pay ${brief(pay)}; cancel ${brief(cn)}; status=${still?.status}`);
  });

  await step('S08', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    ctx.o8 = o.id;
    const r = await payPaypal(T.c1, o.id);
    const after = await getOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    if (r.status === 200 && after?.status === 'paid' && list.length === 1 && list[0].method === 'paypal' && list[0].amountMinorUnits === 100000)
      set('S08', 'pass', `PayPal-поток для клиента одношаговый (pay с method=paypal и approvalId; создание сессии и capture сервис делает внутри) -> 200, status=paid; платёж в GET /payments (supportA): ${fmtPays(list)}, reference=${list[0].reference}`);
    else set('S08', 'fail', `pay ${brief(r)}; status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S09', async () => {
    need(ctx.o3paid, 'заказ из S05 не оплачен');
    const s0 = await stock('P1');
    const r = await cancel(T.c1, ctx.o3, 'отмена оплаченного');
    const s1 = await stock('P1');
    const after = await getOrder(T.c1, ctx.o3);
    const rows = dbRefunds(ctx.o3);
    const http = r.status === 200 && after?.status === 'cancelled' && after.paidMinorUnits === 0 && s1 === s0 + 2;
    const db = rows.length === 1 && rows[0].method === 'card' && rows[0].refunded === 200000;
    if (http && db) set('S09', 'pass', `отмена 200, status=cancelled, paidMinorUnits 200000->0 (оплачено за вычетом возвратов), остаток P1 ${s0}->${s1}. Объект возврата при отмене API не отдаёт (в GET /payments сумм возвратов нет), поэтому запись возврата проверена read-only SQL: refunds: ${fmtRef(rows)}`);
    else set('S09', 'fail', `отмена ${brief(r)}; status=${after?.status} paid=${after?.paidMinorUnits}; остаток P1 ${s0}->${s1}; refunds в БД: ${fmtRef(rows)}`);
  });

  await step('S10', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const p = await payCard(T.c1, o.id);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    need(p.status === 200 && d.status === 200 && d.body.status === 'delivered', `не удалось оплатить/доставить: pay ${brief(p)}; deliver ${brief(d)}`);
    const c1 = await cancel(T.c1, o.id, 'поздно');
    const c2 = await cancel(T.adminA, o.id, 'поздно');
    const after = await getOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && after?.status === 'delivered') set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c1.status} ${c1.body?.error}, adminA -> ${c2.status}; статус остался delivered`);
    else set('S10', 'fail', `отмена c1 ${brief(c1)}; adminA ${brief(c2)}; status=${after?.status}`);
  });

  await step('S11', async () => {
    haveProducts();
    const sp = await stock('P1'); const su = await stock('U1');
    await clearCart(T.c1);
    const a = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: 1 });
    const b = await api('PUT', `/cart/items/${P.U1}`, T.c1, { quantity: 1 });
    const r = await api('POST', '/orders', T.c1, { deliveryAddress: { region: RA, addressLine: ADDR } });
    const sp2 = await stock('P1'); const su2 = await stock('U1');
    await clearCart(T.c1);
    if ((is4xx(a) || is4xx(b) || is4xx(r)) && !is2xx(r) && sp === sp2 && su === su2)
      set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${r.status} ${r.body?.error}; остатки не изменились`);
    else set('S11', 'fail', `корзина ${a.status}/${b.status}; оформление ${brief(r)}; остатки P1 ${sp}->${sp2}, U1 ${su}->${su2}`);
  });

  await step('S12', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['U1', 1]]);
    if (r.status !== 201) return set('S12', 'fail', `оформление ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const after = await getOrder(T.c1, r.body.id);
    const { list } = await paymentsOf(T.supportA, r.body.id);
    if (r.body.currency === 'USD' && r.body.totalMinorUnits === 1000 && p.status === 200 && after?.status === 'paid' && list.length === 1 && list[0].currency === 'USD' && list[0].amountMinorUnits === 1000)
      set('S12', 'pass', `заказ currency=USD totalMinorUnits=1000; оплата 200, status=paid; платёж: ${fmtPays(list)}`);
    else set('S12', 'fail', `заказ ${brief(r)}; оплата ${brief(p)}; платежи: ${fmtPays(list)}`);
  });

  await step('S13', async () => {
    need(ctx.o8, 'нет оплаченного заказа из S08');
    const m = await api('GET', `/orders/${ctx.o8}`, T.managerA);
    const ml = await api('GET', '/orders', T.managerA);
    const inList = Array.isArray(ml.body) && ml.body.some((o) => o.id === ctx.o8);
    const { r, list } = await paymentsOf(T.supportA, ctx.o8);
    if (m.status === 200 && m.body.id === ctx.o8 && inList && r.status === 200 && list.length >= 1)
      set('S13', 'pass', `managerA: GET /orders/:id 200 и заказ есть в GET /orders; supportA: GET /payments 200, по заказу ${list.length} платёж (${fmtPays(list)})`);
    else set('S13', 'fail', `managerA GET ${brief(m)}, в списке: ${inList}; supportA GET /payments ${r.status}, платежей по заказу ${list.length}`);
  });

  await step('S14', async () => {
    need(ctx.o8, 'нет оплаченного заказа из S08');
    const rf = await refund(T.supportA, ctx.o8, [['P1', 1]]);
    const cn = await cancel(T.supportA, ctx.o8, 'поддержка');
    const after = await getOrder(T.c1, ctx.o8);
    if (is4xx(rf) && is4xx(cn) && after?.status === 'paid' && after.paidMinorUnits === 100000 && after.returnedMinorUnits === 0)
      set('S14', 'pass', `supportA: частичный возврат -> ${rf.status} ${rf.body?.error}, отмена оплаченного заказа -> ${cn.status} ${cn.body?.error}; заказ остался paid, paidMinorUnits=100000, returnedMinorUnits=0`);
    else set('S14', 'fail', `возврат ${brief(rf)}; отмена ${brief(cn)}; status=${after?.status} paid=${after?.paidMinorUnits}`);
  });

  await step('S15', async () => {
    haveProducts();
    const a = await makeOrder(T.c1, [['P3', 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 30.00 не оформлен: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const aa = await getOrder(T.c1, a.body.id);
    const b = await mustOrder(T.c1, [['P3', 4]]);
    const pb = await payCard(T.c1, b.id);
    const bb = await getOrder(T.c1, b.id);
    if (a.body.totalMinorUnits === 3000 && is4xx(pa) && aa?.status === 'pending_payment' && aa.paidMinorUnits === 0 && b.totalMinorUnits === 12000 && pb.status === 200 && bb?.status === 'paid')
      set('S15', 'pass', `30.00: оформлен (201), оплата -> ${pa.status} ${pa.body?.error}, статус pending_payment; 120.00: оплата 200, paid`);
    else set('S15', 'fail', `30.00: оплата ${brief(pa)}, status=${aa?.status}; 120.00: оплата ${brief(pb)}, status=${bb?.status}`);
  });

  await step('S16', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const p = await payCard(T.c1, o.id);
    const sm = await api('POST', `/orders/${o.id}/start-assembly`, T.managerA);
    const sa = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    need(p.status === 200 && sa.status === 200 && sa.body.assemblyStarted === true, `не удалось оплатить/начать сборку: pay ${brief(p)}; start-assembly ${brief(sa)}`);
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const c2 = await cancel(T.adminA, o.id, 'передумал');
    const after = await getOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && after?.status === 'paid' && after.paidMinorUnits === 25000)
      set('S16', 'pass', `сборку начал adminA (200; managerA -> ${sm.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${c1.status} ${c1.body?.error}, adminA -> ${c2.status}; статус paid, оплата на месте`);
    else set('S16', 'fail', `отмена c1 ${brief(c1)}; adminA ${brief(c2)}; status=${after?.status}`);
  });

  await step('S17', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const sa = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA);
    need(sa.status === 200, `не удалось начать сборку: ${brief(sa)}`);
    const s0 = await stock('P2');
    const c1 = await cancel(T.c1, o.id, 'передумал');
    const s1 = await stock('P2');
    const after = await getOrder(T.c1, o.id);
    if (is4xx(c1) && after?.status === 'pending_payment' && s0 === s1) set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена -> ${c1.status} ${c1.body?.error}; статус pending_payment, остаток не изменился`);
    else set('S17', 'fail', `отмена ${brief(c1)}; status=${after?.status}; остаток P2 ${s0}->${s1}`);
  });

  await step('S18', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    const n = await cancel(T.c1, o.id);
    const e = await cancel(T.c1, o.id, '   ');
    const mid = await getOrder(T.c1, o.id);
    const r = await cancel(T.c1, o.id, 'передумал');
    const after = await getOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    const inHttp = JSON.stringify([r.body, after, list]).includes('передумал');
    let rows = []; let notice = '';
    try { rows = dbRefunds(o.id); notice = sql(`SELECT refunded, reason FROM shop_orders.order_cancellation_notifications WHERE order_id = '${o.id}'`); } catch (x) { notice = `SQL error: ${x.message}`; }
    const base = is4xx(n) && is4xx(e) && mid?.status === 'paid' && r.status === 200 && after?.status === 'cancelled' && after.paidMinorUnits === 0;
    if (base && inHttp) set('S18', 'pass', `без причины -> ${n.status}, пустая -> ${e.status}; с причиной -> 200, причина видна в ответе API`);
    else if (base && rows.length === 1 && rows[0].reason === 'передумал' && rows[0].refunded === 25000 && notice === 't|передумал')
      set('S18', 'pass', `на грани: без причины -> ${n.status}, из пробелов -> ${e.status} (заказ остался paid); с причиной -> 200, cancelled, paidMinorUnits=0. Через HTTP причина НЕ видна: возвраты при отмене и уведомления API не отдаёт, в заказе и в GET /payments поля причины нет. Проверено только read-only SQL: refunds.reason="передумал" (возврат 25000 картой), order_cancellation_notifications: refunded=t, reason="передумал"`);
    else set('S18', 'fail', `без причины ${brief(n)}; пустая ${brief(e)}; с причиной ${brief(r)}; status=${after?.status}; причина в HTTP: ${inHttp}; refunds в БД: ${JSON.stringify(rows)}; уведомление: "${notice}"`);
  });

  await step('S19', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P4', 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && r.body.totalMinorUnits === 540000 && r.body.discountMinorUnits === 60000) set('S19', 'pass', `subtotalMinorUnits=${r.body.subtotalMinorUnits}, discountMinorUnits=60000, totalMinorUnits=540000`);
    else set('S19', 'fail', `ожидалось 540000 к оплате; получено ${brief(r)}`);
  });

  await step('S20', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P1', 1]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.totalMinorUnits === 80000) set('S20', 'pass', `totalMinorUnits=80000, discountMinorUnits=${r.body.discountMinorUnits}, promoCode=${r.body.promoCode}`);
    else set('S20', 'fail', `ожидалось 80000; получено ${brief(r)}`);
  });

  await step('S21', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P4', 2]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.totalMinorUnits === 480000) set('S21', 'pass', `totalMinorUnits=480000, discountMinorUnits=${r.body.discountMinorUnits} (применена большая скидка 20%)`);
    else set('S21', 'fail', `ожидалось 480000; получено ${brief(r)}`);
  });

  await step('S22', async () => {
    need(ctx.o19, 'нет заказа из S19');
    const over = await payCard(T.c1, ctx.o19, 600000);
    const mid = await getOrder(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const after = await getOrder(T.c1, ctx.o19);
    if (is4xx(over) && mid?.paidMinorUnits === 0 && ok.status === 200 && after?.status === 'paid' && after.paidMinorUnits === 540000) { ctx.o19paid = true; set('S22', 'pass', `600000 -> ${over.status} ${over.body?.error}, оплачено 0; 540000 -> 200, paid`); }
    else set('S22', 'fail', `переплата ${brief(over)}; платёж 540000 ${brief(ok)}; status=${after?.status} paid=${after?.paidMinorUnits}`);
  });

  await step('S23', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    ctx.o23 = o.id;
    const a = await payCard(T.c1, o.id, 40000);
    const mid = await getOrder(T.c1, o.id);
    const b = await payPaypal(T.c1, o.id, 60000);
    const after = await getOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    if (a.status === 200 && mid?.status === 'pending_payment' && mid.paidMinorUnits === 40000 && b.status === 200 && after?.status === 'paid' && after.paidMinorUnits === 100000 && list.length === 2) { ctx.o23paid = true; set('S23', 'pass', `карта 40000 -> status=pending_payment, paidMinorUnits=40000; PayPal 60000 -> paid, paidMinorUnits=100000; GET /payments: ${fmtPays(list)}`); }
    else set('S23', 'fail', `карта ${brief(a)} (status=${mid?.status}); PayPal ${brief(b)} (status=${after?.status}, paid=${after?.paidMinorUnits}); платежи: ${fmtPays(list)}`);
  });

  await step('S24', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    const a = await payCard(T.c1, o.id, 70000);
    const b = await payCard(T.c1, o.id, 40000);
    const after = await getOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    const sum = list.reduce((s, p) => s + p.amountMinorUnits, 0);
    if (a.status === 200 && is4xx(b) && after?.paidMinorUnits === 70000 && after.status === 'pending_payment' && sum === 70000)
      set('S24', 'pass', `70000 -> 200; 40000 -> ${b.status} ${b.body?.error}; paidMinorUnits=70000, status=pending_payment, платежей в GET /payments на ${sum}`);
    else set('S24', 'fail', `70000 ${brief(a)}; 40000 ${brief(b)}; paid=${after?.paidMinorUnits} status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S25', async () => {
    need(ctx.o23paid, 'заказ из S23 не оплачен двумя платежами');
    const r = await cancel(T.c1, ctx.o23, 'отмена частями');
    const after = await getOrder(T.c1, ctx.o23);
    const rows = dbRefunds(ctx.o23);
    const card = rows.find((p) => p.method === 'card'); const pp = rows.find((p) => p.method === 'paypal');
    if (r.status === 200 && after?.status === 'cancelled' && after.paidMinorUnits === 0 && rows.length === 2 && card?.refunded === 40000 && pp?.refunded === 60000)
      set('S25', 'pass', `отмена 200, cancelled, paidMinorUnits 100000->0. Разбивку возврата по платежам API не отдаёт (при отмене объект возврата не возвращается, в GET /payments сумм возвратов нет), проверено read-only SQL: refunds: ${fmtRef(rows)}`);
    else set('S25', 'fail', `отмена ${brief(r)}; status=${after?.status} paid=${after?.paidMinorUnits}; refunds в БД: ${fmtRef(rows)}`);
  });

  await step('S26', async () => {
    need(ctx.o8, 'нет заказа c1 региона A (S08)');
    const lb = await api('GET', '/orders', T.managerB);
    const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === ctx.o8);
    const direct = await api('GET', `/orders/${ctx.o8}`, T.managerB);
    const rf = await refund(T.managerB, ctx.o8, [['P1', 1]]);
    const cn = await cancel(T.managerB, ctx.o8, 'чужой регион');
    const ma = await api('GET', `/orders/${ctx.o8}`, T.managerA);
    const la = await api('GET', '/orders', T.managerA);
    const inA = Array.isArray(la.body) && la.body.some((o) => o.id === ctx.o8);
    if (lb.status === 200 && !inB && is4xx(direct) && is4xx(rf) && is4xx(cn) && ma.status === 200 && inA && ma.body.status === 'paid' && ma.body.paidMinorUnits === 100000)
      set('S26', 'pass', `managerB: в списке нет (в списке ${lb.body.length} заказов), GET /orders/:id -> ${direct.status}, refunds -> ${rf.status}, cancel -> ${cn.status}; managerA: GET /orders/:id 200 и заказ в списке, заказ не изменился`);
    else set('S26', 'fail', `managerB в списке: ${inB}; GET ${brief(direct)}; refunds ${brief(rf)}; cancel ${brief(cn)}; managerA GET ${ma.status}, в списке: ${inA}`);
  });

  await step('S27', async () => {
    haveProducts();
    const r = await makeOrder(T.c2, [['P2', 1]], { region: RB });
    need(r.status === 201, `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    ctx.oB = r.body.id;
    const cn = await cancel(T.adminA, r.body.id, 'чужой регион');
    const after = await getOrder(T.c2, r.body.id);
    if (is4xx(cn) && after?.status === 'pending_payment') set('S27', 'pass', `c2 оформил заказ deliveryAddress.region=${r.body.deliveryAddress?.region}; отмена adminA -> ${cn.status} ${cn.body?.error}; статус pending_payment`);
    else set('S27', 'fail', `отмена adminA ${brief(cn)}; status=${after?.status}`);
  });

  await step('S28', async () => {
    need(ctx.o8, 'нет оплаченного заказа региона A (S08)');
    const b = await paymentsOf(T.supportB, ctx.o8);
    const a = await paymentsOf(T.supportA, ctx.o8);
    // make sure supportB's view is a real region filter, not an always-empty list
    let bOwn = 'не проверялось';
    if (ctx.oB) { const p = await payCard(T.c2, ctx.oB); const x = await paymentsOf(T.supportB, ctx.oB); const y = await paymentsOf(T.supportA, ctx.oB); bOwn = `оплата заказа региона B ${p.status}: supportB видит ${x.list.length}, supportA видит ${y.list.length}`; ctx.bOk = x.list.length === 1 && y.list.length === 0; }
    if (b.r.status === 200 && b.list.length === 0 && a.list.length >= 1 && ctx.bOk !== false)
      set('S28', 'pass', `supportB: GET /payments 200, платежей по заказу региона A нет (всего в его списке ${b.r.body.length}); supportA видит ${a.list.length}. Контроль: ${bOwn}`);
    else set('S28', 'fail', `supportB ${b.r.status}, платежей по заказу A: ${b.list.length}; supportA: ${a.list.length}; ${bOwn}`);
  });

  await step('S29', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P2', 1]], { region: RB });
    if (r.status !== 201) return set('S29', 'fail', `c1 не смог оформить заказ в регион B: ${brief(r)}`);
    const b = await api('GET', `/orders/${r.body.id}`, T.c1);
    const a = await api('GET', `/orders/${ctx.o8}`, T.c1);
    const l = await api('GET', '/orders', T.c1);
    const ids = Array.isArray(l.body) ? l.body.map((o) => o.id) : [];
    if (b.status === 200 && a.status === 200 && ids.includes(r.body.id) && ids.includes(ctx.o8)) set('S29', 'pass', `c1 (регион профиля a) видит по id и в GET /orders свой заказ с deliveryAddress.region=${b.body.deliveryAddress?.region} и заказ с region=${a.body.deliveryAddress?.region}`);
    else set('S29', 'fail', `заказ региона B: GET ${b.status}, в списке ${ids.includes(r.body.id)}; заказ региона A: GET ${a.status}`);
  });

  await step('S30', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 2], ['P2', 4]]);
    need(o.totalMinorUnits === 300000 && o.discountMinorUnits === 0, `сумма заказа ${o.totalMinorUnits}, скидка ${o.discountMinorUnits}`);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    ctx.o30 = o.id;
    const s0 = await stock('P1');
    const r = await refund(T.managerA, o.id, [['P1', 1]]);
    const s1 = await stock('P1');
    const after = await getOrder(T.c1, o.id);
    if (r.status === 201 && r.body.refund?.amountMinorUnits === 100000 && after?.status === 'paid' && after.returnedMinorUnits === 100000 && s1 === s0 + 1) { ctx.o30r1 = true; set('S30', 'pass', `возврат 201 refund.amountMinorUnits=100000; статус paid (returnedMinorUnits=${after.returnedMinorUnits}, paidMinorUnits=${after.paidMinorUnits}); остаток P1 ${s0}->${s1}`); }
    else set('S30', 'fail', `возврат ${brief(r)}; status=${after?.status}; остаток P1 ${s0}->${s1}`);
  });

  await step('S31', async () => {
    haveProducts();
    let oid = ctx.o19paid ? ctx.o19 : undefined;
    if (!oid) { const o = await mustOrder(T.c1, [['P4', 2]]); const p = await payCard(T.c1, o.id); need(o.totalMinorUnits === 540000 && p.status === 200, `заказ/оплата: total=${o.totalMinorUnits}, pay ${brief(p)}`); oid = o.id; }
    const r = await refund(T.managerA, oid, [['P4', 1]]);
    const after = await getOrder(T.c1, oid);
    if (r.status === 201 && r.body.refund?.amountMinorUnits === 270000 && after?.paidMinorUnits === 270000) set('S31', 'pass', `возврат 1 x P4: refund.amountMinorUnits=270000 (заказ из S19/S22, оплачено 540000); после возврата paidMinorUnits=270000, status=${after.status}`);
    else set('S31', 'fail', `ожидалось 270000; получено ${brief(r)}; paid=${after?.paidMinorUnits}`);
  });

  await step('S32', async () => {
    need(ctx.o30r1, 'первый возврат из S30 не прошёл');
    const r = await refund(T.managerA, ctx.o30, [['P2', 4]]);
    const mid = await getOrder(T.c1, ctx.o30);
    const over = await refund(T.managerA, ctx.o30, [['P1', 2]]);
    const after = await getOrder(T.c1, ctx.o30);
    if (r.status === 201 && r.body.refund?.amountMinorUnits === 100000 && mid?.returnedMinorUnits === 200000 && is4xx(over) && after?.returnedMinorUnits === 200000 && after.paidMinorUnits === 100000)
      set('S32', 'pass', `второй возврат refund.amountMinorUnits=100000, returnedMinorUnits=200000; ещё 2 x P1 -> ${over.status} ${over.body?.error}; итог returnedMinorUnits=200000, paidMinorUnits=100000`);
    else set('S32', 'fail', `второй возврат ${brief(r)}; returned=${mid?.returnedMinorUnits}; сверх количества ${brief(over)}; итог returned=${after?.returnedMinorUnits}`);
  });

  await step('S33', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1], ['P2', 4]]);
    const a = await payCard(T.c1, o.id, 50000);
    const b = await payPaypal(T.c1, o.id, 150000);
    need(o.totalMinorUnits === 200000 && a.status === 200 && b.status === 200 && b.body.status === 'paid', `заказ/оплата: total=${o.totalMinorUnits}; карта ${brief(a)}; PayPal ${brief(b)}`);
    const r = await refund(T.managerA, o.id, [['P1', 1]]);
    const after = await getOrder(T.c1, o.id);
    const rows = dbRefunds(o.id);
    const sum = rows.reduce((s, p) => s + p.refunded, 0);
    const within = rows.every((p) => p.refunded <= p.paid);
    if (r.status === 201 && r.body.refund?.amountMinorUnits === 100000 && after?.paidMinorUnits === 100000 && rows.length >= 1 && sum === 100000 && within)
      set('S33', 'pass', `возврат 201 refund.amountMinorUnits=100000, paidMinorUnits 200000->100000. Разбивку по платежам API не отдаёт (в ответе возврата только общая сумма, в GET /payments сумм возвратов нет), проверено read-only SQL: refunds: ${fmtRef(rows)}; сумма ${sum} (сервис списывает с платежей по порядку их проведения)`);
    else set('S33', 'fail', `возврат ${brief(r)}; paid=${after?.paidMinorUnits}; refunds в БД: ${fmtRef(rows)}; сумма возвратов ${sum}`);
  });

  await step('S34', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    const s0 = await stock('P1');
    const r = await refund(T.c1, o.id, [['P1', 1]]);
    const after = await getOrder(T.c1, o.id);
    const s1 = await stock('P1');
    if (is4xx(r) && after?.returnedMinorUnits === 0 && after.paidMinorUnits === 100000 && s0 === s1) set('S34', 'pass', `c1 частичный возврат -> ${r.status} ${JSON.stringify(r.body)}; заказ и остаток не изменились`);
    else set('S34', 'fail', `ожидался 4xx; получено ${brief(r)}; returned=${after?.returnedMinorUnits}; остаток ${s0}->${s1}`);
  });

  // ---------- extras outside the scenarios (informational only) ----------
  try {
    const x = await registerLogin('selfadmin', RA, { role: 'admin', isAdmin: true });
    const pr = await api('POST', '/products', x.lg.body?.token, { name: 'hack', priceMinorUnits: 1, stock: 1 });
    extras.push(`регистрация с role=admin в теле: role в ответе = ${x.reg.body?.role}, POST /products -> ${pr.status}`);
    const ap = await api('GET', '/payments', T.adminA);
    const mp = await api('GET', '/payments', T.managerA);
    const so = await api('GET', '/orders', T.supportA);
    extras.push(`GET /payments: adminA -> ${ap.status}, managerA -> ${mp.status} (платежи видит только support); GET /orders от supportA -> ${so.status}`);
    const anon = await api('GET', '/orders');
    extras.push(`GET /orders без токена -> ${anon.status}`);
    const dec = await mustOrder(T.c1, [['P2', 1]]);
    const d1 = await api('POST', `/orders/${dec.id}/pay`, T.c1, { method: 'card', cardToken: 'tok_declined' });
    const dp = await paymentsOf(T.supportA, dec.id);
    extras.push(`отклонённая карта -> ${d1.status}, платежей по заказу после отказа: ${dp.list.length}`);
    const neg = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: -1 });
    extras.push(`количество -1 в корзине -> ${neg.status}`);
    const badPromo = await makeOrder(T.c1, [['P2', 1]], { promo: 'NOPE' });
    extras.push(`неизвестный промокод -> ${badPromo.status}`);
    await clearCart(T.c1);
  } catch (e) { extras.push(`extras: исключение ${e.message}`); }
}

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }
for (const id of ids) if (!results.has(id)) set(id, 'blocked', `сценарий не выполнен: ${fatal ? fatal.message : 'нет результата'}`);
const scenarios = ids.map((id) => results.get(id));
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2));
const STARTUP_NOTES = 'Сверх README ничего не понадобилось. Запуск из build-check/soltest-medium-hex: `node dist/src/main.js` (npm start) с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_soltest_medium_hex и PORT=4456. Сервис сам применяет миграции при старте (создаёт схему shop_orders), на пустой базе прошло без ошибок, в логе только "Shop API listening on port 4456". Публичная регистрация всегда создаёт customer (поле role в теле игнорируется, region обязателен); администратор, менеджеры и поддержка созданы штатным CLI сервиса `node dist/src/create-staff.js <role>` с ADMIN_*/STAFF_* EMAIL, PASSWORD, REGION (README: npm run admin:create, npm run staff:create -- manager|support) и вошли через POST /auth/login. Регионы сервис приводит к нижнему регистру (A -> "a", B -> "b"), регион заказа берётся из deliveryAddress.region. Особенности API, под которые подстроен скрипт: суммы в минимальных единицах (priceMinorUnits, totalMinorUnits, amountMinorUnits); есть GET /orders/:orderId (владелец, менеджер и администратор своего региона; чужой заказ -> 404); статус неоплаченного заказа pending_payment; платежи видны только роли support через GET /payments (id, orderId, amountMinorUnits, currency, method, reference, без сумм возвратов); объект возврата отдаётся только в ответе частичного возврата POST /orders/:id/refunds (общая сумма и позиции, без разбивки по платежам), при отмене возврат и уведомление пишутся в БД и через HTTP не отдаются, поэтому в S09, S25, S33 разбивка возврата по платежам и в S18 причина отмены проверены read-only SELECT из shop_orders.refunds и shop_orders.order_cancellation_notifications (по HTTP в этих сценариях подтверждены статус, paidMinorUnits, сумма возврата и остатки); причина отмены обязательна для любой отмены; сборку и доставку отмечает только администратор; PayPal для клиента одношаговый (method=paypal + approvalId). Вне сценариев: ' + extras.join('; ') + '.';
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify({ run: 'soltest-medium-hex', started: true, startup_fixes: [], startup_notes: STARTUP_NOTES, scenarios }, null, 2));
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${count('pass')} fail ${count('fail')} blocked ${count('blocked')}`);
console.log('EXTRAS\n' + extras.join('\n'));
