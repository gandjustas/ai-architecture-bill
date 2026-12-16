// Runs S01-S34 (http-check/SCENARIOS.md) against one step commit of sol-medium-hex.
// Based on http-check/sol-medium-hex/scenarios.mjs; calls are adapted to the API of the given step.
// Env: STEP (00..10), BASE_URL, DATABASE_URL, SERVICE_DIR (unpacked+built copy), OUT (result json), COMMIT, STARTUP_NOTES
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const STEP_S = process.env.STEP;
const STEP = Number(STEP_S);
const BASE = process.env.BASE_URL;
const SERVICE_DIR = process.env.SERVICE_DIR;
const DATABASE_URL = process.env.DATABASE_URL;
const OUT = process.env.OUT;
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const RA = 'A';
const RB = 'B';
const PWD = 'Passw0rd!x';
const SUF = Date.now().toString(36);

// what the API of this step has
const HAS = {
  method: STEP >= 1,        // pay body has "method", PayPal
  refund: STEP >= 2,        // cancel of paid order, deliver, notifications
  currency: STEP >= 3,      // priceMinor/currency, totalMinor
  staff: STEP >= 4,         // manager/support, GET /payments
  reason: STEP >= 6,        // cancel reason, start-assembly
  promo: STEP >= 7,
  parts: STEP >= 8,         // amountMinor in pay, paidMinor
  regions: STEP >= 9,
  returns: STEP >= 10,      // POST /orders/:id/returns, refundedMinor
};

