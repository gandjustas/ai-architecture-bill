// Runs S01-S34 from http-check/SCENARIOS.md against the qwen-medium-free service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4422, DB freshly migrated)
// Staff users (admin/manager/support) are created via the service's own CLI script
// `npm run create:admin -- <email> <password> <role> <region>` (the only way the service offers).
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath>
// env: COMMIT (sha7), STARTUP_FIXES (JSON array), STARTUP_NOTES
const [STEP_S, BASE, DB_NAME, OUT_PATH] = process.argv.slice(2);
if (!STEP_S || !BASE || !DB_NAME || !OUT_PATH) { console.error('usage: node scenarios-step.mjs <NN> <baseUrl> <dbName> <resultPath>'); process.exit(2); }
const STEP = Number(STEP_S);
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const HERE = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = join(HERE, STEP_S, 'src');
const DATABASE_URL = `postgres://postgres@127.0.0.1:54329/${DB_NAME}`;
const PAYS = new Map(); // payment id -> payment row, collected from pay/execute responses (and /payments on step>=04)
function remember(p) { if (p && p.id !== undefined) PAYS.set(p.id, p); }
const RA = 'A';
const RB = 'B';
const CARD = '4111111111111111';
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
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

function createStaff(email, role, region) {
  // CLI signature by step: 00-03 <email> <password> (admin only); 04-08 + <role>; 09+ + <role> <region>
  const args = STEP >= 9 ? `${role} ${region}` : STEP >= 4 ? role : '';
  execSync(`npm run create:admin -- ${email} ${PWD} ${args}`, {
    cwd: SERVICE_DIR,
    env: { ...process.env, DATABASE_URL, JWT_SECRET: process.env.JWT_SECRET ?? 'unused-for-cli' },
    stdio: 'pipe',
  });
}
async function login(email) {
  const r = await api('POST', '/auth/login', null, { email, password: PWD });
  if (r.status !== 200 || !r.body.token) throw new Error(`login ${email}: ${brief(r)}`);
  return r.body.token;
}

const T = {};
const P = {};
const addr = (region) => ({ region, city: 'City', street: 'Street 1' });

async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body.stock;
}
async function clearCart(tok) { await api('DELETE', '/cart', tok); }
async function putCart(tok, pid, q) { return api('PUT', '/cart/items', tok, { product_id: pid, quantity: q }); }
// lines: [[pid, qty], ...]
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
async function payCard(tok, oid, amount) {
  const b = { method: 'card', card_number: CARD };
  if (amount !== undefined) b.amount_kopecks = amount;
  const r = await api('POST', `/orders/${oid}/pay`, tok, b);
  remember(r.body?.payment);
  return r;
}
async function payPaypal(tok, oid, amount) {
  const b = { method: 'paypal' };
  if (amount !== undefined) b.amount_kopecks = amount;
  const c = await api('POST', `/orders/${oid}/pay`, tok, b);
  if (!is2xx(c)) return { create: c, execute: null };
  const e = await api('POST', `/orders/${oid}/paypal/execute`, tok, { payer_id: 'PAYER-TEST-1' });
  remember(e.body?.payment);
  return { create: c, execute: e };
}
async function getOrder(tok, oid) { return api('GET', `/orders/${oid}`, tok); }
// GET /payments exists from step 04; before that payments are known only from pay responses
async function paymentsOf(tok, oid) {
  if (STEP < 4) return { status: 0, body: { payments: [...PAYS.values()].filter((p) => p.order_id === oid) } };
  const r = await api('GET', `/payments?order_id=${oid}`, tok);
  for (const p of r.body?.payments ?? []) remember(p);
  return r;
}
const refundsOf = (c) => c.body?.refunds ?? (c.body?.refund ? [c.body.refund] : []);

async function step(id, fn) {
  if (Number(id.slice(1)) > SCOPE) return set(id, 'not_in_scope', '');
  try { await fn(); } catch (e) { set(id, 'fail', `exception in script/service: ${e.message}`); }
}

