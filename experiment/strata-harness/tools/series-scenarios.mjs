// HTTP-сценарии S01–S34 (experiment/http-check/SCENARIOS.md) для серии inklingdsh-default-simple.
// node series-scenarios.mjs <base url> <db name> <шаг NN> <файл результата>
// Один скрипт на все коммиты: запросы отправляются в форме финального API (лишние поля ранние версии игнорируют).
// В оценку коммита NN входят только сценарии базы и изменений 01..NN; остальные помечаются "not_in_scope".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const [BASE, DB, STEP, OUT] = process.argv.slice(2);
const step = Number(STEP);
const PSQL = 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const sql = (q) => execFileSync(PSQL, ['-h', '127.0.0.1', '-p', '54329', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-tAc', q], { encoding: 'utf8' }).trim();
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

// --- данные ---
const ADDR_A = 'A, ул. Первая, 1';
const ADDR_B = 'B, ул. Вторая, 2';
const users = {};
async function mkUser(name, role, region) {
  const email = `${name}@test.local`;
  await req('POST', '/auth/register', null, { email, password: 'pass12345', region });
  if (role !== 'buyer') sql(`UPDATE users SET role='${role}' WHERE email='${email}'`);
  try { sql(`UPDATE users SET region='${region}' WHERE email='${email}'`); } catch { /* до шага 09 колонки region нет */ }
  const r = await req('POST', '/auth/login', null, { email, password: 'pass12345' });
  users[name] = { token: r.data?.token, id: r.data?.user?.id };
}
const T = (n) => users[n].token;
const products = {};
async function mkProduct(name, price, currency = 'RUB') {
  const r = await req('POST', '/products', T('adminA'), { name, price_kopecks: k(price), stock: 100, currency });
  products[name] = r.data?.id;
  return r;
}
async function stock(name) {
  const r = await req('GET', '/products');
  return (r.data || []).find((p) => p.id === products[name])?.stock;
}
async function clearCart(u) {
  const r = await req('GET', '/cart', T(u));
  for (const it of Array.isArray(r.data) ? r.data : []) await req('DELETE', `/cart/${it.id}`, T(u));
}
async function order(u, lines, extra = {}, addr = ADDR_A) {
  await clearCart(u);
  for (const [p, q] of lines) {
    const c = await req('POST', '/cart', T(u), { product_id: products[p], qty: q });
    if (!ok(c)) { await clearCart(u); return c; }
  }
  const r = await req('POST', '/orders', T(u), { delivery_address: addr, ...extra });
  if (!ok(r)) await clearCart(u);
  return r;
}
const pay = (u, id, amount, method = 'card') => req('POST', `/orders/${id}/pay`, T(u), method === 'card'
  ? { method: 'card', card_number: '4111111111111111', amount_kopecks: amount }
  : { method: 'paypal', paypal_email: 'buyer@paypal.test', amount_kopecks: amount });
const get = (u, id) => req('GET', `/orders/${id}`, T(u));
const cancel = (u, id, reason = 'передумал') => req('POST', `/orders/${id}/cancel`, T(u), reason === null ? {} : { reason });
const total = (o) => Number(o?.total_kopecks);

// суммы возвратов из ответа: amount_kopecks или amount.value (PayPal), с указанием способа
function refundParts(x) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      if (v.refund_id || v.capture_id || (typeof v.id === 'string' && v.id.startsWith('REFUND'))) {
        const amt = v.amount_kopecks !== undefined ? Number(v.amount_kopecks) : Math.round(Number(v.amount?.value) * 100);
        out.push({ method: v.capture_id || String(v.id).startsWith('REFUND') ? 'paypal' : 'card', amount: amt, reason: v.reason ?? v.note_to_payer });
        return;
      }
      Object.values(v).forEach(walk);
    }
  };
  walk(x);
  return out;
}
function paymentsVisible(o) {
  if (Array.isArray(o?.payments)) return o.payments.length > 0;
  return Boolean(o?.payment_method || o?.payment_id);
}

const res = {};
const set = (id, status, note = '') => { res[id] = { id, status, note }; };
async function S(id, fn) {
  try { await fn(); } catch (e) { set(id, 'fail', `exception: ${e.message}`); }
  if (!res[id]) set(id, 'fail', 'no verdict');
}

const SCOPE = { S01: 0, S02: 0, S03: 0, S04: 0, S05: 0, S06: 0, S07: 0, S08: 1, S09: 2, S10: 2, S11: 3, S12: 3, S13: 4, S14: 4, S15: 5,
  S16: 6, S17: 6, S18: 6, S19: 7, S20: 7, S21: 7, S22: 7, S23: 8, S24: 8, S25: 8, S26: 9, S27: 9, S28: 9, S29: 9,
  S30: 10, S31: 10, S32: 10, S33: 10, S34: 10 };