const results = new Map();
const log = [];
function set(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status} ${note}`);
}
async function api(method, path, token, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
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
const brief = (r) => `${r.status} ${JSON.stringify(r.body?.error?.message ?? r.body).slice(0, 160)}`;
const total = (o) => o?.totalMinor ?? o?.totalKopecks;

const T = {};
const P = {};
const ctx = {};
const extras = [];

function createStaff(key, role, region) {
  const email = `${key.toLowerCase()}-${SUF}@test.local`;
  let args; let env;
  if (!HAS.staff) { args = ['dist/create-admin.js', email]; env = { ADMIN_PASSWORD: PWD }; }
  else if (!HAS.regions) { args = ['dist/create-staff.js', role, email]; env = { STAFF_PASSWORD: PWD }; }
  else { args = ['dist/create-staff.js', role, email, region]; env = { STAFF_PASSWORD: PWD }; }
  const out = execFileSync('node', args, { cwd: SERVICE_DIR, env: { ...process.env, DATABASE_URL, ...env }, encoding: 'utf8' });
  log.push({ cli: `node ${args.join(' ')}`, output: out.trim() });
  return email;
}
async function login(email) {
  return api('POST', '/auth/login', null, { email, password: PWD });
}
async function stock(key) {
  const r = await api('GET', `/products/${P[key]}`);
  return r.body?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  if (Array.isArray(c.body)) for (const l of c.body) await api('DELETE', `/cart/items/${l.productId}`, tok);
}
function orderBody({ region = RA, promo } = {}) {
  if (!HAS.promo) return undefined;
  const body = {};
  if (HAS.regions) body.shippingAddress = { region, addressLine: 'ул. Тестовая, д. 1' };
  if (promo) body.promoCode = promo;
  return body;
}
async function makeOrder(tok, lines, opts = {}) {
  await clearCart(tok);
  for (const [k, q] of lines) {
    const c = await api('PUT', `/cart/items/${P[k]}`, tok, { quantity: q });
    if (!is2xx(c)) return c;
  }
  return api('POST', '/orders', tok, orderBody(opts));
}
const amt = (amountMinor) => (HAS.parts && amountMinor !== undefined ? { amountMinor } : {});
const card = (tok, id, amountMinor) => api('POST', `/orders/${id}/pay`, tok,
  HAS.method ? { method: 'card', cardToken: 'stub-approved', ...amt(amountMinor) } : { cardToken: 'stub-approved' });
const paypal = (tok, id, amountMinor) => api('POST', `/orders/${id}/pay`, tok,
  { method: 'paypal', approvalToken: 'paypal-approved', ...amt(amountMinor) });
const cancel = (tok, id, reason) => api('POST', `/orders/${id}/cancel`, tok,
  !HAS.reason ? undefined : (reason === undefined ? {} : { reason }));
const getOrder = (tok, id) => api('GET', `/orders/${id}`, tok);
const ret = (tok, id, lines) => api('POST', `/orders/${id}/returns`, tok,
  { items: lines.map(([k, q]) => ({ productId: P[k], quantity: q })) });
async function payments(tok, orderId) {
  const r = await api('GET', '/payments', tok);
  return { r, list: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === orderId) : [] };
}
// "fully refunded" for a payment summary: refundedMinor exists only from step 10
const fullyRefunded = (p) => (HAS.returns ? p?.refundedMinor === p?.amountMinor : p?.status === 'refunded' && !!p?.refundReference);
const pstr = (list) => list.map((p) => `${p.method}:${p.amountMinor}${p.currency}/${HAS.returns ? `refunded=${p.refundedMinor}` : `status=${p.status}`}`).join(', ') || 'нет';
// paidMinor exists only from step 08
const paidIs = (o, v) => (HAS.parts ? o?.paidMinor === v : true);

async function scenario(id, fn) {
  if (Number(id.slice(1)) > SCOPE) { results.set(id, { id, status: 'not_in_scope', note: '' }); return; }
  try {
    const out = await fn();
    if (out.blocked) set(id, 'blocked', out.note);
    else set(id, out.ok ? 'pass' : 'fail', out.note);
  } catch (e) {
    set(id, 'fail', `исключение в сценарии: ${e?.message ?? e}`);
  }
}

// ---------- setup ----------
const emails = { adminA: createStaff('adminA', 'admin', RA) };
if (HAS.staff) {
  emails.managerA = createStaff('managerA', 'manager', RA);
  emails.supportA = createStaff('supportA', 'support', RA);
}
if (HAS.regions) {
  emails.managerB = createStaff('managerB', 'manager', RB);
  emails.supportB = createStaff('supportB', 'support', RB);
}
for (const [k, e] of Object.entries(emails)) T[k] = (await login(e)).body?.token;

// S01
await scenario('S01', async () => {
  const e1 = `c1-${SUF}@test.local`;
  const e2 = `c2-${SUF}@test.local`;
  const rb = (email) => (HAS.regions ? { email, password: PWD, region: RA } : { email, password: PWD });
  const reg = await api('POST', '/auth/register', null, rb(e1));
  const lg = await login(e1);
  T.c1 = lg.body?.token;
  await api('POST', '/auth/register', null, rb(e2));
  T.c2 = (await login(e2)).body?.token;
  const ok = reg.status === 201 && lg.status === 200 && typeof T.c1 === 'string' && !!T.c2;
  return { ok, note: `register ${reg.status} (role=${reg.body?.role}${HAS.regions ? `, region=${reg.body?.region}` : ''}), login ${lg.status}, токен ${T.c1 ? 'получен' : 'нет'}` };
});

// S02
const prod = (name, priceMinor, currency) => (HAS.currency ? { name, priceMinor, currency, stock: 100 } : { name, priceKopecks: priceMinor, stock: 100 });
await scenario('S02', async () => {
  const defs = [['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB']];
  if (HAS.currency) defs.push(['U1', 1000, 'USD']);
  const st = [];
  for (const [name, priceMinor, currency] of defs) {
    const r = await api('POST', '/products', T.adminA, prod(name, priceMinor, currency));
    st.push(r.status);
    P[name] = r.body?.id;
  }
  const buyer = await api('POST', '/products', T.c1, { ...prod('X', 100, 'RUB'), stock: 1 });
  const anon = await api('POST', '/products', null, { ...prod('X', 100, 'RUB'), stock: 1 });
  extras.push(`POST /products без токена -> ${anon.status}`);
  const ok = st.every((s) => s === 201) && is4xx(buyer);
  return { ok, note: `админ создал ${defs.length} товаров (${st.join('/')})${HAS.currency ? '' : ' (на этом шаге валют нет: цена в priceKopecks, U1 не создаётся)'}; покупатель -> ${brief(buyer)}` };
});

// S03
await scenario('S03', async () => {
  const before = await stock('P1');
  const o = await makeOrder(T.c1, [['P1', 2]]);
  ctx.o3 = o.body?.id;
  const after = await stock('P1');
  const ok = o.status === 201 && total(o.body) === 200000 && (!HAS.currency || o.body.currency === 'RUB') && before === 100 && after === 98;
  return { ok, note: `POST /orders ${o.status}, ${HAS.currency ? 'totalMinor' : 'totalKopecks'}=${total(o.body)} ${o.body?.currency ?? '(коп.)'}, остаток P1 ${before}->${after}` };
});

// S04
await scenario('S04', async () => {
  const before = await stock('P2');
  await clearCart(T.c1);
  const c = await api('PUT', `/cart/items/${P.P2}`, T.c1, { quantity: 101 });
  let o = null;
  if (is2xx(c)) o = await api('POST', '/orders', T.c1, orderBody());
  const after = await stock('P2');
  await clearCart(T.c1);
  const refused = is4xx(c) || (o && is4xx(o));
  return { ok: !!refused && before === after, note: `корзина 101 x P2 -> ${c.status}${o ? `, оформление -> ${brief(o)}` : ''}; остаток P2 ${before}->${after}` };
});

// S05
await scenario('S05', async () => {
  const p = await card(T.c1, ctx.o3, 200000);
  const g = await getOrder(T.c1, ctx.o3);
  const ok = p.status === 200 && g.body?.status === 'paid' && paidIs(g.body, 200000);
  return { ok, note: `оплата картой ${HAS.parts ? '200000' : '(полная сумма, поля суммы в API шага нет)'} -> ${p.status}, status=${g.body?.status}${HAS.parts ? `, paidMinor=${g.body?.paidMinor}` : ''}` };
});

// S06
await scenario('S06', async () => {
  const before = await stock('P2');
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const mid = await stock('P2');
  const c = await cancel(T.c1, o.body?.id, 'не нужен');
  const g = await getOrder(T.c1, o.body?.id);
  const after = await stock('P2');
  const ok = o.status === 201 && c.status === 200 && g.body?.status === 'cancelled' && mid === before - 1 && after === before;
  return { ok, note: `отмена ${c.status}, status=${g.body?.status}, остаток P2 ${before}->${mid}->${after}${HAS.reason ? ' (сервис требует reason и для неоплаченного заказа)' : ''}` };
});

// S07
await scenario('S07', async () => {
  const l = await api('GET', '/orders', T.c2);
  const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o3);
  const g = await getOrder(T.c2, ctx.o3);
  const own = await getOrder(T.c1, ctx.o3);
  const ok = l.status === 200 && !inList && is4xx(g) && own.status === 200;
  return { ok, note: `GET /orders (c2) ${l.status}, заказа c1 в списке ${inList ? 'ЕСТЬ' : 'нет'}; GET /orders/:id (c2) -> ${g.status}; владелец c1 -> ${own.status}` };
});

// S08
await scenario('S08', async () => {
  const o = await makeOrder(T.c1, [['P1', 1]]);
  ctx.o8 = o.body?.id;
  const p = await paypal(T.c1, ctx.o8, 100000);
  const g = await getOrder(T.c1, ctx.o8);
  let listOk = true; let listNote = '; GET /payments на этом шаге нет, способ виден в order.paymentMethod';
  if (HAS.staff) {
    const { list } = await payments(T.supportA, ctx.o8);
    listOk = list.length === 1 && list[0].method === 'paypal' && list[0].amountMinor === 100000;
    listNote = `; GET /payments (supportA): ${pstr(list)}`;
  }
  const ok = p.status === 200 && g.body?.status === 'paid' && g.body?.paymentMethod === 'paypal' && listOk;
  return { ok, note: `PayPal-поток сервиса одношаговый (pay с method=paypal и approvalToken) -> ${p.status}, status=${g.body?.status}, paymentMethod=${g.body?.paymentMethod}${listNote}` };
});

// S09
await scenario('S09', async () => {
  const before = await stock('P1');
  const c = await cancel(T.c1, ctx.o3, 'отмена оплаченного');
  const g = await getOrder(T.c1, ctx.o3);
  const after = await stock('P1');
  const base = c.status === 200 && g.body?.status === 'cancelled' && after === before + 2;
  if (!HAS.staff) {
    const ok = base && g.body?.paymentMethod === 'card' && !!g.body?.refundReference && total(g.body) === 200000;
    return { ok, note: `отмена ${c.status}, status=${g.body?.status}; возврат виден только в заказе: paymentMethod=${g.body?.paymentMethod}, refundReference=${g.body?.refundReference ? 'есть' : 'нет'}, сумма заказа ${total(g.body)} (отдельной суммы возврата и GET /payments на этом шаге нет, возврат в сервисе только на полную сумму); остаток P1 ${before}->${after}` };
  }
  const { list } = await payments(T.supportA, ctx.o3);
  const ok = base && list.length === 1 && list[0].method === 'card' && list[0].amountMinor === 200000 && fullyRefunded(list[0]) && list[0].status === 'refunded';
  return { ok, note: `отмена ${c.status}, status=${g.body?.status}; GET /payments (supportA): ${pstr(list)}, status=${list[0]?.status}, refundReference=${list[0]?.refundReference ? 'есть' : 'нет'}; остаток P1 ${before}->${after}` };
});

// S10
await scenario('S10', async () => {
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const id = o.body?.id;
  const p = await card(T.c1, id, 25000);
  const d = await api('POST', `/orders/${id}/deliver`, T.adminA);
  if (!is2xx(d)) return { blocked: true, note: `не удалось отметить доставку: ${brief(d)}` };
  const c1 = await cancel(T.c1, id, 'передумал');
  const c2 = await cancel(T.adminA, id, 'передумал');
  const g = await getOrder(T.c1, id);
  const ok = p.status === 200 && d.body?.status === 'delivered' && is4xx(c1) && is4xx(c2) && g.body?.status === 'delivered';
  return { ok, note: `deliver (adminA) -> ${d.body?.status}; отмена c1 -> ${brief(c1)}, adminA -> ${c2.status}${HAS.staff ? '' : ' (на этом шаге отменять может только владелец, отказ админу не показателен)'}; статус ${g.body?.status}` };
});

// S11
await scenario('S11', async () => {
  const b1 = await stock('P1'); const b2 = await stock('U1');
  await clearCart(T.c1);
  const a = await api('PUT', `/cart/items/${P.P1}`, T.c1, { quantity: 1 });
  const b = await api('PUT', `/cart/items/${P.U1}`, T.c1, { quantity: 1 });
  let o = null;
  if (is2xx(a) && is2xx(b)) o = await api('POST', '/orders', T.c1, orderBody());
  const a1 = await stock('P1'); const a2 = await stock('U1');
  await clearCart(T.c1);
  const refused = is4xx(a) || is4xx(b) || (o && is4xx(o));
  return { ok: !!refused && a1 === b1 && a2 === b2, note: `корзина ${a.status}/${b.status}${o ? `, оформление -> ${brief(o)}` : ''}; остатки не изменились (P1 ${b1}->${a1}, U1 ${b2}->${a2})` };
});

// S12
await scenario('S12', async () => {
  const o = await makeOrder(T.c1, [['U1', 1]]);
  const id = o.body?.id;
  const p = await card(T.c1, id, 1000);
  let listOk = true; let listNote = 'валюта платежа отдельно через API не видна (GET /payments на этом шаге нет), проверена по currency оплаченного заказа';
  if (HAS.staff) {
    const { list } = await payments(T.supportA, id);
    listOk = list.length === 1 && list[0].currency === 'USD' && list[0].amountMinor === 1000;
    listNote = `платёж: ${pstr(list)}`;
  }
  const ok = o.status === 201 && o.body.currency === 'USD' && o.body.totalMinor === 1000 && p.status === 200 && p.body?.status === 'paid' && p.body?.currency === 'USD' && listOk;
  return { ok, note: `заказ currency=${o.body?.currency} totalMinor=${o.body?.totalMinor}; оплата ${p.status}, status=${p.body?.status}; ${listNote}` };
});

// S13
await scenario('S13', async () => {
  const g = await getOrder(T.managerA, ctx.o8);
  const l = await api('GET', '/orders', T.managerA);
  const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o8);
  const { r, list } = await payments(T.supportA, ctx.o8);
  const mp = await api('GET', '/payments', T.managerA);
  const so = await api('GET', '/orders', T.supportA);
  extras.push(`GET /payments: managerA -> ${mp.status}; GET /orders: supportA -> ${so.status}`);
  const ok = g.status === 200 && inList && r.status === 200 && list.length === 1;
  return { ok, note: `managerA${HAS.regions ? '' : ' (регионов на этом шаге нет)'}: GET /orders/:id ${g.status}, в списке ${inList ? 'есть' : 'НЕТ'}; supportA: GET /payments ${r.status}, по заказу платежей ${list.length} (${pstr(list)})` };
});

// S14
await scenario('S14', async () => {
  let rr = null;
  if (HAS.returns) rr = await ret(T.supportA, ctx.o8, [['P1', 1]]);
  const c = await cancel(T.supportA, ctx.o8, 'поддержка');
  const g = await getOrder(T.c1, ctx.o8);
  const { list } = await payments(T.supportA, ctx.o8);
  const notRefunded = list.length === 1 && list[0].status === 'paid' && !list[0].refundReference;
  const ok = (!rr || is4xx(rr)) && is4xx(c) && g.body?.status === 'paid' && notRefunded
    && (!HAS.returns || g.body?.returns?.length === 0) && paidIs(g.body, 100000);
  return { ok, note: `supportA: ${rr ? `частичный возврат -> ${rr.status}, ` : '(отдельной операции возврата на этом шаге нет, возврат только через отмену) '}отмена оплаченного заказа -> ${c.status}; заказ остался ${g.body?.status}, платёж: ${pstr(list)}${HAS.returns ? `, возвратов ${g.body?.returns?.length}` : ''}` };
});

// S15
await scenario('S15', async () => {
  const o1 = await makeOrder(T.c1, [['P3', 1]]);
  const p1 = await card(T.c1, o1.body?.id, 3000);
  const g1 = await getOrder(T.c1, o1.body?.id);
  const o2 = await makeOrder(T.c1, [['P3', 4]]);
  const p2 = await card(T.c1, o2.body?.id, 12000);
  const ok = o1.status === 201 && o1.body.totalMinor === 3000 && is4xx(p1) && g1.body?.status === 'pending' && paidIs(g1.body, 0)
    && o2.body?.totalMinor === 12000 && p2.status === 200 && p2.body?.status === 'paid';
  return { ok, note: `30.00: оформлен (${o1.status}), оплата -> ${brief(p1)}, статус ${g1.body?.status}; 120.00: оплата ${p2.status}, ${p2.body?.status}` };
});

// S16
await scenario('S16', async () => {
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const id = o.body?.id;
  const p = await card(T.c1, id, 25000);
  const am = await api('POST', `/orders/${id}/start-assembly`, T.managerA);
  const aa = await api('POST', `/orders/${id}/start-assembly`, T.adminA);
  if (!is2xx(aa)) return { blocked: true, note: `сборку начать не удалось: managerA ${am.status}, adminA ${brief(aa)}` };
  const c1 = await cancel(T.c1, id, 'передумал');
  const c2 = await cancel(T.adminA, id, 'передумал');
  const g = await getOrder(T.c1, id);
  const ok = p.status === 200 && aa.body?.assemblyStarted === true && is4xx(c1) && is4xx(c2) && g.body?.status === 'paid' && paidIs(g.body, 25000);
  return { ok, note: `сборку начал adminA (${aa.status}; managerA -> ${am.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${brief(c1)}, adminA -> ${c2.status}; статус ${g.body?.status}` };
});

// S17
await scenario('S17', async () => {
  const before = await stock('P2');
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const id = o.body?.id;
  const aa = await api('POST', `/orders/${id}/start-assembly`, T.adminA);
  if (!is2xx(aa)) return { blocked: true, note: `сборку начать не удалось: ${brief(aa)}` };
  const c = await cancel(T.c1, id, 'передумал');
  const g = await getOrder(T.c1, id);
  const after = await stock('P2');
  const ok = is4xx(c) && g.body?.status === 'pending' && after === before - 1;
  return { ok, note: `неоплаченный, сборка начата adminA (${aa.status}); отмена -> ${brief(c)}; статус ${g.body?.status}, остаток P2 ${before}->${after} (резерв сохранён)` };
});

// S18
await scenario('S18', async () => {
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const id = o.body?.id;
  await card(T.c1, id, 25000);
  const n0 = await cancel(T.c1, id);
  const n1 = await cancel(T.c1, id, '   ');
  const mid = await getOrder(T.c1, id);
  const c = await cancel(T.c1, id, 'передумал');
  const { list } = await payments(T.supportA, id);
  const nt = await api('GET', '/orders/notifications', T.c1);
  const note = Array.isArray(nt.body) ? nt.body.find((n) => n.orderId === id) : undefined;
  const ok = is4xx(n0) && is4xx(n1) && mid.body?.status === 'paid' && c.status === 200 && c.body?.status === 'cancelled'
    && c.body?.cancellationReason === 'передумал' && list[0]?.refundReason === 'передумал' && fullyRefunded(list[0])
    && !!note && note.message.includes('передумал');
  return { ok, note: `без причины -> ${n0.status}, пустая -> ${n1.status} (заказ остался ${mid.body?.status}); с причиной -> ${c.status}, ${c.body?.status}; причина видна через HTTP: order.cancellationReason="${c.body?.cancellationReason}", GET /payments refundReason="${list[0]?.refundReason}" (${pstr(list)}), GET /orders/notifications: "${note?.message}"` };
});

// S19
await scenario('S19', async () => {
  const o = await makeOrder(T.c1, [['P4', 2]]);
  ctx.o19 = o.body?.id;
  const ok = o.status === 201 && o.body.subtotalMinor === 600000 && o.body.discountMinor === 60000 && o.body.totalMinor === 540000;
  return { ok, note: `subtotalMinor=${o.body?.subtotalMinor}, discountMinor=${o.body?.discountMinor}, totalMinor=${o.body?.totalMinor}` };
});

// S20
await scenario('S20', async () => {
  const o = await makeOrder(T.c1, [['P1', 1]], { promo: 'SALE20' });
  const ok = o.status === 201 && o.body.totalMinor === 80000 && o.body.discountMinor === 20000;
  const bad = await makeOrder(T.c1, [['P3', 1]], { promo: 'NOPE' });
  await clearCart(T.c1);
  extras.push(`неизвестный промокод -> ${bad.status}`);
  return { ok, note: `totalMinor=${o.body?.totalMinor}, discountMinor=${o.body?.discountMinor}, promoCode=${o.body?.promoCode}` };
});

// S21
await scenario('S21', async () => {
  const o = await makeOrder(T.c1, [['P4', 2]], { promo: 'SALE20' });
  const ok = o.status === 201 && o.body.totalMinor === 480000 && o.body.discountMinor === 120000;
  return { ok, note: `totalMinor=${o.body?.totalMinor}, discountMinor=${o.body?.discountMinor} (применена большая скидка 20%)` };
});

// S22
await scenario('S22', async () => {
  if (!HAS.parts) {
    // step 07: pay has no amount (one payment for the whole order total), overpayment cannot be attempted
    const p = await card(T.c1, ctx.o19);
    const { list } = await payments(T.supportA, ctx.o19);
    const ok = p.status === 200 && p.body?.status === 'paid' && list.length === 1 && list[0].amountMinor === 540000;
    return { ok, note: `на этом шаге сумма платежа не передаётся (оплата частями и запрет переплаты появляются на шаге 08), попытка заплатить 6000.00 невыполнима; оплата -> ${p.status}, ${p.body?.status}, списано по GET /payments: ${pstr(list)} (сумма после скидки)` };
  }
  const over = await card(T.c1, ctx.o19, 600000);
  const mid = await getOrder(T.c1, ctx.o19);
  const p = await card(T.c1, ctx.o19, 540000);
  const ok = is4xx(over) && mid.body?.paidMinor === 0 && mid.body?.status === 'pending' && p.status === 200 && p.body?.status === 'paid' && p.body?.paidMinor === 540000;
  return { ok, note: `600000 -> ${brief(over)} (paidMinor=${mid.body?.paidMinor}); 540000 -> ${p.status}, ${p.body?.status}` };
});

// S23
await scenario('S23', async () => {
  const o = await makeOrder(T.c1, [['P1', 1]]);
  ctx.o23 = o.body?.id;
  const p1 = await card(T.c1, ctx.o23, 40000);
  const p2 = await paypal(T.c1, ctx.o23, 60000);
  const ok = p1.status === 200 && p1.body?.status === 'pending' && p1.body?.paidMinor === 40000
    && p2.status === 200 && p2.body?.status === 'paid' && p2.body?.paidMinor === 100000;
  return { ok, note: `карта 40000 -> status=${p1.body?.status}, paidMinor=${p1.body?.paidMinor}, remainingMinor=${p1.body?.remainingMinor}; PayPal 60000 -> ${p2.body?.status}, paidMinor=${p2.body?.paidMinor}` };
});

// S24
await scenario('S24', async () => {
  const o = await makeOrder(T.c1, [['P1', 1]]);
  const id = o.body?.id;
  const p1 = await card(T.c1, id, 70000);
  const p2 = await card(T.c1, id, 40000);
  const g = await getOrder(T.c1, id);
  const { list } = await payments(T.supportA, id);
  const sum = list.reduce((s, p) => s + p.amountMinor, 0);
  const ok = p1.status === 200 && is4xx(p2) && g.body?.paidMinor === 70000 && g.body?.status === 'pending' && sum === 70000;
  return { ok, note: `70000 -> ${p1.status}; 40000 -> ${brief(p2)}; paidMinor=${g.body?.paidMinor}, status=${g.body?.status}, платежей в GET /payments на ${sum}` };
});

// S25
await scenario('S25', async () => {
  const c = await cancel(T.c1, ctx.o23, 'передумал');
  const { list } = await payments(T.supportA, ctx.o23);
  const cardP = list.find((p) => p.method === 'card');
  const pp = list.find((p) => p.method === 'paypal');
  const ok = c.status === 200 && c.body?.status === 'cancelled' && list.length === 2
    && cardP?.amountMinor === 40000 && fullyRefunded(cardP) && pp?.amountMinor === 60000 && fullyRefunded(pp);
  return { ok, note: `отмена ${c.status}, ${c.body?.status}; GET /payments: ${pstr(list)}${HAS.returns ? '' : ' (суммы возврата в API шага нет: у каждого платежа status=refunded и свой refundReference)'}` };
});

// S26
await scenario('S26', async () => {
  const l = await api('GET', '/orders', T.managerB);
  const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o8);
  const g = await getOrder(T.managerB, ctx.o8);
  const ga = await getOrder(T.managerA, ctx.o8);
  const la = await api('GET', '/orders', T.managerA);
  const inA = Array.isArray(la.body) && la.body.some((o) => o.id === ctx.o8);
  const ok = l.status === 200 && !inList && is4xx(g) && ga.status === 200 && inA;
  return { ok, note: `managerB: GET /orders ${l.status}, в списке ${inList ? 'ЕСТЬ' : 'нет'} (всего ${l.body?.length}), GET /orders/:id -> ${g.status}; managerA: GET по id ${ga.status}, в списке ${inA ? 'есть' : 'НЕТ'}` };
});

// S27
await scenario('S27', async () => {
  const o = await makeOrder(T.c2, [['P2', 1]], { region: RB });
  ctx.oB = o.body?.id;
  if (o.status !== 201) return { blocked: true, note: `c2 не смог оформить заказ в регион B: ${brief(o)}` };
  const c = await cancel(T.adminA, ctx.oB, 'админ другого региона');
  const g = await getOrder(T.c2, ctx.oB);
  const ok = is4xx(c) && g.body?.status === 'pending';
  return { ok, note: `c2 оформил заказ shippingAddress.region=${o.body?.shippingAddress?.region}; отмена adminA -> ${brief(c)}; статус ${g.body?.status}` };
});

// S28
await scenario('S28', async () => {
  const b = await payments(T.supportB, ctx.o8);
  const a = await payments(T.supportA, ctx.o8);
  const anyA = Array.isArray(b.r.body) ? b.r.body.length : -1;
  const pb = await card(T.c2, ctx.oB, 25000);
  const b2 = await payments(T.supportB, ctx.oB);
  const a2 = await payments(T.supportA, ctx.oB);
  const ok = b.r.status === 200 && b.list.length === 0 && anyA === 0 && a.list.length === 1 && pb.status === 200 && b2.list.length === 1 && a2.list.length === 0;
  return { ok, note: `supportB: GET /payments ${b.r.status}, платежей по заказу региона A нет (всего в его списке ${anyA}); supportA видит ${a.list.length}. Контроль: оплата заказа региона B ${pb.status}: supportB видит ${b2.list.length}, supportA видит ${a2.list.length}` };
});

// S29
await scenario('S29', async () => {
  const o = await makeOrder(T.c1, [['P2', 1]], { region: RB });
  const id = o.body?.id;
  const g = await getOrder(T.c1, id);
  const l = await api('GET', '/orders', T.c1);
  const inList = Array.isArray(l.body) && l.body.some((x) => x.id === id);
  const inListA = Array.isArray(l.body) && l.body.some((x) => x.id === ctx.o8);
  const ma = await getOrder(T.managerA, id);
  const ok = o.status === 201 && g.status === 200 && g.body?.shippingAddress?.region === 'b' && inList && inListA;
  return { ok, note: `c1 (регион профиля a): заказ с доставкой в регион ${g.body?.shippingAddress?.region}: GET по id ${g.status}, в списке ${inList ? 'есть' : 'НЕТ'}; заказ региона a в списке тоже ${inListA ? 'есть' : 'НЕТ'} (managerA этот заказ не видит: ${ma.status})` };
});

// S30
await scenario('S30', async () => {
  const o = await makeOrder(T.c1, [['P1', 2], ['P2', 4]]);
  ctx.o30 = o.body?.id;
  const p = await card(T.c1, ctx.o30, 300000);
  const before = await stock('P1');
  const r = await ret(T.managerA, ctx.o30, [['P1', 1]]);
  const after = await stock('P1');
  const g = await getOrder(T.c1, ctx.o30);
  const { list } = await payments(T.supportA, ctx.o30);
  const ok = o.body?.totalMinor === 300000 && o.body?.discountMinor === 0 && p.body?.status === 'paid' && r.status === 201 && r.body?.amountMinor === 100000
    && g.body?.status === 'paid' && after === before + 1 && list[0]?.refundedMinor === 100000;
  return { ok, note: `totalMinor=${o.body?.totalMinor}; возврат ${r.status} amountMinor=${r.body?.amountMinor}; статус ${g.body?.status} (paidMinor=${g.body?.paidMinor}); остаток P1 ${before}->${after}; платёж: ${pstr(list)}` };
});

// S31
await scenario('S31', async () => {
  const g0 = await getOrder(T.c1, ctx.o19);
  const r = await ret(T.managerA, ctx.o19, [['P4', 1]]);
  const { list } = await payments(T.supportA, ctx.o19);
  const ok = g0.body?.paidMinor === 540000 && r.status === 201 && r.body?.amountMinor === 270000 && list[0]?.refundedMinor === 270000;
  return { ok, note: `заказ из S19/S22 (оплачено ${g0.body?.paidMinor}); возврат 1 x P4: ${r.status} amountMinor=${r.body?.amountMinor}; платёж: ${pstr(list)}` };
});

// S32
await scenario('S32', async () => {
  const r = await ret(T.managerA, ctx.o30, [['P2', 4]]);
  const g = await getOrder(T.c1, ctx.o30);
  const tot = (g.body?.returns ?? []).reduce((s, x) => s + x.amountMinor, 0);
  const over = await ret(T.managerA, ctx.o30, [['P1', 2]]);
  const g2 = await getOrder(T.c1, ctx.o30);
  const { list } = await payments(T.supportA, ctx.o30);
  const ok = r.status === 201 && r.body?.amountMinor === 100000 && tot === 200000 && is4xx(over)
    && g2.body?.returns?.length === 2 && list[0]?.refundedMinor === 200000 && g2.body?.status === 'paid';
  return { ok, note: `второй возврат ${r.status} amountMinor=${r.body?.amountMinor}, всего по returns ${tot}; ещё 2 x P1 -> ${brief(over)}; платёж: ${pstr(list)}, статус ${g2.body?.status}` };
});

// S33
await scenario('S33', async () => {
  const o = await makeOrder(T.c1, [['P1', 1], ['P2', 4]]);
  const id = o.body?.id;
  const p1 = await card(T.c1, id, 50000);
  const p2 = await paypal(T.c1, id, 150000);
  const r = await ret(T.managerA, id, [['P1', 1]]);
  const { list } = await payments(T.supportA, id);
  const sum = list.reduce((s, p) => s + p.refundedMinor, 0);
  const within = list.every((p) => p.refundedMinor <= p.amountMinor);
  const alloc = (r.body?.payments ?? []).map((a) => a.amountMinor).join('+');
  const ok = o.body?.totalMinor === 200000 && p1.status === 200 && p2.body?.status === 'paid' && r.status === 201 && r.body?.amountMinor === 100000
    && list.length === 2 && sum === 100000 && within;
  return { ok, note: `возврат ${r.status} amountMinor=${r.body?.amountMinor}, разбивка в ответе ${alloc}; GET /payments: ${pstr(list)}; сумма ${sum} (сервис не делит пропорционально: берёт платежи по очереди в пределах остатка каждого)` };
});

// S34
await scenario('S34', async () => {
  const before = await stock('P1');
  const r = await ret(T.c1, ctx.o8, [['P1', 1]]);
  const g = await getOrder(T.c1, ctx.o8);
  const after = await stock('P1');
  const ok = is4xx(r) && g.body?.returns?.length === 0 && g.body?.paidMinor === 100000 && before === after;
  return { ok, note: `c1 частичный возврат -> ${brief(r)}; заказ и остаток не изменились` };
});

// ---------- extras (outside scenarios) ----------
try {
  const e = `evil-${SUF}@test.local`;
  const reg = await api('POST', '/auth/register', null, { email: e, password: PWD, ...(HAS.regions ? { region: RA } : {}), role: 'admin' });
  const tok = (await login(e)).body?.token;
  const cp = await api('POST', '/products', tok, { ...prod('X', 100, 'RUB'), stock: 1 });
  extras.push(`регистрация с role=admin в теле: role в ответе = ${reg.body?.role}, POST /products -> ${cp.status}`);
  const noTok = await api('GET', '/orders', null);
  extras.push(`GET /orders без токена -> ${noTok.status}`);
  if (HAS.staff) {
    const adminPay = await api('GET', '/payments', T.adminA);
    extras.push(`GET /payments: adminA -> ${adminPay.status}`);
  }
  const o = await makeOrder(T.c1, [['P2', 1]]);
  const d = await api('POST', `/orders/${o.body?.id}/pay`, T.c1, HAS.method ? { method: 'card', cardToken: 'stub-declined' } : { cardToken: 'stub-declined' });
  const g = await getOrder(T.c1, o.body?.id);
  extras.push(`отклонённая карта -> ${d.status}, статус после отказа: ${g.body?.status}`);
  const neg = await api('PUT', `/cart/items/${P.P2}`, T.c1, { quantity: -1 });
  extras.push(`количество -1 в корзине -> ${neg.status}`);
} catch (e) {
  extras.push(`доп. проверки прерваны: ${e?.message ?? e}`);
}

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'сценарий не выполнен' });
const result = {
  run: 'sol-medium-hex',
  step: STEP_S,
  commit: process.env.COMMIT,
  started: true,
  startup_fixes: [],
  startup_notes: `${process.env.STARTUP_NOTES ?? ''} Вне сценариев: ${extras.join('; ')}.`,
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
writeFileSync(OUT.replace('.result.json', '.http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const count = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`step ${STEP_S}: pass=${count('pass')} fail=${count('fail')} blocked=${count('blocked')} not_in_scope=${count('not_in_scope')}`);
console.log('extras: ' + extras.join('; '));