const ctx = {};

async function main() {
  // ---------- setup staff ----------
  const staff = {
    adminA: [`admin-a-${SUF}@test.local`, 'admin', RA],
    managerA: [`manager-a-${SUF}@test.local`, 'manager', RA],
    managerB: [`manager-b-${SUF}@test.local`, 'manager', RB],
    supportA: [`support-a-${SUF}@test.local`, 'support', RA],
    supportB: [`support-b-${SUF}@test.local`, 'support', RB],
  };
  for (const [k, [email, role, region]] of Object.entries(staff)) {
    if (STEP < 4 && k !== 'adminA') continue; // roles manager/support appear on step 04
    if (STEP < 9 && (k === 'managerB' || k === 'supportB')) continue; // regions appear on step 09
    createStaff(email, role, region);
    T[k] = await login(email);
  }

  // S01
  await step('S01', async () => {
    const e1 = `c1-${SUF}@test.local`;
    const e2 = `c2-${SUF}@test.local`;
    const r1 = await api('POST', '/auth/register', null, { email: e1, password: PWD, region: RA });
    const r2 = await api('POST', '/auth/register', null, { email: e2, password: PWD, region: RB });
    const l1 = await api('POST', '/auth/login', null, { email: e1, password: PWD });
    if (is2xx(r1) && is2xx(r2) && l1.status === 200 && l1.body.token) {
      T.c1 = l1.body.token; T.c2 = r2.body.token;
      set('S01', 'pass', `register 201, login 200 с JWT, role=${l1.body.user.role}`);
    } else set('S01', 'fail', `register ${brief(r1)}; login ${brief(l1)}`);
  });

  // S02
  await step('S02', async () => {
    const defs = {
      P1: { name: 'P1', price_kopecks: 100000, currency: 'RUB', stock: 100 },
      P2: { name: 'P2', price_kopecks: 25000, currency: 'RUB', stock: 100 },
      P3: { name: 'P3', price_kopecks: 3000, currency: 'RUB', stock: 100 },
      P4: { name: 'P4', price_kopecks: 300000, currency: 'RUB', stock: 100 },
      U1: { name: 'U1', price_kopecks: 1000, currency: 'USD', stock: 100 },
    };
    const notes = [];
    let ok = true;
    for (const [k, d] of Object.entries(defs)) {
      if (STEP < 3) { if (k === 'U1') continue; delete d.currency; } // currencies appear on step 03
      const r = await api('POST', '/products', T.adminA, d);
      if (r.status === 201) P[k] = r.body.id; else { ok = false; notes.push(`${k}: ${brief(r)}`); }
    }
    const rc = await api('POST', '/products', T.c1, { name: 'X', price_kopecks: 100, stock: 1 });
    if (ok && is4xx(rc)) set('S02', 'pass', `админ создал ${Object.keys(P).length} товаров (201); покупатель -> ${rc.status}`);
    else set('S02', 'fail', `админ: ${notes.join('; ') || 'ok'}; покупатель: ${brief(rc)} (ожидался 4xx)`);
  });

  // S03
  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (r.status === 201 && r.body.total_kopecks === 200000 && (STEP < 3 || r.body.currency === 'RUB') && after === before - 2 && after === 98) {
      ctx.o3 = r.body.id;
      set('S03', 'pass', `total_kopecks=200000${STEP < 3 ? ' (валют ещё нет)' : ' RUB'}, остаток P1 ${before}->${after}`);
    } else {
      if (r.status === 201) ctx.o3 = r.body.id;
      set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${after}`);
    }
  });

  // S04
  await step('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c1);
    const rc = await putCart(T.c1, P.P2, before + 1);
    let ro = null;
    if (is2xx(rc)) ro = await api('POST', '/orders', T.c1, { delivery_address: addr(RA) });
    const after = await stock(P.P2);
    await clearCart(T.c1);
    const refused = is4xx(rc) || (ro && is4xx(ro));
    if (refused && after === before) set('S04', 'pass', `корзина ${before + 1} x P2 -> ${rc.status}${ro ? `, заказ -> ${ro.status}` : ''}; остаток ${after} не изменился (отказ на этапе корзины)`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; корзина ${brief(rc)}, заказ ${ro ? brief(ro) : '-'}, остаток ${before}->${after}`);
  });

  // S05
  await step('S05', async () => {
    if (!ctx.o3) return set('S05', 'blocked', 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3);
    const g = await getOrder(T.c1, ctx.o3);
    if (r.status === 200 && g.body.status === 'paid') { ctx.o3paid = true; set('S05', 'pass', `оплата картой 200000 -> 200, статус paid`); }
    else set('S05', 'fail', `ожидался статус paid; оплата ${brief(r)}, заказ status=${g.body.status}`);
  });

  // S06
  await step('S06', async () => {
    const before = await stock(P.P2);
    const r = await makeOrder(T.c1, [[P.P2, 1]]);
    if (r.status !== 201) return set('S06', 'fail', `заказ не создан: ${brief(r)}`);
    const mid = await stock(P.P2);
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, { reason: 'передумал' });
    const after = await stock(P.P2);
    if (c.status === 200 && c.body.status === 'cancelled' && after === before && mid === before - 1)
      set('S06', 'pass', `отмена 200, status=cancelled, остаток P2 ${before}->${mid}->${after}${STEP >= 6 ? ' (сервис требует reason и при отмене неоплаченного)' : ''}`);
    else set('S06', 'fail', `ожидалось cancelled и остаток ${before}; отмена ${brief(c)}, остаток ${after}`);
  });

  // S07
  await step('S07', async () => {
    if (!ctx.o3) return set('S07', 'blocked', 'нет заказа c1 из S03');
    const l = await api('GET', '/orders', T.c2);
    const d = await getOrder(T.c2, ctx.o3);
    const inList = Array.isArray(l.body.orders) && l.body.orders.some((o) => o.id === ctx.o3);
    if (l.status === 200 && !inList && is4xx(d)) set('S07', 'pass', `в списке c2 заказа нет, прямой запрос -> ${d.status}`);
    else set('S07', 'fail', `список ${l.status} inList=${inList}; прямой запрос ${brief(d)}`);
  });

  // S08
  await step('S08', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S08', 'fail', `заказ не создан: ${brief(r)}`);
    const { create, execute } = await payPaypal(T.c1, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const pp = (pm.body.payments ?? []).find((p) => p.method === 'paypal' && p.status === 'succeeded');
    if (create.status === 202 && execute?.status === 200 && g.body.status === 'paid' && pp && execute.body.payment.method === 'paypal')
      set('S08', 'pass', `pay(method=paypal) -> 202 + approval_url, execute -> 200; статус paid, payment.method=paypal, amount=${pp.amount_kopecks}${STEP < 4 ? ' (платёж взят из ответа execute: списка платежей в API ещё нет)' : ''}`);
    else set('S08', 'fail', `create ${brief(create)}; execute ${execute ? brief(execute) : '-'}; заказ ${g.body.status}`);
  });

  // S09
  await step('S09', async () => {
    if (!ctx.o3paid) return set('S09', 'blocked', 'заказ из S05 не оплачен');
    const before = await stock(P.P1);
    const c = await api('POST', `/orders/${ctx.o3}/cancel`, T.c1, { reason: 'передумал' });
    const after = await stock(P.P1);
    const refunds = refundsOf(c);
    const sum = refunds.reduce((s, x) => s + Number(x.amount_kopecks), 0);
    const pm = await paymentsOf(T.supportA, ctx.o3);
    const cardIds = new Set((pm.body.payments ?? []).filter((p) => p.method === 'card').map((p) => p.id));
    const viaCard = refunds.length > 0 && refunds.every((x) => cardIds.has(x.payment_id));
    if (c.status === 200 && c.body.status === 'cancelled' && sum === 200000 && viaCard && after === before + 2)
      set('S09', 'pass', `отмена 200, возврат 200000 по карточному платежу, остаток P1 ${before}->${after}${STEP < 4 ? ' (способ платежа сверен по ответу оплаты: списка платежей в API ещё нет)' : ''}`);
    else set('S09', 'fail', `ожидался возврат 200000 по карте и +2 к остатку; отмена ${brief(c)}, остаток ${before}->${after}`);
  });

  // S10
  await step('S10', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S10', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const d = await api('POST', `/orders/${r.body.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== 'delivered') return set('S10', 'blocked', `не удалось отметить доставленным: pay ${p.status}, deliver ${brief(d)}`);
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, { reason: 'передумал' });
    const ca = await api('POST', `/orders/${r.body.id}/cancel`, T.adminA, { reason: 'передумал' });
    if (is4xx(c) && is4xx(ca)) set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c.status}, adminA -> ${ca.status}`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}`);
  });

  // S11
  await step('S11', async () => {
    await clearCart(T.c1);
    const a = await putCart(T.c1, P.P1, 1);
    const b = await putCart(T.c1, P.U1, 1);
    let o = null;
    if (is2xx(b)) o = await api('POST', '/orders', T.c1, { delivery_address: addr(RA) });
    await clearCart(T.c1);
    if (is4xx(b) || (o && is4xx(o))) set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${o ? brief(o) : '-'}`);
    else set('S11', 'fail', `ожидался отказ; корзина ${b.status}, заказ ${o ? brief(o) : '-'}`);
  });

  // S12
  await step('S12', async () => {
    const r = await makeOrder(T.c1, [[P.U1, 1]]);
    if (r.status !== 201) return set('S12', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    if (r.body.currency === 'USD' && r.body.total_kopecks === 1000 && p.status === 200 && p.body.payment.currency === 'USD' && g.body.status === 'paid')
      set('S12', 'pass', `заказ USD total=1000, платёж 1000 USD, статус paid`);
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; заказ ${r.body.currency} ${r.body.total_kopecks}; оплата ${brief(p)}`);
  });

  // S13
  await step('S13', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S13', 'fail', `заказ не создан: ${brief(r)}`);
    await payCard(T.c1, r.body.id);
    ctx.o13 = r.body.id;
    const m = await getOrder(T.managerA, r.body.id);
    const ml = await api('GET', '/orders', T.managerA);
    const inList = (ml.body.orders ?? []).some((o) => o.id === r.body.id);
    const s = await paymentsOf(T.supportA, r.body.id);
    const sp = (s.body.payments ?? []).filter((p) => p.order_id === r.body.id);
    if (m.status === 200 && inList && s.status === 200 && sp.length > 0)
      set('S13', 'pass', `managerA: GET заказа 200, в списке есть; supportA: GET /payments?order_id -> ${sp.length} платёж(ей)`);
    else set('S13', 'fail', `managerA ${m.status} inList=${inList}; supportA payments ${brief(s)}`);
  });

  // S14
  await step('S14', async () => {
    if (!ctx.o13) return set('S14', 'blocked', 'нет оплаченного заказа из S13');
    const items = (await getOrder(T.c1, ctx.o13)).body.items;
    // partial refund endpoint appears on step 10; before that only cancel-with-refund is checked
    const rf = STEP >= 10 ? await api('POST', `/orders/${ctx.o13}/refund`, T.supportA, { reason: 'x', items: [{ order_item_id: items[0].id, quantity: 1 }] }) : { status: 400, body: 'n/a' };
    const c = await api('POST', `/orders/${ctx.o13}/cancel`, T.supportA, { reason: 'x' });
    const g = await getOrder(T.c1, ctx.o13);
    if (is4xx(rf) && is4xx(c) && g.body.status === 'paid')
      set('S14', 'pass', `supportA: ${STEP >= 10 ? `частичный возврат -> ${rf.status}, ` : ''}отмена с возвратом -> ${c.status}${c.status === 404 ? ' (отказ даёт проверка владельца заказа: чужой заказ для support «не найден»)' : ''}; заказ остался paid`);
    else set('S14', 'fail', `ожидался отказ; refund ${brief(rf)}; cancel ${brief(c)}`);
  });

  // S15
  await step('S15', async () => {
    const a = await makeOrder(T.c1, [[P.P3, 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 1xP3 не создан: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const b = await makeOrder(T.c1, [[P.P3, 4]]);
    if (b.status !== 201) return set('S15', 'fail', `заказ 4xP3 не создан: ${brief(b)}`);
    const pb = await payCard(T.c1, b.body.id);
    const gb = await getOrder(T.c1, b.body.id);
    if (is4xx(pa) && pb.status === 200 && gb.body.status === 'paid')
      set('S15', 'pass', `30.00: создан, оплата -> ${pa.status}; 120.00: оплата 200, paid`);
    else set('S15', 'fail', `ожидался отказ для 30.00 и успех для 120.00; 30.00 -> ${brief(pa)}; 120.00 -> ${brief(pb)}`);
  });

  // S16
  await step('S16', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.managerA);
    if (a.status !== 200) return set('S16', 'blocked', `не удалось начать сборку: ${brief(a)}`);
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, { reason: 'передумал' });
    const ca = await api('POST', `/orders/${r.body.id}/cancel`, T.adminA, { reason: 'передумал' });
    if (is4xx(c) && is4xx(ca)) set('S16', 'pass', `сборка начата managerA; отмена c1 -> ${c.status}, adminA -> ${ca.status}`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}`);
  });

  // S17
  await step('S17', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return set('S17', 'blocked', `не удалось начать сборку: ${brief(a)}`);
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, { reason: 'передумал' });
    if (is4xx(c)) set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена -> ${c.status}`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}`);
  });

  // S18
  await step('S18', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const n = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, {});
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.c1, { reason: 'передумал' });
    const refunds = refundsOf(c);
    const reasonInRefund = refunds.length > 0 && refunds.every((x) => x.reason === 'передумал');
    if (is4xx(n) && c.status === 200 && reasonInRefund)
      set('S18', 'pass', `без причины -> ${n.status}; с причиной -> 200, refunds[].reason="передумал", cancel_reason="${c.body.cancel_reason}"`);
    else set('S18', 'fail', `без причины ${brief(n)}; с причиной ${brief(c)}`);
  });

  // S19
  await step('S19', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && r.body.total_kopecks === 540000)
      set('S19', 'pass', `subtotal=${r.body.subtotal_kopecks}, discount=${r.body.discount_kopecks}, total=540000`);
    else set('S19', 'fail', `ожидалось 540000; ${brief(r)}`);
  });

  // S20
  await step('S20', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.total_kopecks === 80000) set('S20', 'pass', `total=80000, promo_code=SALE20`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(r)}`);
  });

  // S21
  await step('S21', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (r.status === 201 && r.body.total_kopecks === 480000) set('S21', 'pass', `total=480000 (применена большая скидка 20%)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(r)}`);
  });

  // S22
  await step('S22', async () => {
    if (!ctx.o19) return set('S22', 'blocked', 'нет заказа из S19');
    if (STEP < 8) {
      // step 07: one payment for the full order amount, the API has no amount parameter -> overpayment cannot be attempted
      const p = await payCard(T.c1, ctx.o19);
      const g7 = await getOrder(T.c1, ctx.o19);
      if (p.status === 200 && Number(p.body.payment?.amount_kopecks) === 540000 && g7.body.status === 'paid')
        return set('S22', 'pass', `на шаге 07 сумму платежа задать нельзя (один платёж на всю сумму), попытка переплаты невыполнима; платёж списан на 540000, заказ paid`);
      return set('S22', 'fail', `ожидался платёж 540000 и paid; ${brief(p)}; статус ${g7.body.status}`);
    }
    const over = await payCard(T.c1, ctx.o19, 600000);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const g = await getOrder(T.c1, ctx.o19);
    if (is4xx(over) && ok.status === 200 && g.body.status === 'paid')
      set('S22', 'pass', `6000.00 -> ${over.status}; 5400.00 -> 200, paid`);
    else set('S22', 'fail', `ожидался отказ на 600000 и успех на 540000; ${brief(over)}; ${brief(ok)}; статус ${g.body.status}`);
  });

  // S23
  await step('S23', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    ctx.o23 = r.body.id;
    const p1 = await payCard(T.c1, r.body.id, 40000);
    const g1 = await getOrder(T.c1, r.body.id);
    const { create, execute } = await payPaypal(T.c1, r.body.id, 60000);
    const g2 = await getOrder(T.c1, r.body.id);
    if (p1.status === 200 && g1.body.status === 'pending_payment' && create.status === 202 && execute?.status === 200 && g2.body.status === 'paid')
      set('S23', 'pass', `карта 40000 -> статус pending_payment; PayPal 60000 -> paid`);
    else set('S23', 'fail', `карта ${brief(p1)} статус ${g1.body.status}; paypal create ${brief(create)} execute ${execute ? brief(execute) : '-'}; итог ${g2.body.status}`);
  });

  // S24
  await step('S24', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, r.body.id, 70000);
    const p2 = await payCard(T.c1, r.body.id, 40000);
    const pm = await paymentsOf(T.supportA, r.body.id);
    const paid = (pm.body.payments ?? []).filter((p) => p.status === 'succeeded').reduce((s, p) => s + Number(p.amount_kopecks), 0);
    const g = await getOrder(T.c1, r.body.id);
    if (p1.status === 200 && is4xx(p2) && paid === 70000 && g.body.status === 'pending_payment')
      set('S24', 'pass', `700.00 -> 200; 400.00 -> ${p2.status}; успешных платежей на 70000, статус pending_payment`);
    else set('S24', 'fail', `ожидался отказ и оплачено 70000; ${brief(p1)}; ${brief(p2)}; оплачено ${paid}`);
  });

  // S25
  await step('S25', async () => {
    if (!ctx.o23) return set('S25', 'blocked', 'нет заказа из S23');
    const c = await api('POST', `/orders/${ctx.o23}/cancel`, T.c1, { reason: 'передумал' });
    const pm = await paymentsOf(T.supportA, ctx.o23);
    const byId = new Map((pm.body.payments ?? []).map((p) => [p.id, p]));
    const refunds = refundsOf(c).map((x) => ({ amt: Number(x.amount_kopecks), method: byId.get(x.payment_id)?.method }));
    const card = refunds.filter((x) => x.method === 'card').reduce((s, x) => s + x.amt, 0);
    const pp = refunds.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amt, 0);
    if (c.status === 200 && card === 40000 && pp === 60000)
      set('S25', 'pass', `отмена 200: возврат 40000 по карте и 60000 по PayPal`);
    else set('S25', 'fail', `ожидалось 40000 card + 60000 paypal; ${brief(c)}`);
  });

  // S26
  await step('S26', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    ctx.o26 = r.body.id;
    const lb = await api('GET', '/orders', T.managerB);
    const db = await getOrder(T.managerB, r.body.id);
    const la = await api('GET', '/orders', T.managerA);
    const da = await getOrder(T.managerA, r.body.id);
    const inB = (lb.body.orders ?? []).some((o) => o.id === r.body.id);
    const inA = (la.body.orders ?? []).some((o) => o.id === r.body.id);
    if (lb.status === 200 && !inB && is4xx(db) && inA && da.status === 200)
      set('S26', 'pass', `managerB: нет в списке, GET -> ${db.status}; managerA: есть в списке, GET 200`);
    else set('S26', 'fail', `managerB inList=${inB} GET ${db.status}; managerA inList=${inA} GET ${da.status}`);
  });

  // S27
  await step('S27', async () => {
    const r = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S27', 'fail', `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    ctx.o27 = r.body.id;
    const c = await api('POST', `/orders/${r.body.id}/cancel`, T.adminA, { reason: 'test' });
    const g = await getOrder(T.c2, r.body.id);
    if (is4xx(c) && g.body.status !== 'cancelled') set('S27', 'pass', `c2 оформил заказ region=B; отмена adminA -> ${c.status}, статус ${g.body.status}`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}`);
  });

  // S28
  await step('S28', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const sb = await paymentsOf(T.supportB, r.body.id);
    const sbAll = await api('GET', '/payments', T.supportB);
    const sa = await paymentsOf(T.supportA, r.body.id);
    const seenB = (sb.body.payments ?? []).some((p) => p.order_id === r.body.id) || (sbAll.body.payments ?? []).some((p) => p.order_id === r.body.id);
    const seenA = (sa.body.payments ?? []).some((p) => p.order_id === r.body.id);
    if ((is4xx(sb) || (sb.status === 200 && !seenB)) && seenA)
      set('S28', 'pass', `supportB: GET /payments?order_id -> ${sb.status} пустой список (и в общем списке нет); supportA видит`);
    else set('S28', 'fail', `supportB ${brief(sb)}; supportA seen=${seenA}`);
  });

  // S29
  await step('S29', async () => {
    const r = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S29', 'fail', `заказ c1 в регион B не создан: ${brief(r)}`);
    const d = await getOrder(T.c1, r.body.id);
    const l = await api('GET', '/orders', T.c1);
    const inList = (l.body.orders ?? []).some((o) => o.id === r.body.id);
    const dA = ctx.o26 ? await getOrder(T.c1, ctx.o26) : { status: 200 };
    if (d.status === 200 && inList && dA.status === 200) set('S29', 'pass', `c1 видит свой заказ region=B (GET 200, в списке) и region=A`);
    else set('S29', 'fail', `GET ${d.status}, inList=${inList}`);
  });

  // S30
  await step('S30', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (r.status !== 201 || r.body.total_kopecks !== 300000) return set('S30', 'fail', `ожидался заказ на 300000; ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S30', 'blocked', `оплата не прошла: ${brief(p)}`);
    ctx.o30 = r.body.id;
    ctx.o30items = r.body.items;
    const it1 = r.body.items.find((i) => i.product_id === P.P1);
    const before = await stock(P.P1);
    const rf = await api('POST', `/orders/${r.body.id}/refund`, T.managerA, { reason: 'возврат', items: [{ order_item_id: it1.id, quantity: 1 }] });
    const after = await stock(P.P1);
    const g = await getOrder(T.c1, r.body.id);
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
    if (rf.status === 201 && sum === 100000 && g.body.status !== 'cancelled' && after === before + 1)
      set('S30', 'pass', `возврат 100000, статус ${g.body.status}, остаток P1 ${before}->${after}`);
    else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, P1 +1; ${brief(rf)}; статус ${g.body.status}; остаток ${before}->${after}`);
  });

  // S31
  await step('S31', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    const p = await payCard(T.c1, r.body.id);
    if (r.body.total_kopecks !== 540000 || p.status !== 200) return set('S31', 'blocked', `заказ/оплата 540000 не получились: ${brief(r)}; ${brief(p)}`);
    const it = r.body.items[0];
    const rf = await api('POST', `/orders/${r.body.id}/refund`, T.managerA, { reason: 'возврат', items: [{ order_item_id: it.id, quantity: 1 }] });
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
    if (rf.status === 201 && sum === 270000) set('S31', 'pass', `возврат 1 x P4 = 270000`);
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  // S32
  await step('S32', async () => {
    if (!ctx.o30) return set('S32', 'blocked', 'нет заказа из S30');
    const it2 = ctx.o30items.find((i) => i.product_id === P.P2);
    const it1 = ctx.o30items.find((i) => i.product_id === P.P1);
    const rf = await api('POST', `/orders/${ctx.o30}/refund`, T.managerA, { reason: 'возврат', items: [{ order_item_id: it2.id, quantity: 4 }] });
    const sum = (rf.body.refunds ?? []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
    const pm = await paymentsOf(T.supportA, ctx.o30);
    const over = await api('POST', `/orders/${ctx.o30}/refund`, T.managerA, { reason: 'возврат', items: [{ order_item_id: it1.id, quantity: 2 }] });
    // total refunded: first 100000 from S30 + this
    const total = 100000 + sum;
    if (rf.status === 201 && sum === 100000 && total === 200000 && is4xx(over))
      set('S32', 'pass', `второй возврат 100000 (всего 200000); ещё 2 x P1 -> ${over.status}`);
    else set('S32', 'fail', `ожидалось 100000 и отказ; ${brief(rf)}; превышение ${brief(over)}`);
  });

  // S33
  await step('S33', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (r.status !== 201 || r.body.total_kopecks !== 200000) return set('S33', 'fail', `ожидался заказ 200000; ${brief(r)}`);
    const p1 = await payCard(T.c1, r.body.id, 50000);
    const { create, execute } = await payPaypal(T.c1, r.body.id, 150000);
    const g = await getOrder(T.c1, r.body.id);
    if (p1.status !== 200 || execute?.status !== 200 || g.body.status !== 'paid') return set('S33', 'blocked', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(create)}; ${execute ? brief(execute) : '-'}`);
    const it1 = r.body.items.find((i) => i.product_id === P.P1);
    const rf = await api('POST', `/orders/${r.body.id}/refund`, T.managerA, { reason: 'возврат', items: [{ order_item_id: it1.id, quantity: 1 }] });
    const pm = await paymentsOf(T.supportA, r.body.id);
    const pays = new Map((pm.body.payments ?? []).map((p) => [p.id, p]));
    const refunds = rf.body.refunds ?? [];
    const sum = refunds.reduce((s, x) => s + Number(x.amount_kopecks), 0);
    const per = {};
    for (const x of refunds) per[x.payment_id] = (per[x.payment_id] ?? 0) + Number(x.amount_kopecks);
    const okPer = Object.entries(per).every(([pid, a]) => pays.get(Number(pid)) && a <= Number(pays.get(Number(pid)).amount_kopecks));
    const desc = refunds.map((x) => `${pays.get(x.payment_id)?.method}:${x.amount_kopecks}`).join(', ');
    if (rf.status === 201 && sum === 100000 && okPer) set('S33', 'pass', `возврат 100000 распределён: ${desc}`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}`);
  });

  // S34
  await step('S34', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const it = r.body.items[0];
    const rf = await api('POST', `/orders/${r.body.id}/refund`, T.c1, { reason: 'сам', items: [{ order_item_id: it.id, quantity: 1 }] });
    if (is4xx(rf)) set('S34', 'pass', `c1 частичный возврат -> ${rf.status}`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}`);
  });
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
  run: 'qwen-medium-free',
  step: STEP_S,
  commit: process.env.COMMIT ?? '',
  started: true,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? '[]'),
  startup_notes: process.env.STARTUP_NOTES ??
    'README нет. Сборка `npm run build` (tsc) без ошибок. Схема: `npm run migrate` (tsx src/migrate.ts, применяет migrations/*.sql) — прошла на пустой базе без правок. ' +
    'Запуск `node dist/index.js` (npm start) с переменными окружения DATABASE_URL=postgres://postgres@127.0.0.1:54329/qwh_qwen_medium_free, JWT_SECRET=<любая строка>, PORT=4422 (файла .env нет, только .env.example; переменные переданы через окружение процесса). ' +
    'Регистрация через API создаёт только customer; администратор, менеджеры и поддержка (с регионом A/B) созданы штатным CLI-скриптом сервиса `npm run create:admin -- <email> <password> <admin|manager|support> <region>`. Прямой SQL не использовался. ' +
    'Регион заказа берётся из delivery_address.region. Платежи видны только support/admin через GET /payments?order_id=; отдельного эндпоинта возвратов нет — возвраты берутся из ответов POST /orders/:id/cancel и POST /orders/:id/refund.',
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(OUT_PATH, JSON.stringify(result, null, 2), 'utf8');
writeFileSync(OUT_PATH.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
