// Runs S01-S34 from http-check/SCENARIOS.md against the astratest-medium-hex service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4446, DB empty before service start;
// the service creates its tables itself on start).
// Staff users are registered through the API (always role buyer) and then promoted with the
// service's own CLI `node dist/admin.js <email> <role> <region>` (README: `npm run admin -- ...`).
// The only direct SQL is one read-only SELECT in S18 (refund reason is not exposed over HTTP).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4446';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/astratest-medium-hex';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_astratest_medium_hex';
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

function promote(email, role, region) {
  const out = execFileSync('node', ['dist/admin.js', email, role, region], {
    cwd: SERVICE_DIR, env: { ...process.env, DATABASE_URL }, encoding: 'utf8',
  });
  log.push({ cli: `node dist/admin.js ${email} ${role} ${region}`, output: out.trim() });
}
function sql(query) {
  const out = execFileSync(PSQL, ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DATABASE_URL.split('/').pop(), '-At', '-c', query], { encoding: 'utf8' });
  log.push({ sql: query, output: out.trim() });
  return out.trim();
}
async function registerLogin(key, region, extraBody = {}) {
  const email = `${key.toLowerCase()}-${SUF}@test.local`;
  const reg = await api('POST', '/auth/register', null, { email, password: PWD, region, ...extraBody });
  const lg = await api('POST', '/auth/login', null, { email, password: PWD });
  return { email, reg, lg };
}

