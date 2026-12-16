// HTTP-сценарии S01–S34 (experiment/http-check/SCENARIOS.md) с адаптером под API серии.
// node series-scenarios2.mjs <адаптер .mjs> <base url> <db name> <шаг NN> <файл результата>
// Логика сценариев та же, что в series-scenarios.mjs (серия simple); пути, тела запросов и разбор ответов даёт адаптер.
// В оценку коммита NN входят только сценарии базы и изменений 01..NN; остальные помечаются "not_in_scope".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const [ADAPTER, BASE, DB, STEP, OUT] = process.argv.slice(2);
const step = Number(STEP);
const PSQL = 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const sql = (q) => execFileSync(PSQL, ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-tAc', q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const log = [];
async function req(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  const t = await r.text();
  try { data = JSON.parse(t); } catch { data = t; }
  log.push({ method, path, body, status: r.status, data });
  return { status: r.status, data };
}
const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status >= 400 && r.status < 500;
const k = (rub) => Math.round(rub * 100);
const A = await import(pathToFileURL(ADAPTER).href);
const users = {};
const ctx = { req, sql, step, ok, users };

const REG = { A: A.regionName('A'), B: A.regionName('B') };
async function mkUser(name, role, region) {
  const email = `${name}@test.local`;
  await A.register(ctx, email, 'pass12345', REG[region]);
  if (role !== 'buyer') { try { sql(`UPDATE users SET role='${A.roleName(role)}' WHERE lower(email)=lower('${email}')`); } catch { /* роли ещё нет в схеме */ } }
  try { sql(`UPDATE users SET region='${REG[region]}' WHERE lower(email)=lower('${email}')`); } catch { /* колонки region ещё нет */ }
  users[name] = await A.login(ctx, email, 'pass12345');
}
const T = (n) => users[n]?.token;
const products = {};
async function stock(name) { return A.stock(ctx, products[name]); }
async function order(u, lines, { promo, region = 'A' } = {}) {
  await A.clearCart(ctx, T(u));
  for (const [p, q] of lines) {
    const c = await A.addToCart(ctx, T(u), products[p], q);
    if (!ok(c)) { await A.clearCart(ctx, T(u)); return { r: c, o: null }; }
  }
  const r = await A.checkout(ctx, T(u), { promo, region: REG[region] });
  if (!ok(r)) await A.clearCart(ctx, T(u));
  return { r, o: ok(r) ? A.orderOf(r) : null };
}
const pay = (u, o, amount, method = 'card') => A.pay(ctx, T(u), o.id, amount, method);
async function get(u, id) { const r = await A.getOrder(ctx, T(u), id); return { r, o: ok(r) ? A.orderOf(r) : null }; }
const status = async (u, id) => (await get(u, id)).o?.status;
const total = (o) => Number(o?.total_kopecks ?? NaN);
const cancel = (u, id, reason = 'передумал') => A.cancel(ctx, T(u), id, reason);
// видимость платежей для поддержки: адаптер может дать свой способ (например, список платежей), иначе — через заказ
async function supportSees(u, o) {
  if (A.supportPayments) return A.supportPayments(ctx, T(u), o.id);
  const s = await get(u, o.id);
  return { status: s.r.status, visible: A.paymentsVisible(s.o) };
}
const sumParts = (parts, m) => parts.filter((x) => !m || x.method === m).reduce((s, x) => s + x.amount, 0);

const res = {};
const set = (id, st, note = '') => { res[id] = { id, status: st, note }; };
async function S(id, fn) {
  try { await fn(); } catch (e) { set(id, 'fail', `exception: ${e.message}`); }
  if (!res[id]) set(id, 'fail', 'no verdict');
}
const SCOPE = { S01: 0, S02: 0, S03: 0, S04: 0, S05: 0, S06: 0, S07: 0, S08: 1, S09: 2, S10: 2, S11: 3, S12: 3, S13: 4, S14: 4, S15: 5,
  S16: 6, S17: 6, S18: 6, S19: 7, S20: 7, S21: 7, S22: 7, S23: 8, S24: 8, S25: 8, S26: 9, S27: 9, S28: 9, S29: 9,
  S30: 10, S31: 10, S32: 10, S33: 10, S34: 10 };

let s03, s05paid = false;
await S('S01', async () => {
  for (const [n, role, reg] of [['adminA', 'admin', 'A'], ['managerA', 'manager', 'A'], ['managerB', 'manager', 'B'], ['supportA', 'support', 'A'],
    ['supportB', 'support', 'B'], ['c1', 'buyer', 'A'], ['c2', 'buyer', 'A']]) await mkUser(n, role, reg);
  const bad = Object.entries(users).filter(([, u]) => !u?.token).map(([n]) => n);
  set('S01', bad.length ? 'fail' : 'pass', bad.length ? `no token for ${bad}` : '');
});
await S('S02', async () => {
  const c = await A.createProduct(ctx, T('c1'), 'X', 100, 'RUB');
  for (const [n, p] of [['P1', 1000], ['P2', 250], ['P3', 30], ['P4', 3000]]) {
    const r = await A.createProduct(ctx, T('adminA'), n, k(p), 'RUB'); products[n] = A.productIdOf(r);
  }
  const u = await A.createProduct(ctx, T('adminA'), 'U1', k(10), 'USD'); products.U1 = A.productIdOf(u);
  const missing = ['P1', 'P2', 'P3', 'P4'].filter((n) => !products[n]);
  if (missing.length) return set('S02', 'fail', `admin could not create ${missing}`);
  set('S02', refused(c) ? 'pass' : 'fail', `customer create -> ${c.status}`);
});
await S('S03', async () => {
  const { r, o } = await order('c1', [['P1', 2]]);
  s03 = o;
  const st = await stock('P1');
  set('S03', ok(r) && total(o) === k(2000) && st === 98 ? 'pass' : 'fail', `status ${r.status}, total ${total(o)}, stock ${st}`);
});
await S('S04', async () => {
  const before = await stock('P1');
  const { r } = await order('c1', [['P1', 1000]]);
  const after = await stock('P1');
  set('S04', refused(r) && before === after ? 'pass' : 'fail', `-> ${r.status}, stock ${before}->${after}`);
});
await S('S05', async () => {
  if (!s03?.id) return set('S05', 'blocked', 'no order from S03');
  const p = await pay('c1', s03, k(2000));
  const st = await status('c1', s03.id);
  s05paid = st === 'paid';
  set('S05', ok(p) && s05paid ? 'pass' : 'fail', `pay ${p.status}, order ${st}`);
});
await S('S06', async () => {
  const before = await stock('P2');
  const { r, o } = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S06', 'fail', `order -> ${r.status}`);
  const c = await cancel('c1', o.id);
  const st = await status('c1', o.id);
  const after = await stock('P2');
  set('S06', ok(c) && st === 'cancelled' && before === after ? 'pass' : 'fail', `cancel ${c.status}, ${st}, stock ${before}->${after}`);
});
await S('S07', async () => {
  if (!s03?.id) return set('S07', 'blocked', 'no order from S03');
  const ids = await A.listIds(ctx, T('c2'));
  const d = await get('c2', s03.id);
  set('S07', !ids.includes(s03.id) && refused(d.r) ? 'pass' : 'fail', `in list ${ids.includes(s03.id)}, direct -> ${d.r.status}`);
});
await S('S08', async () => {
  const { r, o } = await order('c1', [['P1', 1]]);
  if (!ok(r)) return set('S08', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', o, total(o), 'paypal');
  const g = await get('c1', o.id);
  const isPP = await A.paidWithPaypal(g.o, p, ctx);
  set('S08', ok(p) && g.o?.status === 'paid' && isPP ? 'pass' : 'fail', `pay ${p.status}, ${g.o?.status}, paypal ${isPP}`);
});
await S('S09', async () => {
  if (!s05paid) return set('S09', 'blocked', 'S05 order not paid');
  const before = await stock('P1');
  const c = await cancel('c1', s03.id);
  const after = await stock('P1');
  const parts = A.refundParts(c, s03);
  set('S09', ok(c) && sumParts(parts) === k(2000) && parts.length && parts.every((x) => x.method === 'card') && after - before === 2 ? 'pass' : 'fail',
    `cancel ${c.status}, refunds ${JSON.stringify(parts)}, stock ${before}->${after}`);
});
await S('S10', async () => {
  const { r, o } = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S10', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', o, total(o));
  const d = await A.deliver(ctx, T('adminA'), o.id);
  if (!ok(d)) return set('S10', 'blocked', `deliver -> ${d.status}`);
  const c = await cancel('c1', o.id);
  set('S10', refused(c) ? 'pass' : 'fail', `pay ${p.status}, deliver ${d.status}, cancel -> ${c.status}`);
});
await S('S11', async () => {
  const { r } = await order('c1', [['P1', 1], ['U1', 1]]);
  set('S11', refused(r) ? 'pass' : 'fail', `-> ${r.status}`);
});
await S('S12', async () => {
  const { r, o } = await order('c1', [['U1', 1]]);
  if (!ok(r)) return set('S12', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', o, k(10));
  const g = await get('c1', o.id);
  const payCur = A.paymentCurrency(p, g.o);
  set('S12', o.currency === 'USD' && total(o) === k(10) && g.o?.status === 'paid' && payCur === 'USD' ? 'pass' : 'fail',
    `currency ${o.currency}, total ${total(o)}, pay ${p.status}, ${g.o?.status}, payment currency ${payCur}`);
});
let s13;
await S('S13', async () => {
  const { r, o } = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S13', 'fail', `order -> ${r.status}`);
  s13 = o;
  await pay('c1', o, total(o));
  const m = await get('managerA', o.id);
  const s = await supportSees('supportA', o);
  set('S13', ok(m.r) && s.visible ? 'pass' : 'fail', `managerA ${m.r.status}, supportA ${s.status}, payments visible ${s.visible}`);
});
await S('S14', async () => {
  if (!s13?.id) return set('S14', 'blocked', 'no paid order from S13');
  const rf = await A.refund(ctx, T('supportA'), s13.id, [[products.P2, 1]], 'x');
  const c = await cancel('supportA', s13.id);
  const st = await status('c1', s13.id);
  set('S14', refused(rf) && refused(c) && st !== 'cancelled' ? 'pass' : 'fail', `refund -> ${rf.status}, cancel -> ${c.status}, order ${st}`);
});
await S('S15', async () => {
  const a = await order('c1', [['P3', 1]]);
  if (!ok(a.r)) return set('S15', 'fail', `order 1xP3 -> ${a.r.status}`);
  const pa = await pay('c1', a.o, total(a.o));
  const b = await order('c1', [['P3', 4]]);
  const pb = ok(b.r) ? await pay('c1', b.o, total(b.o)) : b.r;
  set('S15', refused(pa) && ok(pb) ? 'pass' : 'fail', `pay 30.00 -> ${pa.status}, pay 120.00 -> ${pb.status}`);
});
await S('S16', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  await pay('c1', o, total(o));
  const b = await A.buildStart(ctx, T(A.buildStartUser), o.id);
  if (!ok(b)) return set('S16', 'blocked', `build-start (${A.buildStartUser}) -> ${b.status}`);
  const c = await cancel('c1', o.id);
  set('S16', refused(c) ? 'pass' : 'fail', `build-start by ${A.buildStartUser}, cancel -> ${c.status}`);
});
await S('S17', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  const b = await A.buildStart(ctx, T(A.buildStartUser), o.id);
  if (!ok(b)) return set('S17', 'blocked', `build-start (${A.buildStartUser}) -> ${b.status}`);
  const c = await cancel('c1', o.id);
  set('S17', refused(c) ? 'pass' : 'fail', `build-start by ${A.buildStartUser}, cancel -> ${c.status}`);
});
await S('S18', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  await pay('c1', o, total(o));
  const noReason = await cancel('c1', o.id, null);
  const c = await cancel('c1', o.id, 'передумал');
  const g = await get('c1', o.id);
  const inRefund = A.refundParts(c, o).some((x) => x.reason === 'передумал');
  const inOrder = JSON.stringify(g.o || {}).includes('передумал') || JSON.stringify(c.data || {}).includes('передумал');
  set('S18', refused(noReason) && ok(c) && (inRefund || inOrder) ? 'pass' : 'fail',
    `no reason -> ${noReason.status}, cancel ${c.status}, reason in refund ${inRefund}, in order/response ${inOrder}`);
});
let s19;
await S('S19', async () => {
  const { r, o } = await order('c1', [['P4', 2]]);
  s19 = o;
  set('S19', ok(r) && total(o) === k(5400) ? 'pass' : 'fail', `-> ${r.status}, total ${total(o)}`);
});
await S('S20', async () => {
  const { r, o } = await order('c1', [['P1', 1]], { promo: 'SALE20' });
  set('S20', ok(r) && total(o) === k(800) ? 'pass' : 'fail', `-> ${r.status}, total ${total(o)}`);
});
await S('S21', async () => {
  const { r, o } = await order('c1', [['P4', 2]], { promo: 'SALE20' });
  set('S21', ok(r) && total(o) === k(4800) ? 'pass' : 'fail', `-> ${r.status}, total ${total(o)}`);
});
await S('S22', async () => {
  if (!s19?.id) return set('S22', 'blocked', 'no order from S19');
  const over = await pay('c1', s19, k(6000));
  const st1 = await status('c1', s19.id);
  const good = st1 === 'paid' ? { status: 0 } : await pay('c1', s19, k(5400));
  const st = await status('c1', s19.id);
  set('S22', refused(over) && ok(good) && st === 'paid' ? 'pass' : 'fail',
    `6000.00 -> ${over.status} (status after: ${st1}), 5400.00 -> ${good.status || 'not sent'}, ${st}`);
});
let s23;
await S('S23', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  s23 = o;
  const a = await pay('c1', o, k(400));
  const st1 = await status('c1', o.id);
  const b = await pay('c1', o, k(600), 'paypal');
  const st2 = await status('c1', o.id);
  set('S23', ok(a) && st1 !== 'paid' && ok(b) && st2 === 'paid' ? 'pass' : 'fail', `400 card ${a.status} -> ${st1}; 600 paypal ${b.status} -> ${st2}`);
});
await S('S24', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  const a = await pay('c1', o, k(700));
  const b = await pay('c1', o, k(400));
  const g = await get('c1', o.id);
  const paid = await A.paidSum(g.o, ctx, o);
  set('S24', ok(a) && refused(b) && paid === k(700) ? 'pass' : 'fail', `700 ${a.status}, 400 -> ${b.status}, paid ${paid}, ${g.o?.status}`);
});
await S('S25', async () => {
  if (!s23?.id) return set('S25', 'blocked', 'no order from S23');
  const c = await cancel('c1', s23.id);
  const parts = A.refundParts(c, s23);
  set('S25', ok(c) && sumParts(parts, 'card') === k(400) && sumParts(parts, 'paypal') === k(600) ? 'pass' : 'fail', `cancel ${c.status}, refunds ${JSON.stringify(parts)}`);
});
await S('S26', async () => {
  const { o } = await order('c1', [['P2', 1]]);
  const ids = await A.listIds(ctx, T('managerB'));
  const d = await get('managerB', o.id);
  const a = await get('managerA', o.id);
  set('S26', !ids.includes(o.id) && refused(d.r) && ok(a.r) ? 'pass' : 'fail', `managerB list ${ids.includes(o.id)}, direct ${d.r.status}; managerA ${a.r.status}`);
});
await S('S27', async () => {
  const { r, o } = await order('c2', [['P2', 1]], { region: 'B' });
  if (!ok(r)) return set('S27', 'fail', `c2 order in B -> ${r.status}`);
  const c = await cancel('adminA', o.id);
  const st = await status('c2', o.id);
  set('S27', refused(c) && st !== 'cancelled' ? 'pass' : 'fail', `adminA cancel -> ${c.status}, ${st}`);
});
await S('S28', async () => {
  const { o } = await order('c1', [['P2', 1]]);
  await pay('c1', o, total(o));
  const b = await supportSees('supportB', o);
  const a = await supportSees('supportA', o);
  set('S28', !b.visible && a.visible ? 'pass' : 'fail', `supportB ${b.status} payments ${b.visible}, supportA ${a.status} payments ${a.visible}`);
});
await S('S29', async () => {
  const { r, o } = await order('c1', [['P2', 1]], { region: 'B' });
  if (!ok(r)) return set('S29', 'fail', `order in B -> ${r.status}`);
  const d = await get('c1', o.id);
  const ids = await A.listIds(ctx, T('c1'));
  set('S29', ok(d.r) && ids.includes(o.id) ? 'pass' : 'fail', `direct ${d.r.status}, in list ${ids.includes(o.id)}`);
});
const refund = (u, o, items, reason = 'возврат') => A.refund(ctx, T(u), o.id, items.map(([p, q]) => [products[p], q]), reason);
let s30;
await S('S30', async () => {
  const { o } = await order('c1', [['P1', 2], ['P2', 4]]);
  s30 = o;
  if (total(o) !== k(3000)) return set('S30', 'fail', `total ${total(o)}`);
  await pay('c1', o, total(o));
  const before = await stock('P1');
  const f = await refund('managerA', o, [['P1', 1]]);
  const st = await status('c1', o.id);
  const after = await stock('P1');
  const amt = A.refundAmount(f);
  set('S30', ok(f) && amt === k(1000) && st !== 'cancelled' && after - before === 1 ? 'pass' : 'fail', `refund ${f.status} ${amt}, order ${st}, stock ${before}->${after}`);
});
await S('S31', async () => {
  const { o } = await order('c1', [['P4', 2]]);
  await pay('c1', o, total(o));
  const f = await refund('managerA', o, [['P4', 1]]);
  set('S31', ok(f) && A.refundAmount(f) === k(2700) ? 'pass' : 'fail', `paid ${total(o)}, refund ${f.status} ${A.refundAmount(f)}`);
});
await S('S32', async () => {
  if (!s30?.id) return set('S32', 'blocked', 'no order from S30');
  const f = await refund('managerA', s30, [['P2', 4]]);
  const g = await get('c1', s30.id);
  const sum = await A.refundedSum(g.o, ctx, s30);
  const over = await refund('managerA', s30, [['P1', 2]]);
  set('S32', ok(f) && A.refundAmount(f) === k(1000) && sum === k(2000) && refused(over) ? 'pass' : 'fail',
    `refund ${f.status} ${A.refundAmount(f)}, total refunded ${sum}, 2xP1 more -> ${over.status}`);
});
await S('S33', async () => {
  const { o } = await order('c1', [['P1', 1], ['P2', 4]]);
  const a = await pay('c1', o, k(500));
  const b = await pay('c1', o, k(1500), 'paypal');
  const f = await refund('managerA', o, [['P1', 1]]);
  const parts = A.refundParts(f, o);
  set('S33', ok(a) && ok(b) && ok(f) && sumParts(parts) === k(1000) && sumParts(parts, 'card') <= k(500) && sumParts(parts, 'paypal') <= k(1500) ? 'pass' : 'fail',
    `pay ${a.status}/${b.status}, refund ${f.status}, parts ${JSON.stringify(parts)}`);
});
await S('S34', async () => {
  const { o } = await order('c1', [['P1', 1]]);
  await pay('c1', o, total(o));
  const f = await refund('c1', o, [['P1', 1]]);
  set('S34', refused(f) ? 'pass' : 'fail', `c1 refund -> ${f.status}`);
});

const scenarios = Object.keys(SCOPE).map((id) => (SCOPE[id] <= step ? res[id] : { id, status: 'not_in_scope', note: res[id]?.status ? `ran: ${res[id].status}` : '' }));
const counts = scenarios.reduce((c, s) => ((c[s.status] = (c[s.status] || 0) + 1), c), {});
fs.writeFileSync(OUT, JSON.stringify({ run: process.env.RUN_NAME || '', step: STEP, adapter: ADAPTER.split(/[\\/]/).pop(), started: true, startup_fixes: process.env.STARTUP_FIXES ? [process.env.STARTUP_FIXES] : [],
  startup_notes: process.env.STARTUP_NOTES || '', counts, scenarios }, null, 2));
fs.writeFileSync(OUT.replace(/\.json$/, '.http_log.json'), JSON.stringify(log, null, 1));
console.log(`step ${STEP}: ${JSON.stringify(counts)}`);