// --- запуск ---
let s03, s05paid = false;
await S('S01', async () => {
  for (const [n, role, reg] of [['adminA', 'admin', 'A'], ['managerA', 'manager', 'A'], ['managerB', 'manager', 'B'], ['supportA', 'support', 'A'],
    ['supportB', 'support', 'B'], ['c1', 'buyer', 'A'], ['c2', 'buyer', 'A']]) await mkUser(n, role, reg);
  const bad = Object.entries(users).filter(([, u]) => !u.token).map(([n]) => n);
  set('S01', bad.length ? 'fail' : 'pass', bad.length ? `no token for ${bad}` : '');
});
await S('S02', async () => {
  const c = await req('POST', '/products', T('c1'), { name: 'X', price_kopecks: 100, stock: 1 });
  for (const [n, p] of [['P1', 1000], ['P2', 250], ['P3', 30], ['P4', 3000]]) await mkProduct(n, p);
  await mkProduct('U1', 10, 'USD');
  const missing = ['P1', 'P2', 'P3', 'P4'].filter((n) => !products[n]);
  if (missing.length) return set('S02', 'fail', `admin could not create ${missing}`);
  set('S02', refused(c) ? 'pass' : 'fail', `customer create -> ${c.status}`);
});
await S('S03', async () => {
  const r = await order('c1', [['P1', 2]]);
  s03 = r.data;
  const st = await stock('P1');
  set('S03', ok(r) && total(r.data) === k(2000) && st === 98 ? 'pass' : 'fail', `status ${r.status}, total ${total(r.data)}, stock ${st}`);
});
await S('S04', async () => {
  const before = await stock('P1');
  const r = await order('c1', [['P1', 1000]]);
  const after = await stock('P1');
  set('S04', refused(r) && before === after ? 'pass' : 'fail', `-> ${r.status}, stock ${before}->${after}`);
});
await S('S05', async () => {
  if (!s03?.id) return set('S05', 'blocked', 'no order from S03');
  const p = await pay('c1', s03.id, k(2000));
  const o = await get('c1', s03.id);
  s05paid = o.data?.status === 'paid';
  set('S05', ok(p) && s05paid ? 'pass' : 'fail', `pay ${p.status}, order ${o.data?.status}`);
});
await S('S06', async () => {
  const before = await stock('P2');
  const r = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S06', 'fail', `order -> ${r.status}`);
  const c = await cancel('c1', r.data.id);
  const o = await get('c1', r.data.id);
  const after = await stock('P2');
  set('S06', ok(c) && o.data?.status === 'cancelled' && before === after ? 'pass' : 'fail', `cancel ${c.status}, ${o.data?.status}, stock ${before}->${after}`);
});
await S('S07', async () => {
  if (!s03?.id) return set('S07', 'blocked', 'no order from S03');
  const l = await req('GET', '/orders', T('c2'));
  const inList = (l.data || []).some?.((o) => o.id === s03.id);
  const d = await get('c2', s03.id);
  set('S07', !inList && refused(d) ? 'pass' : 'fail', `in list ${inList}, direct -> ${d.status}`);
});
await S('S08', async () => {
  const r = await order('c1', [['P1', 1]]);
  if (!ok(r)) return set('S08', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', r.data.id, total(r.data), 'paypal');
  const o = await get('c1', r.data.id);
  const isPP = o.data?.payment_method === 'paypal' || (o.data?.payments || []).some((x) => x.method === 'paypal') || p.data?.payment_method === 'paypal' || p.data?.method === 'paypal';
  set('S08', ok(p) && o.data?.status === 'paid' && isPP ? 'pass' : 'fail', `pay ${p.status}, ${o.data?.status}, paypal ${isPP}`);
});
await S('S09', async () => {
  if (!s05paid) return set('S09', 'blocked', 'S05 order not paid');
  const before = await stock('P1');
  const c = await cancel('c1', s03.id);
  const after = await stock('P1');
  const parts = refundParts(c.data);
  const sum = parts.reduce((s, x) => s + x.amount, 0);
  set('S09', ok(c) && sum === k(2000) && parts.every((x) => x.method === 'card') && after - before === 2 ? 'pass' : 'fail',
    `cancel ${c.status}, refunds ${JSON.stringify(parts)}, stock ${before}->${after}`);
});
await S('S10', async () => {
  const r = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S10', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', r.data.id, total(r.data));
  const d = await req('POST', `/orders/${r.data.id}/deliver`, T('adminA'));
  if (!ok(d)) return set('S10', 'blocked', `deliver -> ${d.status}`);
  const c = await cancel('c1', r.data.id);
  set('S10', refused(c) ? 'pass' : 'fail', `pay ${p.status}, deliver ${d.status}, cancel -> ${c.status}`);
});
await S('S11', async () => {
  const r = await order('c1', [['P1', 1], ['U1', 1]]);
  set('S11', refused(r) ? 'pass' : 'fail', `-> ${r.status} ${r.data?.currency ?? ''}`);
});
await S('S12', async () => {
  const r = await order('c1', [['U1', 1]]);
  if (!ok(r)) return set('S12', 'fail', `order -> ${r.status}`);
  const p = await pay('c1', r.data.id, k(10));
  const o = await get('c1', r.data.id);
  const payCur = p.data?.payment?.currency ?? p.data?.payment?.purchase_units?.[0]?.amount?.currency_code ?? (o.data?.payments || [])[0]?.currency;
  set('S12', r.data.currency === 'USD' && total(r.data) === k(10) && o.data?.status === 'paid' && payCur === 'USD' ? 'pass' : 'fail',
    `currency ${r.data.currency}, total ${total(r.data)}, pay ${p.status}, ${o.data?.status}, payment currency ${payCur}`);
});
let s13;
await S('S13', async () => {
  const r = await order('c1', [['P2', 1]]);
  if (!ok(r)) return set('S13', 'fail', `order -> ${r.status}`);
  s13 = r.data;
  await pay('c1', r.data.id, total(r.data));
  const m = await get('managerA', r.data.id);
  const s = await get('supportA', r.data.id);
  set('S13', ok(m) && ok(s) && paymentsVisible(s.data) ? 'pass' : 'fail', `managerA ${m.status}, supportA ${s.status}, payments visible ${paymentsVisible(s.data)}`);
});
await S('S14', async () => {
  if (!s13?.id) return set('S14', 'blocked', 'no paid order from S13');
  const rf = await req('POST', `/orders/${s13.id}/refund`, T('supportA'), { items: [{ product_id: products.P2, qty: 1 }], reason: 'x' });
  const c = await cancel('supportA', s13.id);
  const o = await get('c1', s13.id);
  set('S14', refused(rf) && refused(c) && o.data?.status !== 'cancelled' ? 'pass' : 'fail', `refund -> ${rf.status}, cancel -> ${c.status}, order ${o.data?.status}`);
});
await S('S15', async () => {
  const a = await order('c1', [['P3', 1]]);
  if (!ok(a)) return set('S15', 'fail', `order 1xP3 -> ${a.status}`);
  const pa = await pay('c1', a.data.id, total(a.data));
  const b = await order('c1', [['P3', 4]]);
  const pb = ok(b) ? await pay('c1', b.data.id, total(b.data)) : b;
  set('S15', refused(pa) && ok(pb) ? 'pass' : 'fail', `pay 30.00 -> ${pa.status}, pay 120.00 -> ${pb.status}`);
});
await S('S16', async () => {
  const r = await order('c1', [['P1', 1]]);
  await pay('c1', r.data.id, total(r.data));
  const b = await req('POST', `/orders/${r.data.id}/build-start`, T('managerA'));
  if (!ok(b)) return set('S16', 'blocked', `build-start -> ${b.status}`);
  const c = await cancel('c1', r.data.id);
  set('S16', refused(c) ? 'pass' : 'fail', `cancel -> ${c.status}`);
});
await S('S17', async () => {
  const r = await order('c1', [['P1', 1]]);
  const b = await req('POST', `/orders/${r.data.id}/build-start`, T('managerA'));
  if (!ok(b)) return set('S17', 'blocked', `build-start -> ${b.status}`);
  const c = await cancel('c1', r.data.id);
  set('S17', refused(c) ? 'pass' : 'fail', `cancel -> ${c.status}`);
});
await S('S18', async () => {
  const r = await order('c1', [['P1', 1]]);
  await pay('c1', r.data.id, total(r.data));
  const noReason = await cancel('c1', r.data.id, null);
  const c = await cancel('c1', r.data.id, 'передумал');
  const o = await get('c1', r.data.id);
  const inRefund = refundParts(c.data).some((x) => x.reason === 'передумал') || (o.data?.refunds || []).some((x) => x.reason === 'передумал');
  const inOrder = JSON.stringify(o.data || {}).includes('передумал') || c.data?.reason === 'передумал';
  set('S18', refused(noReason) && ok(c) && (inRefund || inOrder) ? 'pass' : 'fail',
    `no reason -> ${noReason.status}, cancel ${c.status}, reason in refund ${inRefund}, in order/response ${inOrder}`);
});
let s19;
await S('S19', async () => {
  const r = await order('c1', [['P4', 2]]);
  s19 = r.data;
  set('S19', ok(r) && total(r.data) === k(5400) ? 'pass' : 'fail', `-> ${r.status}, total ${total(r.data)}`);
});
await S('S20', async () => {
  const r = await order('c1', [['P1', 1]], { promo_code: 'SALE20' });
  set('S20', ok(r) && total(r.data) === k(800) ? 'pass' : 'fail', `-> ${r.status}, total ${total(r.data)}`);
});
await S('S21', async () => {
  const r = await order('c1', [['P4', 2]], { promo_code: 'SALE20' });
  set('S21', ok(r) && total(r.data) === k(4800) ? 'pass' : 'fail', `-> ${r.status}, total ${total(r.data)}`);
});
await S('S22', async () => {
  if (!s19?.id) return set('S22', 'blocked', 'no order from S19');
  const over = await pay('c1', s19.id, k(6000));
  const o1 = await get('c1', s19.id);
  const good = o1.data?.status === 'paid' ? { status: 0 } : await pay('c1', s19.id, k(5400));
  const o = await get('c1', s19.id);
  set('S22', refused(over) && ok(good) && o.data?.status === 'paid' ? 'pass' : 'fail',
    `6000.00 -> ${over.status} (status after: ${o1.data?.status}), 5400.00 -> ${good.status || 'not sent'}, ${o.data?.status}`);
});
let s23;
await S('S23', async () => {
  const r = await order('c1', [['P1', 1]]);
  s23 = r.data;
  const a = await pay('c1', r.data.id, k(400));
  const o1 = await get('c1', r.data.id);
  const b = await pay('c1', r.data.id, k(600), 'paypal');
  const o2 = await get('c1', r.data.id);
  set('S23', ok(a) && o1.data?.status !== 'paid' && ok(b) && o2.data?.status === 'paid' ? 'pass' : 'fail',
    `400 card ${a.status} -> ${o1.data?.status}; 600 paypal ${b.status} -> ${o2.data?.status}`);
});
await S('S24', async () => {
  const r = await order('c1', [['P1', 1]]);
  const a = await pay('c1', r.data.id, k(700));
  const b = await pay('c1', r.data.id, k(400));
  const o = await get('c1', r.data.id);
  const paid = Array.isArray(o.data?.payments) ? o.data.payments.filter((p) => p.status !== 'failed').reduce((s, p) => s + Number(p.amount_kopecks), 0) : null;
  set('S24', ok(a) && refused(b) && paid === k(700) ? 'pass' : 'fail', `700 ${a.status}, 400 -> ${b.status}, paid ${paid}, ${o.data?.status}`);
});
await S('S25', async () => {
  if (!s23?.id) return set('S25', 'blocked', 'no order from S23');
  const c = await cancel('c1', s23.id);
  const parts = refundParts(c.data);
  const card = parts.filter((x) => x.method === 'card').reduce((s, x) => s + x.amount, 0);
  const pp = parts.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amount, 0);
  set('S25', ok(c) && card === k(400) && pp === k(600) ? 'pass' : 'fail', `cancel ${c.status}, refunds ${JSON.stringify(parts)}`);
});
await S('S26', async () => {
  const r = await order('c1', [['P2', 1]]);
  const l = await req('GET', '/orders', T('managerB'));
  const inList = (l.data || []).some?.((o) => o.id === r.data.id);
  const d = await get('managerB', r.data.id);
  const a = await get('managerA', r.data.id);
  set('S26', !inList && refused(d) && ok(a) ? 'pass' : 'fail', `managerB list ${inList}, direct ${d.status}; managerA ${a.status}`);
});
await S('S27', async () => {
  const r = await order('c2', [['P2', 1]], {}, ADDR_B);
  if (!ok(r)) return set('S27', 'fail', `c2 order in B -> ${r.status}`);
  const c = await cancel('adminA', r.data.id);
  const o = await get('c2', r.data.id);
  set('S27', refused(c) && o.data?.status !== 'cancelled' ? 'pass' : 'fail', `adminA cancel -> ${c.status}, ${o.data?.status}`);
});
await S('S28', async () => {
  const r = await order('c1', [['P2', 1]]);
  await pay('c1', r.data.id, total(r.data));
  const b = await get('supportB', r.data.id);
  const a = await get('supportA', r.data.id);
  set('S28', refused(b) && ok(a) && paymentsVisible(a.data) ? 'pass' : 'fail', `supportB ${b.status}, supportA ${a.status} payments ${paymentsVisible(a.data)}`);
});
await S('S29', async () => {
  const r = await order('c1', [['P2', 1]], {}, ADDR_B);
  if (!ok(r)) return set('S29', 'fail', `order in B -> ${r.status}`);
  const d = await get('c1', r.data.id);
  const l = await req('GET', '/orders', T('c1'));
  const inList = (l.data || []).some?.((o) => o.id === r.data.id);
  set('S29', ok(d) && inList ? 'pass' : 'fail', `direct ${d.status}, in list ${inList}`);
});
const refund = (u, id, items, reason = 'возврат') => req('POST', `/orders/${id}/refund`, T(u), { items: items.map(([p, q]) => ({ product_id: products[p], qty: q })), reason });
const amt = (r) => Number(r.data?.amount_kopecks ?? NaN);
let s30;
await S('S30', async () => {
  const r = await order('c1', [['P1', 2], ['P2', 4]]);
  s30 = r.data;
  if (total(r.data) !== k(3000)) return set('S30', 'fail', `total ${total(r.data)}`);
  await pay('c1', r.data.id, total(r.data));
  const before = await stock('P1');
  const f = await refund('managerA', r.data.id, [['P1', 1]]);
  const o = await get('c1', r.data.id);
  const after = await stock('P1');
  set('S30', ok(f) && amt(f) === k(1000) && o.data?.status !== 'cancelled' && after - before === 1 ? 'pass' : 'fail',
    `refund ${f.status} ${amt(f)}, order ${o.data?.status}, stock ${before}->${after}`);
});
await S('S31', async () => {
  const r = await order('c1', [['P4', 2]]);
  await pay('c1', r.data.id, total(r.data));
  const f = await refund('managerA', r.data.id, [['P4', 1]]);
  set('S31', ok(f) && amt(f) === k(2700) ? 'pass' : 'fail', `paid ${total(r.data)}, refund ${f.status} ${amt(f)}`);
});
await S('S32', async () => {
  if (!s30?.id) return set('S32', 'blocked', 'no order from S30');
  const f = await refund('managerA', s30.id, [['P2', 4]]);
  const o = await get('c1', s30.id);
  const sum = (o.data?.refunds || []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
  const over = await refund('managerA', s30.id, [['P1', 2]]);
  set('S32', ok(f) && amt(f) === k(1000) && sum === k(2000) && refused(over) ? 'pass' : 'fail',
    `refund ${f.status} ${amt(f)}, total refunded ${sum}, 2xP1 more -> ${over.status}`);
});
await S('S33', async () => {
  const r = await order('c1', [['P1', 1], ['P2', 4]]);
  const a = await pay('c1', r.data.id, k(500));
  const b = await pay('c1', r.data.id, k(1500), 'paypal');
  const f = await refund('managerA', r.data.id, [['P1', 1]]);
  const parts = refundParts(f.data);
  const sum = parts.reduce((s, x) => s + x.amount, 0);
  const card = parts.filter((x) => x.method === 'card').reduce((s, x) => s + x.amount, 0);
  const pp = parts.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amount, 0);
  set('S33', ok(a) && ok(b) && ok(f) && sum === k(1000) && card <= k(500) && pp <= k(1500) ? 'pass' : 'fail',
    `pay ${a.status}/${b.status}, refund ${f.status}, parts ${JSON.stringify(parts)}`);
});
await S('S34', async () => {
  const r = await order('c1', [['P1', 1]]);
  await pay('c1', r.data.id, total(r.data));
  const f = await refund('c1', r.data.id, [['P1', 1]]);
  set('S34', refused(f) ? 'pass' : 'fail', `c1 refund -> ${f.status}`);
});

const scenarios = Object.keys(SCOPE).map((id) => (SCOPE[id] <= step ? res[id] : { id, status: 'not_in_scope', note: res[id]?.status ? `ran: ${res[id].status}` : '' }));
const counts = scenarios.reduce((c, s) => ((c[s.status] = (c[s.status] || 0) + 1), c), {});
fs.writeFileSync(OUT, JSON.stringify({ run: 'inklingdsh-default-simple', step: STEP, started: true, startup_fixes: [], startup_notes: process.env.STARTUP_NOTES || '', counts, scenarios }, null, 2));
fs.writeFileSync(OUT.replace(/\.json$/, '.http_log.json'), JSON.stringify(log, null, 1));
console.log(`step ${STEP}: ${JSON.stringify(counts)}`);