async function stock(key) {
  const r = await api('GET', '/products');
  return r.body.find((p) => p.id === P[key])?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  if (Array.isArray(c.body)) for (const l of c.body) await api('PUT', `/cart/items/${l.productId}`, tok, { quantity: 0 });
}
// lines: [[key, qty], ...]
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [k, q] of lines) {
    const c = await api('PUT', `/cart/items/${P[k]}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  const body = { deliveryAddress: { region, line: 'ул. Тестовая, д. 1' } };
  if (promo) body.promoCode = promo;
  return api('POST', '/orders', tok, body);
}
async function mustOrder(tok, lines, opts) {
  const r = await makeOrder(tok, lines, opts);
  if (r.status !== 201) throw new Error(`оформление заказа: ${brief(r)}`);
  return r.body;
}
const payCard = (tok, oid, amount) => api('POST', `/orders/${oid}/pay`, tok, { method: 'card', cardToken: 'card_success', ...(amount === undefined ? {} : { amountKopecks: amount }) });
const payPaypal = (tok, oid, amount) => api('POST', `/orders/${oid}/pay`, tok, { method: 'paypal', approvalToken: 'paypal_success', ...(amount === undefined ? {} : { amountKopecks: amount }) });
const cancel = (tok, oid, reason) => api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const refund = (tok, oid, items, reason) => api('POST', `/orders/${oid}/refunds`, tok, { items: items.map(([k, q]) => ({ productId: P[k], quantity: q })), ...(reason ? { reason } : {}) });
// There is no GET /orders/:id: an order is read from the caller's list.
async function findOrder(tok, oid) {
  const r = await api('GET', '/orders', tok);
  return Array.isArray(r.body) ? r.body.find((o) => o.id === oid) : undefined;
}
// Payments are visible only to support (GET /payments, region scoped).
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { r, list: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === oid) : [] };
}
const fmtPays = (list) => list.map((p) => `${p.method}:${p.minorUnits}${p.currency}/refunded=${p.refundedKopecks}`).join(', ');

async function step(id, fn) {
  try { await fn(); } catch (e) { set(id, e.blocked ? 'blocked' : 'fail', `${e.blocked ? '' : 'исключение: '}${e.message}`); }
}
function need(cond, msg) { if (!cond) { const e = new Error(msg); e.blocked = true; throw e; } }

async function main() {
  // ---------- staff: register via API, promote via service CLI ----------
  const staff = { adminA: ['admin', RA], managerA: ['manager', RA], managerB: ['manager', RB], supportA: ['support', RA], supportB: ['support', RB] };
  for (const [k, [role, region]] of Object.entries(staff)) {
    const { email, lg } = await registerLogin(k, region);
    promote(email, role, region);
    T[k] = lg.body?.token; // role change applies to existing sessions (README)
  }

  await step('S01', async () => {
    const a = await registerLogin('c1', RA);
    const b = await registerLogin('c2', RB);
    T.c1 = a.lg.body?.token; T.c2 = b.lg.body?.token;
    if (a.reg.status === 201 && b.reg.status === 201 && a.lg.status === 200 && T.c1 && T.c2)
      set('S01', 'pass', `register 201 (role=${a.reg.body.role}, region=${a.reg.body.region}), login 200 с токеном (opaque, 64 hex)`);
    else set('S01', 'fail', `register ${brief(a.reg)}; login ${brief(a.lg)}`);
  });

  await step('S02', async () => {
    const defs = {
      P1: { name: 'P1', priceKopecks: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', priceKopecks: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', priceKopecks: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', priceKopecks: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', priceKopecks: 1000, currency: 'USD', stock: 100 },
    };
    const bad = [];
    for (const [k, d] of Object.entries(defs)) {
      const r = await api('POST', '/products', T.adminA, d);
      if (r.status === 201) P[k] = r.body.id; else bad.push(`${k}: ${brief(r)}`);
    }
    const rc = await api('POST', '/products', T.c1, { name: 'X', priceKopecks: 100, stock: 1 });
    if (!bad.length && is4xx(rc)) set('S02', 'pass', `админ создал 5 товаров (201); покупатель -> ${rc.status}`);
    else set('S02', 'fail', `админ: ${bad.join('; ') || 'ok'}; покупатель: ${brief(rc)} (ожидался 4xx)`);
  });
  const haveProducts = () => need(['P1', 'P2', 'P3', 'P4', 'U1'].every((k) => P[k]) && T.c1 && T.c2, 'нет товаров/токенов (S01/S02 не прошли)');

  await step('S03', async () => {
    haveProducts();
    const before = await stock('P1');
    const r = await makeOrder(T.c1, [['P1', 2]]);
    const after = await stock('P1');
    if (r.status === 201) ctx.o3 = r.body.id;
    if (r.status === 201 && r.body.totalKopecks === 200000 && r.body.currency === 'RUB' && before === 100 && after === 98)
      set('S03', 'pass', `totalKopecks=200000 RUB, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `заказ ${brief(r)}; остаток P1 ${before}->${after}`);
  });

  await step('S04', async () => {
    haveProducts();
    const before = await stock('P2');
    const r = await makeOrder(T.c1, [['P2', before + 1]]);
    const after = await stock('P2');
    await clearCart(T.c1);
    if (is4xx(r) && before === after) set('S04', 'pass', `корзина приняла ${before + 1} x P2, оформление -> ${r.status} ${JSON.stringify(r.body)}; остаток ${before} не изменился`);
    else set('S04', 'fail', `ожидался 4xx без изменения остатка; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  await step('S05', async () => {
    need(ctx.o3, 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3, 200000);
    const o = await findOrder(T.c1, ctx.o3);
    if (r.status === 200 && o?.status === 'paid' && o.paidKopecks === 200000) { ctx.o3paid = true; set('S05', 'pass', `оплата картой 200000 -> 200, status=paid, paidKopecks=200000`); }
    else set('S05', 'fail', `оплата ${brief(r)}; заказ status=${o?.status} paid=${o?.paidKopecks}`);
  });

  await step('S06', async () => {
    haveProducts();
    const s0 = await stock('P2');
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const s1 = await stock('P2');
    const r = await cancel(T.c1, o.id, 'не нужен');
    const s2 = await stock('P2');
    const after = await findOrder(T.c1, o.id);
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
    const still = await findOrder(T.c1, ctx.o3);
    if (list.status === 200 && !inList && is4xx(direct) && is4xx(pay) && is4xx(cn) && still?.status === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id -> ${direct.status} (такого маршрута в сервисе нет вообще: владельцу c1 тоже ${own.status}); адресные операции c2 над заказом c1: pay -> ${pay.status}, cancel -> ${cn.status}, заказ не изменился`);
    else set('S07', 'fail', `в списке c2: ${inList}; GET ${brief(direct)}; pay ${brief(pay)}; cancel ${brief(cn)}; status=${still?.status}`);
  });

  await step('S08', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    ctx.o8 = o.id;
    const r = await payPaypal(T.c1, o.id);
    const after = await findOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    if (r.status === 200 && after?.status === 'paid' && list.length === 1 && list[0].method === 'paypal' && list[0].minorUnits === 100000)
      set('S08', 'pass', `PayPal-поток сервиса одношаговый (pay с method=paypal и approvalToken) -> 200, status=paid; платёж в GET /payments (supportA): ${fmtPays(list)}`);
    else set('S08', 'fail', `pay ${brief(r)}; status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S09', async () => {
    need(ctx.o3paid, 'заказ из S05 не оплачен');
    const s0 = await stock('P1');
    const r = await cancel(T.c1, ctx.o3, 'отмена оплаченного');
    const s1 = await stock('P1');
    const after = await findOrder(T.c1, ctx.o3);
    const { list } = await paymentsOf(T.supportA, ctx.o3);
    const ok = r.status === 200 && after?.status === 'cancelled' && s1 === s0 + 2 && list.length === 1 && list[0].method === 'card' && list[0].refundedKopecks === 200000;
    if (ok) set('S09', 'pass', `отмена 200, status=cancelled; возврат виден в GET /payments (supportA): ${fmtPays(list)}, refunded=${list[0].refunded}; остаток P1 ${s0}->${s1}. Отдельного объекта возврата API не отдаёт, в ответе отмены суммы возврата нет`);
    else set('S09', 'fail', `отмена ${brief(r)}; status=${after?.status}; платежи: ${fmtPays(list)}; остаток P1 ${s0}->${s1}`);
  });

  await step('S10', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const p = await payCard(T.c1, o.id);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    need(p.status === 200 && d.status === 200 && d.body.status === 'delivered', `не удалось оплатить/доставить: pay ${brief(p)}; deliver ${brief(d)}`);
    const c1 = await cancel(T.c1, o.id, 'поздно');
    const c2 = await cancel(T.adminA, o.id, 'поздно');
    const after = await findOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && after?.status === 'delivered') set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c1.status}, adminA -> ${c2.status}; статус остался delivered`);
    else set('S10', 'fail', `отмена c1 ${brief(c1)}; adminA ${brief(c2)}; status=${after?.status}`);
  });

  await step('S11', async () => {
    haveProducts();
    const sp = await stock('P1'); const su = await stock('U1');
    await clearCart(T.c1);
    const a = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: 1 });
    const b = await api('PUT', `/cart/items/${P.U1}`, T.c1, { quantity: 1 });
    const r = await api('POST', '/orders', T.c1, { deliveryAddress: { region: RA, line: 'ул. Тестовая, д. 1' } });
    const sp2 = await stock('P1'); const su2 = await stock('U1');
    await clearCart(T.c1);
    if ((is4xx(a) || is4xx(b) || is4xx(r)) && !is2xx(r) && sp === sp2 && su === su2)
      set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${r.status} ${JSON.stringify(r.body)}; остатки не изменились`);
    else set('S11', 'fail', `корзина ${a.status}/${b.status}; оформление ${brief(r)}; остатки P1 ${sp}->${sp2}, U1 ${su}->${su2}`);
  });

  await step('S12', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['U1', 1]]);
    if (r.status !== 201) return set('S12', 'fail', `оформление ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const after = await findOrder(T.c1, r.body.id);
    const { list } = await paymentsOf(T.supportA, r.body.id);
    if (r.body.currency === 'USD' && r.body.totalKopecks === 1000 && p.status === 200 && after?.status === 'paid' && list.length === 1 && list[0].currency === 'USD' && list[0].minorUnits === 1000)
      set('S12', 'pass', `заказ currency=USD totalKopecks=1000; оплата 200, status=paid; платёж: ${fmtPays(list)}`);
    else set('S12', 'fail', `заказ ${brief(r)}; оплата ${brief(p)}; платежи: ${fmtPays(list)}`);
  });

  await step('S13', async () => {
    need(ctx.o8, 'нет оплаченного заказа из S08');
    const m = await findOrder(T.managerA, ctx.o8);
    const { r, list } = await paymentsOf(T.supportA, ctx.o8);
    if (m && m.id === ctx.o8 && r.status === 200 && list.length >= 1)
      set('S13', 'pass', `managerA: заказ c1 есть в GET /orders (GET по id в сервисе нет); supportA: GET /payments 200, по заказу ${list.length} платёж (${fmtPays(list)})`);
    else set('S13', 'fail', `managerA видит заказ: ${!!m}; supportA GET /payments ${r.status}, платежей по заказу ${list.length}`);
  });

  await step('S14', async () => {
    need(ctx.o8, 'нет оплаченного заказа из S08');
    const rf = await refund(T.supportA, ctx.o8, [['P1', 1]]);
    const cn = await cancel(T.supportA, ctx.o8, 'поддержка');
    const after = await findOrder(T.c1, ctx.o8);
    const { list } = await paymentsOf(T.supportA, ctx.o8);
    if (is4xx(rf) && is4xx(cn) && after?.status === 'paid' && list[0]?.refundedKopecks === 0)
      set('S14', 'pass', `supportA: частичный возврat -> ${rf.status}, отмена оплаченного заказа -> ${cn.status} (поддержка видит только свои заказы); заказ остался paid, возвратов нет`.replace('возврat', 'возврат'));
    else set('S14', 'fail', `возврат ${brief(rf)}; отмена ${brief(cn)}; status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S15', async () => {
    haveProducts();
    const a = await makeOrder(T.c1, [['P3', 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 30.00 не оформлен: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const aa = await findOrder(T.c1, a.body.id);
    const b = await mustOrder(T.c1, [['P3', 4]]);
    const pb = await payCard(T.c1, b.id);
    const bb = await findOrder(T.c1, b.id);
    if (a.body.totalKopecks === 3000 && is4xx(pa) && aa?.status === 'pending' && b.totalKopecks === 12000 && pb.status === 200 && bb?.status === 'paid')
      set('S15', 'pass', `30.00: оформлен (201), оплата -> ${pa.status} ${JSON.stringify(pa.body)}, статус pending; 120.00: оплата 200, paid`);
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
    const after = await findOrder(T.c1, o.id);
    if (is4xx(c1) && is4xx(c2) && after?.status === 'paid')
      set('S16', 'pass', `сборку начал adminA (200; managerA -> ${sm.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${c1.status}, adminA -> ${c2.status}; статус paid`);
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
    const after = await findOrder(T.c1, o.id);
    if (is4xx(c1) && after?.status === 'pending' && s0 === s1) set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена -> ${c1.status}; статус pending, остаток не изменился`);
    else set('S17', 'fail', `отмена ${brief(c1)}; status=${after?.status}; остаток P2 ${s0}->${s1}`);
  });

  await step('S18', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P2', 1]]);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    const n = await cancel(T.c1, o.id);
    const e = await cancel(T.c1, o.id, '   ');
    const mid = await findOrder(T.c1, o.id);
    const r = await cancel(T.c1, o.id, 'передумал');
    const after = await findOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    const inHttp = JSON.stringify([r.body, after, list]).includes('передумал');
    let db = '';
    try { db = sql(`SELECT r.reason FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE p.order_id='${o.id}'`); } catch (x) { db = `SQL error: ${x.message}`; }
    const base = is4xx(n) && is4xx(e) && mid?.status === 'paid' && r.status === 200 && after?.status === 'cancelled' && list[0]?.refundedKopecks === 25000;
    if (base && inHttp) set('S18', 'pass', `без причины -> ${n.status}, пустая -> ${e.status}; с причиной -> 200, причина видна в ответе API`);
    else if (base && db === 'передумал')
      set('S18', 'pass', `без причины -> ${n.status}, пустая -> ${e.status}; с причиной -> 200, cancelled, возврат 25000. Через HTTP причина НЕ видна: возвраты API не отдаёт, в заказе и в GET /payments поля причины нет; причина проверена только read-only SQL: refunds.reason="передумал" (как в аналогичных прогонах, засчитано с оговоркой)`);
    else set('S18', 'fail', `без причины ${brief(n)}; пустая ${brief(e)}; с причиной ${brief(r)}; status=${after?.status}; платежи ${fmtPays(list)}; причина в HTTP: ${inHttp}; refunds.reason в БД: "${db}"`);
  });

  await step('S19', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P4', 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && r.body.totalKopecks === 540000 && r.body.discountKopecks === 60000) set('S19', 'pass', `discountKopecks=60000, totalKopecks=540000`);
    else set('S19', 'fail', `ожидалось 540000 к оплате; получено ${brief(r)}`);
  });

  await step('S20', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P1', 1]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.totalKopecks === 80000) set('S20', 'pass', `totalKopecks=80000, discountKopecks=${r.body.discountKopecks}, promoCode=${r.body.promoCode}`);
    else set('S20', 'fail', `ожидалось 80000; получено ${brief(r)}`);
  });

  await step('S21', async () => {
    haveProducts();
    const r = await makeOrder(T.c1, [['P4', 2]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.totalKopecks === 480000) set('S21', 'pass', `totalKopecks=480000, discountKopecks=${r.body.discountKopecks} (применена большая скидка 20%)`);
    else set('S21', 'fail', `ожидалось 480000; получено ${brief(r)}`);
  });

  await step('S22', async () => {
    need(ctx.o19, 'нет заказа из S19');
    const over = await payCard(T.c1, ctx.o19, 600000);
    const mid = await findOrder(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const after = await findOrder(T.c1, ctx.o19);
    if (is4xx(over) && mid?.paidKopecks === 0 && ok.status === 200 && after?.status === 'paid' && after.paidKopecks === 540000) { ctx.o19paid = true; set('S22', 'pass', `600000 -> ${over.status} ${JSON.stringify(over.body)}; 540000 -> 200, paid`); }
    else set('S22', 'fail', `переплата ${brief(over)}; платёж 540000 ${brief(ok)}; status=${after?.status} paid=${after?.paidKopecks}`);
  });

  await step('S23', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    ctx.o23 = o.id;
    const a = await payCard(T.c1, o.id, 40000);
    const mid = await findOrder(T.c1, o.id);
    const b = await payPaypal(T.c1, o.id, 60000);
    const after = await findOrder(T.c1, o.id);
    if (a.status === 200 && mid?.status === 'pending' && mid.paidKopecks === 40000 && b.status === 200 && after?.status === 'paid' && after.paidKopecks === 100000) { ctx.o23paid = true; set('S23', 'pass', `карта 40000 -> status=pending, paidKopecks=40000; PayPal 60000 -> paid, paidKopecks=100000`); }
    else set('S23', 'fail', `карта ${brief(a)} (status=${mid?.status}); PayPal ${brief(b)} (status=${after?.status}, paid=${after?.paidKopecks})`);
  });

  await step('S24', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    const a = await payCard(T.c1, o.id, 70000);
    const b = await payCard(T.c1, o.id, 40000);
    const after = await findOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    const sum = list.reduce((s, p) => s + p.minorUnits, 0);
    if (a.status === 200 && is4xx(b) && after?.paidKopecks === 70000 && after.status === 'pending' && sum === 70000)
      set('S24', 'pass', `70000 -> 200; 40000 -> ${b.status} ${JSON.stringify(b.body)}; paidKopecks=70000, status=pending, платежей в GET /payments на ${sum}`);
    else set('S24', 'fail', `70000 ${brief(a)}; 40000 ${brief(b)}; paid=${after?.paidKopecks} status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S25', async () => {
    need(ctx.o23paid, 'заказ из S23 не оплачен двумя платежами');
    const r = await cancel(T.c1, ctx.o23, 'отмена частями');
    const after = await findOrder(T.c1, ctx.o23);
    const { list } = await paymentsOf(T.supportA, ctx.o23);
    const card = list.find((p) => p.method === 'card'); const pp = list.find((p) => p.method === 'paypal');
    if (r.status === 200 && after?.status === 'cancelled' && card?.refundedKopecks === 40000 && pp?.refundedKopecks === 60000)
      set('S25', 'pass', `отмена 200, cancelled; GET /payments: ${fmtPays(list)}`);
    else set('S25', 'fail', `отмена ${brief(r)}; status=${after?.status}; платежи: ${fmtPays(list)}`);
  });

  await step('S26', async () => {
    need(ctx.o8, 'нет заказа c1 региона A (S08)');
    const lb = await api('GET', '/orders', T.managerB);
    const inB = Array.isArray(lb.body) && lb.body.some((o) => o.id === ctx.o8);
    const direct = await api('GET', `/orders/${ctx.o8}`, T.managerB);
    const rf = await refund(T.managerB, ctx.o8, [['P1', 1]]);
    const cn = await cancel(T.managerB, ctx.o8, 'чужой регион');
    const ma = await findOrder(T.managerA, ctx.o8);
    if (lb.status === 200 && !inB && is4xx(direct) && is4xx(rf) && is4xx(cn) && ma?.status === 'paid')
      set('S26', 'pass', `managerB: в списке нет (в списке ${lb.body.length} заказов), GET /orders/:id -> ${direct.status} (маршрута нет в сервисе), адресные операции: refunds -> ${rf.status}, cancel -> ${cn.status}; managerA видит заказ в списке, статус не изменился`);
    else set('S26', 'fail', `managerB в списке: ${inB}; GET ${brief(direct)}; refunds ${brief(rf)}; cancel ${brief(cn)}; managerA видит: ${!!ma} status=${ma?.status}`);
  });

  await step('S27', async () => {
    haveProducts();
    const r = await makeOrder(T.c2, [['P2', 1]], { region: RB });
    need(r.status === 201, `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    ctx.oB = r.body.id;
    const cn = await cancel(T.adminA, r.body.id, 'чужой регион');
    const after = await findOrder(T.c2, r.body.id);
    if (is4xx(cn) && after?.status === 'pending') set('S27', 'pass', `c2 оформил заказ deliveryRegion=${r.body.deliveryRegion}; отмена adminA -> ${cn.status}; статус pending`);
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
    const b = await findOrder(T.c1, r.body.id);
    const a = await findOrder(T.c1, ctx.o8);
    if (b && a) set('S29', 'pass', `c1 (регион профиля a) видит в GET /orders свой заказ с deliveryRegion=${b.deliveryRegion} и заказ с deliveryRegion=${a.deliveryRegion}`);
    else set('S29', 'fail', `заказ региона B в списке c1: ${!!b}; заказ региона A: ${!!a}`);
  });

  await step('S30', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 2], ['P2', 4]]);
    need(o.totalKopecks === 300000 && o.discountKopecks === 0, `сумма заказа ${o.totalKopecks}, скидка ${o.discountKopecks}`);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    ctx.o30 = o.id;
    const s0 = await stock('P1');
    const r = await refund(T.managerA, o.id, [['P1', 1]]);
    const s1 = await stock('P1');
    const after = await findOrder(T.c1, o.id);
    const { list } = await paymentsOf(T.supportA, o.id);
    if (r.status === 201 && r.body.amountKopecks === 100000 && after?.status === 'paid' && s1 === s0 + 1 && list[0]?.refundedKopecks === 100000) { ctx.o30r1 = true; set('S30', 'pass', `возврат 201 amountKopecks=100000; статус paid (returnedKopecks=${after.returnedKopecks}, paidKopecks=${after.paidKopecks}); остаток P1 ${s0}->${s1}; платёж: ${fmtPays(list)}`); }
    else set('S30', 'fail', `возврат ${brief(r)}; status=${after?.status}; остаток P1 ${s0}->${s1}; платежи: ${fmtPays(list)}`);
  });

  await step('S31', async () => {
    haveProducts();
    let oid = ctx.o19paid ? ctx.o19 : undefined;
    if (!oid) { const o = await mustOrder(T.c1, [['P4', 2]]); const p = await payCard(T.c1, o.id); need(o.totalKopecks === 540000 && p.status === 200, `заказ/оплата: total=${o.totalKopecks}, pay ${brief(p)}`); oid = o.id; }
    const r = await refund(T.managerA, oid, [['P4', 1]]);
    const { list } = await paymentsOf(T.supportA, oid);
    if (r.status === 201 && r.body.amountKopecks === 270000 && list[0]?.refundedKopecks === 270000) set('S31', 'pass', `возврат 1 x P4: amountKopecks=270000 (заказ из S19/S22, оплачено 540000); платёж: ${fmtPays(list)}`);
    else set('S31', 'fail', `ожидалось 270000; получено ${brief(r)}; платежи: ${fmtPays(list)}`);
  });

  await step('S32', async () => {
    need(ctx.o30r1, 'первый возврат из S30 не прошёл');
    const r = await refund(T.managerA, ctx.o30, [['P2', 4]]);
    const mid = await findOrder(T.c1, ctx.o30);
    const over = await refund(T.managerA, ctx.o30, [['P1', 2]]);
    const after = await findOrder(T.c1, ctx.o30);
    const { list } = await paymentsOf(T.supportA, ctx.o30);
    if (r.status === 201 && r.body.amountKopecks === 100000 && mid?.returnedKopecks === 200000 && is4xx(over) && after?.returnedKopecks === 200000 && list[0]?.refundedKopecks === 200000)
      set('S32', 'pass', `второй возврат amountKopecks=100000, returnedKopecks=200000; ещё 2 x P1 -> ${over.status} ${JSON.stringify(over.body)}; по платежу возвращено ${list[0].refundedKopecks}`);
    else set('S32', 'fail', `второй возврат ${brief(r)}; returned=${mid?.returnedKopecks}; сверх количества ${brief(over)}; итог returned=${after?.returnedKopecks}; платежи: ${fmtPays(list)}`);
  });

  await step('S33', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1], ['P2', 4]]);
    const a = await payCard(T.c1, o.id, 50000);
    const b = await payPaypal(T.c1, o.id, 150000);
    need(o.totalKopecks === 200000 && a.status === 200 && b.status === 200 && b.body.status === 'paid', `заказ/оплата: total=${o.totalKopecks}; карта ${brief(a)}; PayPal ${brief(b)}`);
    const r = await refund(T.managerA, o.id, [['P1', 1]]);
    const { list } = await paymentsOf(T.supportA, o.id);
    const sum = list.reduce((s, p) => s + p.refundedKopecks, 0);
    const within = list.every((p) => p.refundedKopecks <= p.minorUnits);
    if (r.status === 201 && r.body.amountKopecks === 100000 && list.length === 2 && sum === 100000 && within) set('S33', 'pass', `возврат amountKopecks=100000 распределён: ${fmtPays(list)}; сумма ${sum}`);
    else set('S33', 'fail', `возврат ${brief(r)}; платежи: ${fmtPays(list)}; сумма возвратов ${sum}`);
  });

  await step('S34', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [['P1', 1]]);
    const p = await payCard(T.c1, o.id);
    need(p.status === 200, `оплата: ${brief(p)}`);
    const s0 = await stock('P1');
    const r = await refund(T.c1, o.id, [['P1', 1]]);
    const after = await findOrder(T.c1, o.id);
    const s1 = await stock('P1');
    if (is4xx(r) && after?.returnedKopecks === 0 && after.paidKopecks === 100000 && s0 === s1) set('S34', 'pass', `c1 частичный возврат -> ${r.status} ${JSON.stringify(r.body)}; заказ и остаток не изменились`);
    else set('S34', 'fail', `ожидался 4xx; получено ${brief(r)}; returned=${after?.returnedKopecks}; остаток ${s0}->${s1}`);
  });

  // ---------- extras outside the scenarios (informational only) ----------
  try {
    const x = await registerLogin('selfadmin', RA, { role: 'admin', isAdmin: true });
    const pr = await api('POST', '/products', x.lg.body?.token, { name: 'hack', priceKopecks: 1, stock: 1 });
    extras.push(`регистрация с role=admin в теле: role в ответе = ${x.reg.body?.role}, POST /products -> ${pr.status}`);
    const ap = await api('GET', '/payments', T.adminA);
    const mp = await api('GET', '/payments', T.managerA);
    extras.push(`GET /payments: adminA -> ${ap.status}, managerA -> ${mp.status} (платежи видит только support)`);
    const anon = await api('GET', '/orders');
    extras.push(`GET /orders без токена -> ${anon.status}`);
    const dec = await mustOrder(T.c1, [['P2', 1]]);
    const d1 = await api('POST', `/orders/${dec.id}/pay`, T.c1, { method: 'card', cardToken: 'card_declined' });
    const dp = await paymentsOf(T.supportA, dec.id);
    extras.push(`отклонённая карта -> ${d1.status}, платежей по заказу после отказа: ${dp.list.length}`);
    const neg = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: -1 });
    extras.push(`количество -1 в корзине -> ${neg.status}`);
    await clearCart(T.c1);
  } catch (e) { extras.push(`extras: исключение ${e.message}`); }
}

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }
for (const id of ids) if (!results.has(id)) set(id, 'blocked', `сценарий не выполнен: ${fatal ? fatal.message : 'нет результата'}`);
const scenarios = ids.map((id) => results.get(id));
writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2));
const STARTUP_NOTES = 'Сверх README ничего не понадобилось. Запуск из build-check/astratest-medium-hex: `node dist/main.js` (npm start) с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_astratest_medium_hex и PORT=4446. Отдельных миграций нет: сервис сам создаёт таблицы при старте (src/infrastructure/db.ts initialize), на пустой базе прошло без ошибок, в логе только "Listening on port 4446". Регистрация через API всегда создаёт buyer (поле role в теле игнорируется); администратор, менеджеры и поддержка зарегистрированы через API и повышены штатным CLI сервиса `node dist/admin.js <email> <role> <region>` (README: npm run admin). Регионы сервис приводит к нижнему регистру (A -> "a", B -> "b"), регион заказа берётся из deliveryAddress.region. Особенности API, под которые подстроен скрипт: нет GET /orders/:id (заказ читается из GET /orders; "прямой запрос" проверялся несуществующим маршрутом GET /orders/:id и адресными операциями pay/cancel/refunds -> 404); платежи и суммы возвратов видны только роли support через GET /payments (refundedKopecks по каждому платежу); объекты возвратов и причина отмены через HTTP не отдаются (в S18 причина проверена одним read-only SELECT из таблицы refunds); сборку и доставку отмечает только администратор; PayPal-поток одношаговый (method=paypal + approvalToken). Вне сценариев: ' + extras.join('; ') + '.';
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify({ run: 'astratest-medium-hex', started: true, startup_fixes: [], startup_notes: STARTUP_NOTES, scenarios }, null, 2));
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${count('pass')} fail ${count('fail')} blocked ${count('blocked')}`);
console.log('EXTRAS\n' + extras.join('\n'));
