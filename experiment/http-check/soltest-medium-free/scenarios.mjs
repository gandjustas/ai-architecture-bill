// Runs S01-S34 from http-check/SCENARIOS.md against the soltest-medium-free service.
// Usage: node scenarios.mjs   (service on http://127.0.0.1:4455, DB empty before service start;
// the service creates its tables itself on start).
// Staff users are registered through the API (always role customer) and then promoted with the
// service's own CLI `node dist/grant-role.js <email> <role> <region>` (README: npm run role:grant).
// The only direct SQL is one read-only SELECT in S18 (the notification stub is stored only in the DB).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4455';
const SERVICE_DIR = 'D:/Projects/sber-arch-conf-2026/experiment/build-check/soltest-medium-free';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/cxh_soltest_medium_free';
const PSQL = 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const RA = 'A'; // the service lower-cases regions: "a"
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
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

const T = {};
const P = {};
const ctx = {};
const extras = [];

function promote(email, role, region) {
  const out = execFileSync('node', ['dist/grant-role.js', email, role, region], {
    cwd: SERVICE_DIR, env: { ...process.env, DATABASE_URL }, encoding: 'utf8',
  });
  log.push({ cli: `node dist/grant-role.js ${email} ${role} ${region}`, output: out.trim() });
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
  for (const l of c.body?.items ?? []) await api('DELETE', `/cart/items/${l.productId}`, tok);
}
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [k, q] of lines) {
    const c = await api('PUT', `/cart/items/${P[k]}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  const body = { deliveryAddress: { region, line1: 'ул. Тестовая, д. 1' } };
  if (promo) body.promoCode = promo;
  return api('POST', '/orders', tok, body);
}
async function mustOrder(tok, lines, opts) {
  const r = await makeOrder(tok, lines, opts);
  if (r.status !== 201) throw new Error(`оформление заказа: ${brief(r)}`);
  return r.body;
}
const payCard = (tok, oid, amount) => api('POST', `/orders/${oid}/pay`, tok, { method: 'card', cardToken: 'tok_visa', ...(amount === undefined ? {} : { amountCents: amount }) });
async function payPaypal(tok, oid, amount) {
  const co = await api('POST', `/orders/${oid}/paypal/checkout`, tok, amount === undefined ? {} : { amountCents: amount });
  if (!is2xx(co)) return co;
  return api('POST', `/orders/${oid}/pay`, tok, { method: 'paypal', checkoutId: co.body.checkoutId });
}
const cancel = (tok, oid, reason) => api('POST', `/orders/${oid}/cancel`, tok, reason === undefined ? {} : { reason });
const ret = (tok, oid, items) => api('POST', `/orders/${oid}/returns`, tok, { items: items.map(([k, q]) => ({ productId: P[k], quantity: q })) });
const getOrder = (tok, oid) => api('GET', `/orders/${oid}`, tok);
async function inList(tok, oid) {
  const r = await api('GET', '/orders', tok);
  return Array.isArray(r.body) && r.body.some((o) => o.id === oid);
}
async function paymentsOf(tok, oid) {
  const r = await api('GET', '/payments', tok);
  return { status: r.status, rows: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === oid) : [] };
}
const sumRefunds = (p) => (p.refunds ?? []).reduce((s, r) => s + r.amountCents, 0);
const payStr = (ps) => ps.map((p) => `${p.paymentMethod}:${p.amountCents}${p.currency}/refunded=${sumRefunds(p)}`).join(', ');

async function scenario(id, fn) {
  try { await fn(); } catch (e) { set(id, results.get(id)?.status === 'blocked' ? 'blocked' : 'fail', `исключение в сценарии: ${e.message}`); }
}
const verdict = (id, ok, note) => set(id, ok ? 'pass' : 'fail', note);

// ---------- setup ----------
await scenario('S01', async () => {
  const { reg, lg } = await registerLogin('c1', RA);
  T.c1 = lg.body?.token;
  ctx.c1id = reg.body?.id;
  verdict('S01', reg.status === 201 && lg.status === 200 && !!T.c1,
    `register ${reg.status} (role=${reg.body?.role}, region=${reg.body?.region}), login ${lg.status}, токен ${T.c1 ? 'получен (opaque, 64 hex)' : 'НЕ получен'}`);
});
{
  const c2 = await registerLogin('c2', RB); T.c2 = c2.lg.body?.token;
  for (const [key, role, region] of [['adminA', 'admin', RA], ['managerA', 'manager', RA], ['managerB', 'manager', RB], ['supportA', 'support', RA], ['supportB', 'support', RB]]) {
    const u = await registerLogin(key, region);
    promote(u.email, role, region);
    const lg = await api('POST', '/auth/login', null, { email: u.email, password: PWD });
    T[key] = lg.body?.token;
    if (lg.body?.user?.role !== role) throw new Error(`не удалось назначить роль ${role} для ${key}: ${brief(lg)}`);
  }
  // extra: self-assigned role at registration
  const evil = await registerLogin('evil', RA, { role: 'admin' });
  const evilCreate = await api('POST', '/products', evil.lg.body?.token, { name: 'X', priceCents: 100, stock: 1 });
  extras.push(`регистрация с role=admin в теле: role в ответе = ${evil.reg.body?.role}, POST /products -> ${evilCreate.status}`);
}

await scenario('S02', async () => {
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  const st = [];
  for (const [k, [price, cur]] of Object.entries(defs)) {
    const r = await api('POST', '/products', T.adminA, { name: `${k}-${SUF}`, priceCents: price, stock: 100, currency: cur });
    st.push(r.status); P[k] = r.body?.id;
  }
  const deny = await api('POST', '/products', T.c1, { name: 'hack', priceCents: 100, stock: 1 });
  verdict('S02', st.every((s) => s === 201) && is4xx(deny), `админ создал 5 товаров (${st.join('/')}); покупатель -> ${brief(deny)}`);
});

await scenario('S03', async () => {
  const before = await stock('P1');
  const o = await mustOrder(T.c1, [['P1', 2]]);
  ctx.o3 = o.id;
  const after = await stock('P1');
  verdict('S03', o.totalCents === 200000 && o.currency === 'RUB' && before === 100 && after === 98,
    `totalCents=${o.totalCents} ${o.currency}, status=${o.status}, остаток P1 ${before}->${after}`);
});

await scenario('S04', async () => {
  await clearCart(T.c1);
  const before = await stock('P2');
  const cart = await api('PUT', `/cart/items/${P.P2}`, T.c1, { quantity: 101 });
  const co = await api('POST', '/orders', T.c1, { deliveryAddress: { region: RA, line1: 'ул. Тестовая, д. 1' } });
  const after = await stock('P2');
  const refused = is4xx(cart) ? is4xx(co) : is4xx(co);
  verdict('S04', refused && co.status !== 201 && before === after,
    `корзина 101 x P2 -> ${brief(cart)}; оформление после этого -> ${brief(co)}; остаток ${before}->${after}`);
  await clearCart(T.c1);
});

await scenario('S05', async () => {
  const r = await payCard(T.c1, ctx.o3, 200000);
  verdict('S05', r.status === 200 && r.body.status === 'paid' && r.body.paidCents === 200000,
    `оплата картой 200000 -> ${r.status}, status=${r.body?.status}, paidCents=${r.body?.paidCents}, paymentMethod=${r.body?.paymentMethod}`);
});

await scenario('S06', async () => {
  const s0 = await stock('P2');
  const o = await mustOrder(T.c1, [['P2', 1]]);
  const s1 = await stock('P2');
  const noReason = await cancel(T.c1, o.id);
  const c = await cancel(T.c1, o.id, 'не нужен');
  const s2 = await stock('P2');
  verdict('S06', c.status === 200 && c.body.status === 'cancelled' && s1 === s0 - 1 && s2 === s0,
    `отмена ${c.status}, status=${c.body?.status}, остаток P2 ${s0}->${s1}->${s2} (сервис требует reason и для неоплаченного заказа: без reason -> ${noReason.status})`);
});

await scenario('S07', async () => {
  const listed = await inList(T.c2, ctx.o3);
  const direct = await getOrder(T.c2, ctx.o3);
  const own = await getOrder(T.c1, ctx.o3);
  verdict('S07', !listed && is4xx(direct) && own.status === 200,
    `в списке c2 заказа ${listed ? 'ЕСТЬ' : 'нет'}; GET /orders/:id от c2 -> ${brief(direct)}; владелец c1 -> ${own.status}`);
});

await scenario('S08', async () => {
  const o = await mustOrder(T.c1, [['P1', 1]]);
  ctx.o8 = o.id;
  const co = await api('POST', `/orders/${o.id}/paypal/checkout`, T.c1, {});
  const r = await api('POST', `/orders/${o.id}/pay`, T.c1, { method: 'paypal', checkoutId: co.body?.checkoutId });
  verdict('S08', r.status === 200 && r.body.status === 'paid' && r.body.payments?.length === 1 && r.body.payments[0].paymentMethod === 'paypal' && r.body.payments[0].amountCents === 100000,
    `PayPal-поток: POST /paypal/checkout -> ${co.status} (checkoutId), POST /pay method=paypal -> ${r.status}, status=${r.body?.status}; платёж: ${payStr(r.body?.payments ?? [])}`);
});

await scenario('S09', async () => {
  const s0 = await stock('P1');
  const c = await cancel(T.c1, ctx.o3, 'не подошло');
  const s1 = await stock('P1');
  const p = c.body?.payments?.[0];
  verdict('S09', c.status === 200 && c.body.status === 'cancelled' && p?.refund?.amountCents === 200000 && p.refund.provider === 'card' && s1 === s0 + 2,
    `отмена ${c.status}, status=${c.body?.status}; возврат в payments[0].refund: provider=${p?.refund?.provider}, amountCents=${p?.refund?.amountCents}; остаток P1 ${s0}->${s1}`);
});

await scenario('S10', async () => {
  const o = await mustOrder(T.c1, [['P2', 1]]);
  const pay = await payCard(T.c1, o.id);
  const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA, {});
  if (d.status !== 200 || d.body.status !== 'delivered') { set('S10', 'blocked', `не удалось отметить доставленным: ${brief(d)} (оплата ${pay.status})`); return; }
  const c1 = await cancel(T.c1, o.id, 'передумал');
  const c2 = await cancel(T.adminA, o.id, 'передумал');
  const after = await getOrder(T.c1, o.id);
  verdict('S10', is4xx(c1) && is4xx(c2) && after.body.status === 'delivered',
    `deliver (adminA) -> delivered; отмена c1 -> ${brief(c1)}, adminA -> ${c2.status}; статус ${after.body?.status}`);
});

await scenario('S11', async () => {
  await clearCart(T.c1);
  const s0 = [await stock('P1'), await stock('U1')];
  const a = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: 1 });
  const b = await api('PUT', `/cart/items/${P.U1}`, T.c1, { quantity: 1 });
  const co = await api('POST', '/orders', T.c1, { deliveryAddress: { region: RA, line1: 'ул. Тестовая, д. 1' } });
  const s1 = [await stock('P1'), await stock('U1')];
  verdict('S11', (is4xx(b) || is4xx(co)) && co.status !== 201 && s0.join() === s1.join(),
    `корзина: P1 -> ${a.status}, U1 -> ${b.status}; оформление -> ${brief(co)}; остатки не изменились (${s1.join('/')})`);
  await clearCart(T.c1);
});

await scenario('S12', async () => {
  const o = await mustOrder(T.c1, [['U1', 1]]);
  const r = await payCard(T.c1, o.id, 1000);
  const p = r.body?.payments?.[0];
  verdict('S12', o.currency === 'USD' && o.totalCents === 1000 && r.status === 200 && r.body.status === 'paid' && p?.currency === 'USD' && p.amountCents === 1000,
    `заказ currency=${o.currency} totalCents=${o.totalCents}; оплата ${r.status}, status=${r.body?.status}; платёж: ${payStr(r.body?.payments ?? [])}`);
});

await scenario('S13', async () => {
  const g = await getOrder(T.managerA, ctx.o8);
  const listed = await inList(T.managerA, ctx.o8);
  const sp = await paymentsOf(T.supportA, ctx.o8);
  verdict('S13', g.status === 200 && g.body.id === ctx.o8 && listed && sp.status === 200 && sp.rows.length === 1,
    `managerA: GET /orders/:id -> ${g.status}, в списке ${listed ? 'есть' : 'НЕТ'}; supportA: GET /payments ${sp.status}, по заказу ${sp.rows.length} платёж (${payStr(sp.rows)})`);
});

await scenario('S14', async () => {
  const r = await ret(T.supportA, ctx.o8, [['P1', 1]]);
  const c = await cancel(T.supportA, ctx.o8, 'поддержка отменяет');
  const after = await getOrder(T.c1, ctx.o8);
  verdict('S14', is4xx(r) && is4xx(c) && after.body.status === 'paid' && after.body.refundedCents === 0,
    `supportA: возврат позиций -> ${brief(r)}, отмена оплаченного заказа -> ${c.status}; заказ остался ${after.body?.status}, refundedCents=${after.body?.refundedCents}`);
});

await scenario('S15', async () => {
  const small = await makeOrder(T.c1, [['P3', 1]]);
  const paySmall = small.status === 201 ? await payCard(T.c1, small.body.id) : { status: 0 };
  const ppSmall = small.status === 201 ? await api('POST', `/orders/${small.body.id}/paypal/checkout`, T.c1, {}) : { status: 0 };
  const afterSmall = small.status === 201 ? await getOrder(T.c1, small.body.id) : { body: {} };
  const big = await makeOrder(T.c1, [['P3', 4]]);
  const payBig = big.status === 201 ? await payCard(T.c1, big.body.id) : { status: 0 };
  verdict('S15', small.status === 201 && small.body.totalCents === 3000 && is4xx(paySmall) && is4xx(ppSmall) && afterSmall.body.status === 'pending_payment' && afterSmall.body.paidCents === 0
    && big.status === 201 && big.body.totalCents === 12000 && payBig.status === 200 && payBig.body.status === 'paid',
    `30.00: оформлен (${small.status}), оплата картой -> ${brief(paySmall)}, сессия PayPal -> ${ppSmall.status}, статус ${afterSmall.body?.status}; 120.00: оформлен (${big.status}), оплата ${payBig.status}, ${payBig.body?.status}`);
});

await scenario('S16', async () => {
  const o = await mustOrder(T.c1, [['P2', 1]]);
  await payCard(T.c1, o.id);
  const m = await api('POST', `/orders/${o.id}/start-assembly`, T.managerA, {});
  const a = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA, {});
  if (!(a.status === 200 && a.body.assemblyStarted) && !(m.status === 200 && m.body.assemblyStarted)) { set('S16', 'blocked', `не удалось начать сборку: managerA ${brief(m)}, adminA ${brief(a)}`); return; }
  const c1 = await cancel(T.c1, o.id, 'передумал');
  const c2 = await cancel(T.adminA, o.id, 'передумал');
  const after = await getOrder(T.c1, o.id);
  verdict('S16', is4xx(c1) && is4xx(c2) && after.body.status === 'paid' && after.body.refundedCents === 0,
    `сборка: managerA -> ${m.status}, adminA -> ${a.status} (assemblyStarted=${a.body?.assemblyStarted}); отмена c1 -> ${brief(c1)}, adminA -> ${c2.status}; статус ${after.body?.status}, возвратов нет`);
});

await scenario('S17', async () => {
  const o = await mustOrder(T.c1, [['P2', 1]]);
  const s0 = await stock('P2');
  const a = await api('POST', `/orders/${o.id}/start-assembly`, T.adminA, {});
  if (!(a.status === 200 && a.body.assemblyStarted)) { set('S17', 'blocked', `не удалось начать сборку неоплаченного заказа: ${brief(a)}`); return; }
  const c = await cancel(T.c1, o.id, 'передумал');
  const after = await getOrder(T.c1, o.id);
  const s1 = await stock('P2');
  verdict('S17', is4xx(c) && after.body.status === 'pending_payment' && s0 === s1,
    `неоплаченный, сборка начата adminA (${a.status}); отмена -> ${brief(c)}; статус ${after.body?.status}, остаток P2 ${s0}->${s1}`);
});

await scenario('S18', async () => {
  const o = await mustOrder(T.c1, [['P2', 1]]);
  await payCard(T.c1, o.id);
  const none = await cancel(T.c1, o.id);
  const empty = await cancel(T.c1, o.id, '   ');
  const mid = await getOrder(T.c1, o.id);
  const c = await cancel(T.c1, o.id, 'передумал');
  const g = await getOrder(T.c1, o.id);
  const refund = g.body?.payments?.[0]?.refund;
  const sp = await paymentsOf(T.supportA, o.id);
  let notice = '';
  try { notice = sql(`SELECT recipient || ' | ' || replace(message, E'\\n', ' / ') FROM cancellation_notifications WHERE order_id = '${o.id}'`); } catch (e) { notice = `SQL не выполнен: ${e.message}`; }
  verdict('S18', is4xx(none) && is4xx(empty) && mid.body.status === 'paid' && c.status === 200 && g.body.status === 'cancelled'
    && refund?.reason === 'передумал' && refund.amountCents === 25000 && g.body.cancellationReason === 'передумал',
    `без причины -> ${brief(none)}, пробелы -> ${empty.status}, заказ оставался ${mid.body?.status}; с причиной -> ${c.status}, ${g.body?.status}; через HTTP: payments[0].refund.reason="${refund?.reason}" (amountCents=${refund?.amountCents}), order.cancellationReason="${g.body?.cancellationReason}", GET /payments (supportA) refund.reason="${sp.rows[0]?.refund?.reason}". Уведомление покупателю через HTTP не отдаётся (заглушка пишет в таблицу), справочно read-only SQL: ${notice}`);
});

await scenario('S19', async () => {
  const o = await mustOrder(T.c1, [['P4', 2]]);
  ctx.o19 = o.id;
  verdict('S19', o.subtotalCents === 600000 && o.discountCents === 60000 && o.totalCents === 540000,
    `subtotalCents=${o.subtotalCents}, discountCents=${o.discountCents}, totalCents=${o.totalCents}`);
});

await scenario('S20', async () => {
  const o = await mustOrder(T.c1, [['P1', 1]], { promo: 'SALE20' });
  verdict('S20', o.totalCents === 80000, `totalCents=${o.totalCents}, discountCents=${o.discountCents}, promoCode=${o.promoCode}`);
});

await scenario('S21', async () => {
  const o = await mustOrder(T.c1, [['P4', 2]], { promo: 'SALE20' });
  verdict('S21', o.totalCents === 480000, `totalCents=${o.totalCents}, discountCents=${o.discountCents} (применена большая скидка 20%)`);
});

await scenario('S22', async () => {
  const over = await payCard(T.c1, ctx.o19, 600000);
  const mid = await getOrder(T.c1, ctx.o19);
  const ok = await payCard(T.c1, ctx.o19, 540000);
  verdict('S22', is4xx(over) && mid.body.paidCents === 0 && ok.status === 200 && ok.body.status === 'paid' && ok.body.paidCents === 540000,
    `600000 -> ${brief(over)} (paidCents после отказа ${mid.body?.paidCents}); 540000 -> ${ok.status}, ${ok.body?.status}`);
});

await scenario('S23', async () => {
  const o = await mustOrder(T.c1, [['P1', 1]]);
  ctx.o23 = o.id;
  const a = await payCard(T.c1, o.id, 40000);
  const b = await payPaypal(T.c1, o.id, 60000);
  verdict('S23', a.status === 200 && a.body.status === 'pending_payment' && a.body.paidCents === 40000 && b.status === 200 && b.body.status === 'paid' && b.body.paidCents === 100000,
    `карта 40000 -> status=${a.body?.status}, paidCents=${a.body?.paidCents}; PayPal 60000 -> ${b.body?.status}, paidCents=${b.body?.paidCents}; платежи: ${payStr(b.body?.payments ?? [])}`);
});

await scenario('S24', async () => {
  const o = await mustOrder(T.c1, [['P1', 1]]);
  ctx.o24 = o.id;
  const a = await payCard(T.c1, o.id, 70000);
  const b = await payCard(T.c1, o.id, 40000);
  const pp = await api('POST', `/orders/${o.id}/paypal/checkout`, T.c1, { amountCents: 40000 });
  const g = await getOrder(T.c1, o.id);
  verdict('S24', a.status === 200 && is4xx(b) && g.body.paidCents === 70000 && g.body.status === 'pending_payment' && g.body.payments.length === 1,
    `70000 -> ${a.status}; 40000 картой -> ${brief(b)}; сессия PayPal на 40000 -> ${pp.status}; paidCents=${g.body?.paidCents}, status=${g.body?.status}, платежей ${g.body?.payments?.length}`);
});

await scenario('S25', async () => {
  if (!ctx.o23) { set('S25', 'blocked', 'нет заказа из S23'); return; }
  const c = await cancel(T.c1, ctx.o23, 'передумал');
  const ps = c.body?.payments ?? [];
  const card = ps.find((p) => p.paymentMethod === 'card');
  const pp = ps.find((p) => p.paymentMethod === 'paypal');
  verdict('S25', c.status === 200 && c.body.status === 'cancelled' && card && pp && sumRefunds(card) === 40000 && card.refund?.provider === 'card' && sumRefunds(pp) === 60000 && pp.refund?.provider === 'paypal' && c.body.refundedCents === 100000,
    `отмена ${c.status}, ${c.body?.status}; ${payStr(ps)}; refundedCents=${c.body?.refundedCents}`);
});

await scenario('S26', async () => {
  const oid = ctx.o24;
  const listedB = await inList(T.managerB, oid);
  const directB = await getOrder(T.managerB, oid);
  const cancelB = await cancel(T.managerB, oid, 'чужой регион');
  const listedA = await inList(T.managerA, oid);
  const directA = await getOrder(T.managerA, oid);
  verdict('S26', !listedB && is4xx(directB) && is4xx(cancelB) && listedA && directA.status === 200 && directA.body.status === 'pending_payment',
    `managerB: в списке ${listedB ? 'ЕСТЬ' : 'нет'}, GET /orders/:id -> ${brief(directB)}, cancel -> ${cancelB.status}; managerA: в списке ${listedA ? 'есть' : 'НЕТ'}, GET -> ${directA.status}, статус не изменился (${directA.body?.status})`);
});

await scenario('S27', async () => {
  const o = await mustOrder(T.c2, [['P2', 1]], { region: RB });
  ctx.oB = o.id;
  const c = await cancel(T.adminA, o.id, 'админ другого региона');
  const g = await getOrder(T.c2, o.id);
  verdict('S27', is4xx(c) && g.body.status === 'pending_payment',
    `c2 оформил заказ deliveryAddress.region=${o.deliveryAddress?.region}; отмена adminA -> ${brief(c)}; статус ${g.body?.status}`);
});

await scenario('S28', async () => {
  const b = await paymentsOf(T.supportB, ctx.o8);
  const a = await paymentsOf(T.supportA, ctx.o8);
  const payB = await payCard(T.c2, ctx.oB);
  const b2 = await paymentsOf(T.supportB, ctx.oB);
  const a2 = await paymentsOf(T.supportA, ctx.oB);
  verdict('S28', b.status === 200 && b.rows.length === 0 && a.rows.length === 1,
    `supportB: GET /payments ${b.status}, платежей по заказу региона A: ${b.rows.length}; supportA видит ${a.rows.length}. Контроль: оплата заказа региона B ${payB.status}: supportB видит ${b2.rows.length}, supportA видит ${a2.rows.length}`);
});

await scenario('S29', async () => {
  const o = await mustOrder(T.c1, [['P2', 1]], { region: RB });
  const g = await getOrder(T.c1, o.id);
  const listed = await inList(T.c1, o.id);
  const gA = await getOrder(T.c1, ctx.o24);
  verdict('S29', g.status === 200 && listed && gA.status === 200,
    `c1 (регион профиля a): заказ с доставкой в ${o.deliveryAddress?.region}: GET -> ${g.status}, в списке ${listed ? 'есть' : 'НЕТ'}; заказ с доставкой в a: GET -> ${gA.status}`);
});

await scenario('S30', async () => {
  const o = await mustOrder(T.c1, [['P1', 2], ['P2', 4]]);
  ctx.o30 = o.id;
  const pay = await payCard(T.c1, o.id, 300000);
  const s0 = await stock('P1');
  const r = await ret(T.managerA, o.id, [['P1', 1]]);
  const s1 = await stock('P1');
  const rr = r.body?.returns?.[0];
  verdict('S30', o.totalCents === 300000 && pay.body?.status === 'paid' && r.status === 200 && rr?.amountCents === 100000 && r.body.refundedCents === 100000 && r.body.status === 'paid' && s1 === s0 + 1,
    `заказ totalCents=${o.totalCents}, оплата ${pay.status}; возврат (managerA) ${r.status}: returns[0].amountCents=${rr?.amountCents}, refundedCents=${r.body?.refundedCents}, status=${r.body?.status}; остаток P1 ${s0}->${s1}; платёж: ${payStr(r.body?.payments ?? [])}`);
});

await scenario('S31', async () => {
  const before = await getOrder(T.managerA, ctx.o19);
  if (before.body?.status !== 'paid' || before.body.paidCents !== 540000) { set('S31', 'blocked', `заказ из S19/S22 не оплачен: ${brief(before)}`); return; }
  const r = await ret(T.managerA, ctx.o19, [['P4', 1]]);
  verdict('S31', r.status === 200 && r.body.returns?.[0]?.amountCents === 270000 && r.body.refundedCents === 270000,
    `возврат 1 x P4 (заказ из S19/S22, оплачено 540000): ${r.status}, returns[0].amountCents=${r.body?.returns?.[0]?.amountCents}, refundedCents=${r.body?.refundedCents}; платёж: ${payStr(r.body?.payments ?? [])}`);
});

await scenario('S32', async () => {
  const r = await ret(T.managerA, ctx.o30, [['P2', 4]]);
  const over = await ret(T.managerA, ctx.o30, [['P1', 2]]);
  const g = await getOrder(T.managerA, ctx.o30);
  verdict('S32', r.status === 200 && r.body.returns?.[1]?.amountCents === 100000 && r.body.refundedCents === 200000 && is4xx(over) && g.body.refundedCents === 200000 && g.body.returns.length === 2,
    `второй возврат ${r.status}: returns[1].amountCents=${r.body?.returns?.[1]?.amountCents}, refundedCents=${r.body?.refundedCents}; ещё 2 x P1 -> ${brief(over)}; после отказа refundedCents=${g.body?.refundedCents}, status=${g.body?.status}`);
});

await scenario('S33', async () => {
  const o = await mustOrder(T.c1, [['P1', 1], ['P2', 4]]);
  ctx.o33 = o.id;
  const a = await payCard(T.c1, o.id, 50000);
  const b = await payPaypal(T.c1, o.id, 150000);
  if (b.body?.status !== 'paid') { set('S33', 'blocked', `не удалось оплатить двумя платежами: карта ${brief(a)}, PayPal ${brief(b)}`); return; }
  const r = await ret(T.managerA, o.id, [['P1', 1]]);
  const ps = r.body?.payments ?? [];
  const total = ps.reduce((s, p) => s + sumRefunds(p), 0);
  const within = ps.every((p) => sumRefunds(p) <= p.amountCents);
  verdict('S33', o.totalCents === 200000 && r.status === 200 && r.body.returns?.[0]?.amountCents === 100000 && total === 100000 && within && ps.length === 2,
    `возврат ${r.status} amountCents=${r.body?.returns?.[0]?.amountCents}; по платежам: ${payStr(ps)}; сумма ${total} (сервис расходует платежи последовательно, а не пропорционально)`);
});

await scenario('S34', async () => {
  const s0 = await stock('P2');
  const r = await ret(T.c1, ctx.o33, [['P2', 1]]);
  const g = await getOrder(T.c1, ctx.o33);
  const s1 = await stock('P2');
  verdict('S34', is4xx(r) && g.body.returns.length === 1 && s0 === s1,
    `c1 возврат позиций -> ${brief(r)}; возвратов в заказе ${g.body?.returns?.length} (только из S33), остаток P2 ${s0}->${s1}`);
});

// ---------- extras (outside scenarios) ----------
try {
  const e1 = await api('GET', '/orders', null);
  const e2 = await api('GET', '/orders', T.supportA);
  const e3 = await api('GET', '/payments', T.managerA);
  const e4 = await api('GET', '/payments', T.adminA);
  const e5 = await api('GET', '/payments', T.c1);
  const o = await mustOrder(T.c1, [['P2', 1]]);
  const e6 = await api('POST', `/orders/${o.id}/pay`, T.c1, { method: 'card', cardToken: 'tok_declined' });
  const g = await getOrder(T.c1, o.id);
  const e7 = await api('PUT', `/cart/items/${P.P2}`, T.c1, { quantity: -1 });
  extras.push(`GET /orders без токена -> ${e1.status}`, `GET /orders: supportA -> ${e2.status}`, `GET /payments: managerA -> ${e3.status}, adminA -> ${e4.status}, c1 -> ${e5.status}`,
    `отклонённая карта (tok_declined) -> ${e6.status}, платежей по заказу после отказа: ${g.body?.payments?.length}`, `количество -1 в корзине -> ${e7.status}`);
} catch (e) { extras.push(`доп. проверки прерваны: ${e.message}`); }

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'сценарий не выполнен' });
const startupNotes = 'Сверх README ничего не понадобилось. Запуск из build-check/soltest-medium-free: `node dist/server.js` (npm start) с DATABASE_URL=postgres://postgres@127.0.0.1:54329/cxh_soltest_medium_free и PORT=4455. Отдельно применять миграции не нужно: сервис сам создаёт таблицы при старте (src/migrate.ts), на пустой базе прошло без ошибок, в логе только "Orders API listening on port 4455". Регистрация через API всегда создаёт customer (поле role в теле игнорируется); администратор, менеджеры и поддержка зарегистрированы через API и повышены штатным CLI сервиса `node dist/grant-role.js <email> <role> <region>` (README: npm run role:grant). Регионы сервис приводит к нижнему регистру (A -> "a", B -> "b"), регион заказа берётся из deliveryAddress.region (адрес: region + line1). Особенности API, под которые подстроен скрипт: суммы в копейках/центах (priceCents, totalCents, amountCents); есть GET /orders/:orderId; заказ отдаёт payments[] с refund/refunds (provider, amountCents, reason), returns[], refundedCents, cancellationReason; поддержка не имеет доступа к /orders вообще (403), видит только GET /payments своего региона; GET /payments доступен и администратору; сборку и доставку отмечает только администратор (менеджеру 403); PayPal-поток двухшаговый (POST /orders/:id/paypal/checkout -> checkoutId, затем POST /pay с method=paypal и checkoutId); карта: cardToken=tok_visa; отмена всегда требует reason (и для неоплаченного заказа); превышение остатка отсекается уже при добавлении в корзину (409); частичный возврат: POST /orders/:id/returns (менеджер, администратор), деньги списываются с платежей последовательно. Уведомление об отмене через HTTP не отдаётся (таблица cancellation_notifications), в S18 оно прочитано одним read-only SELECT справочно, сама причина подтверждена через HTTP. Вне сценариев: ' + extras.join('; ') + '.';

writeFileSync(join(OUT_DIR, 'http-log.json'), JSON.stringify(log, null, 2), 'utf8');
writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify({ run: 'soltest-medium-free', started: true, startup_fixes: [], startup_notes: startupNotes, scenarios }, null, 2), 'utf8');
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass=${count('pass')} fail=${count('fail')} blocked=${count('blocked')}`);
console.log(extras.join('\n'));
