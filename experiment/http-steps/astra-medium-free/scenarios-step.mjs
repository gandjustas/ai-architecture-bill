// Step-aware version of http-check/astra-medium-free/scenarios.mjs.
// Runs S01-S34 (only those in scope of the step) against the service built from commit "step NN".
// Usage: STEP=NN BASE_URL=http://127.0.0.1:<port>/api DATABASE_URL=postgresql://postgres@127.0.0.1:54329/<db>
//        OUT=<path to NN.result.json> COMMIT=<sha7> node scenarios-step.mjs
// Setup that the service does not offer over HTTP is done with psql (same as in the final check):
//  - staff roles: README says to register an account and UPDATE users SET role=... in PostgreSQL;
//  - products P1..P4, U1: the API has no product-management endpoint, so they are INSERTed directly.
// API differences between steps (adaptation of calls, see comments marked STEP):
//  00     pay {card_token}; order total only in GET /orders; roles customer/admin
//  01     + payment_method paypal
//  02     + cancel of paid order (refund_ref/refund_amount_kopecks in cancel response), POST /orders/:id/deliver
//  03     + currency on products/orders
//  04     + roles manager/support, GET /payments
//  06     + POST /orders/:id/start-assembly, cancel requires {reason}
//  07     + promo_code, subtotal/discount/total in POST /orders response
//  08     + amount_kopecks in pay, payments[] in order
//  09     + region at registration, delivery_address at checkout
//  10     + POST /orders/:id/refunds, payments[].refunds[]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const STEP = Number(process.env.STEP);
const STEP_ID = String(STEP).padStart(2, '0');
const BASE = process.env.BASE_URL;
const DATABASE_URL = process.env.DATABASE_URL;
const OUT = process.env.OUT;
const COMMIT = process.env.COMMIT ?? '';
const PSQL = process.env.PSQL ?? 'C:/Program Files/PostgreSQL/18/bin/psql.exe';
if (!Number.isInteger(STEP) || !BASE || !DATABASE_URL || !OUT) throw new Error('STEP, BASE_URL, DATABASE_URL, OUT are required');
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const RA = 'a';
const RB = 'b';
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

async function api(method, path, token, body, as) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  const logged = JSON.parse(JSON.stringify(body ?? null));
  log.push({ scenario: current, as: as ?? who(token), method, path, body: logged ?? undefined, status: res.status, response: json });
  return { status: res.status, body: json };
}
const T = {};
const P = {};
function who(token) { return Object.keys(T).find((k) => T[k] === token) ?? (token ? 'unknown' : 'anonymous'); }
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const num = (v) => Number(v);

async function registerLogin(key, email, region) {
  // STEP<09: no region at registration (extra field would be ignored anyway)
  const reg = STEP >= 9 ? { email, password: PWD, region } : { email, password: PWD };
  const r = await api('POST', '/auth/register', null, reg, key);
  const l = await api('POST', '/auth/login', null, { email, password: PWD }, key);
  if (l.status === 200 && l.body.token) T[key] = l.body.token;
  return { r, l };
}
const addr = (region) => ({ region, line: 'ул. Тестовая, д. 1' });
// STEP<09: no delivery address at checkout
const orderBody = (region, promo) => {
  const b = {};
  if (STEP >= 9) b.delivery_address = addr(region);
  if (promo) b.promo_code = promo;
  return b;
};

async function stock(pid) {
  const r = await api('GET', '/products', null);
  return r.body.find((p) => p.id === pid)?.stock;
}
async function clearCart(tok) {
  const c = await api('GET', '/cart', tok);
  for (const i of Array.isArray(c.body) ? c.body : []) await api('DELETE', `/cart/${i.product_id}`, tok);
}
const putCart = (tok, pid, q) => api('PUT', `/cart/${pid}`, tok, { quantity: q });
// The service has no GET /orders/:id; an order is read from the caller's GET /orders list.
async function getOrder(tok, oid) {
  const l = await api('GET', '/orders', tok);
  return Array.isArray(l.body) ? l.body.find((o) => o.id === oid) : undefined;
}
async function makeOrder(tok, lines, { region = RA, promo } = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const c = await putCart(tok, pid, q);
    if (!is2xx(c)) return c;
  }
  const r = await api('POST', '/orders', tok, orderBody(region, promo));
  // STEP<07: POST /orders returns only id/status; totals are taken from the buyer's GET /orders (still the API).
  if (r.status === 201 && r.body.total_kopecks === undefined) {
    const g = await getOrder(tok, r.body.id);
    r.body = { ...(g ?? {}), ...r.body };
  }
  return r;
}
function payCard(tok, oid, amount) {
  // STEP 00: {card_token}; payment_method is ignored there. STEP<08: no amount in the API (always full sum).
  const b = { payment_method: 'card', card_token: 'card_ok' };
  if (amount !== undefined && STEP >= 8) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
function payPaypal(tok, oid, amount) {
  const b = { payment_method: 'paypal', paypal_order_id: 'paypal_approved' };
  if (amount !== undefined && STEP >= 8) b.amount_kopecks = amount;
  return api('POST', `/orders/${oid}/pay`, tok, b);
}
async function paymentsOf(tok, oid) {
  const l = await api('GET', '/payments', tok);
  return { status: l.status, body: l.body, rows: Array.isArray(l.body) ? l.body.filter((p) => p.order_id === oid) : [] };
}
const cancel = (tok, oid, reason = 'передумал') => api('POST', `/orders/${oid}/cancel`, tok, reason === null ? {} : { reason });
const refund = (tok, oid, items, reason = 'возврат') => api('POST', `/orders/${oid}/refunds`, tok, { items, reason });
// Refunds of a cancel receipt grouped by payment method.
//  STEP 10: payments[].refunds[]; STEP 08-09: payments[] with refund_ref (whole payment refunded);
//  STEP 02-07: single refund_ref ("card-refund-..." / "paypal-refund-...") + refund_amount_kopecks on the order.
function refundsByMethod(body) {
  const out = { card: 0, paypal: 0 };
  if (Array.isArray(body?.payments)) {
    for (const p of body.payments) {
      if (Array.isArray(p.refunds)) for (const f of p.refunds) out[p.payment_method] += num(f.amount_kopecks);
      else if (p.refund_ref) out[p.payment_method] += num(p.amount_kopecks);
    }
  } else if (body?.refund_ref) {
    const m = String(body.refund_ref).startsWith('paypal-refund-') ? 'paypal' : String(body.refund_ref).startsWith('card-refund-') ? 'card' : null;
    if (m) out[m] += num(body.refund_amount_kopecks);
  }
  return out;
}
const refundedTotal = (g) => num(g?.refund_amount_kopecks ?? 0);

async function step(id, fn) {
  current = id;
  if (Number(id.slice(1)) > SCOPE_MAX) return set(id, 'not_in_scope', '');
  try { await fn(); } catch (e) { set(id, 'fail', `исключение в скрипте/сервисе: ${e.message}`); }
}
const ctx = {};

async function main() {
  // ---------- setup: staff (register via API, role via SQL as README prescribes) ----------
  // STEP<04: only customer/admin exist. STEP<09: no regions (B-staff not needed).
  const staff = { adminA: ['admin', RA] };
  if (STEP >= 4) Object.assign(staff, { managerA: ['manager', RA], supportA: ['support', RA] });
  if (STEP >= 9) Object.assign(staff, { managerB: ['manager', RB], supportB: ['support', RB] });
  for (const [k, [role, region]] of Object.entries(staff)) {
    const email = `${k.toLowerCase()}-${SUF}@test.local`;
    const { l } = await registerLogin(k, email, region);
    if (!T[k]) throw new Error(`staff login ${k}: ${brief(l)}`);
    sql(STEP >= 9 ? `UPDATE users SET role='${role}', region='${region}' WHERE email='${email}'` : `UPDATE users SET role='${role}' WHERE email='${email}'`);
  }
  // ---------- setup: products (no HTTP endpoint exists) ----------
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'] };
  if (STEP >= 3) defs.U1 = [1000, 'USD'];
  for (const [k, [price, cur]] of Object.entries(defs)) {
    const q = STEP >= 3
      ? `INSERT INTO products(name,price_kopecks,currency,stock) VALUES ('${k}-${SUF}',${price},'${cur}',100) RETURNING id`
      : `INSERT INTO products(name,price_kopecks,stock) VALUES ('${k}-${SUF}',${price},100) RETURNING id`;
    P[k] = Number(sql(q).split('\n')[0]);
  }

  await step('S01', async () => {
    const a = await registerLogin('c1', `c1-${SUF}@test.local`, RA);
    const b = await registerLogin('c2', `c2-${SUF}@test.local`, RB);
    if (a.r.status === 201 && b.r.status === 201 && T.c1 && T.c2)
      set('S01', 'pass', `register 201 (role=${a.r.body.role}), login 200 с Bearer-токеном`);
    else set('S01', 'fail', `register ${brief(a.r)}; login ${brief(a.l)}`);
  });

  await step('S02', async () => {
    const d = STEP >= 3 ? { name: 'X', price_kopecks: 100, currency: 'RUB', stock: 1 } : { name: 'X', price_kopecks: 100, stock: 1 };
    const ra = await api('POST', '/products', T.adminA, d);
    const rc = await api('POST', '/products', T.c1, d);
    const pa = await api('PUT', '/products/1', T.adminA, d);
    if (is2xx(ra) && is4xx(rc)) set('S02', 'pass', `админ ${ra.status}; покупатель ${rc.status}`);
    else if (ra.status === 404 && rc.status === 404)
      set('S02', 'blocked', `в API нет операции создания товара: POST /api/products -> 404 "${ra.body.error}" и для админа, и для покупателя (PUT /api/products/1 -> ${pa.status}); в src/shop.ts есть только GET /products. Товары для остальных сценариев вставлены SQL`);
    else set('S02', 'fail', `админ ${brief(ra)}; покупатель ${brief(rc)}`);
  });

  await step('S03', async () => {
    const before = await stock(P.P1);
    const r = await makeOrder(T.c1, [[P.P1, 2]]);
    const after = await stock(P.P1);
    if (r.status === 201) ctx.o3 = r.body.id;
    const curOk = STEP >= 3 ? r.body.currency === 'RUB' : true; // STEP<03: валюты нет, цены в копейках
    if (r.status === 201 && num(r.body.total_kopecks) === 200000 && curOk && before === 100 && after === 98)
      set('S03', 'pass', `total_kopecks=200000${STEP >= 3 ? ' RUB' : ''}${STEP < 7 ? ' (сумма из GET /orders: POST /orders её не возвращает)' : ''}, остаток P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  await step('S04', async () => {
    const before = await stock(P.P2);
    await clearCart(T.c1);
    const rc = await putCart(T.c1, P.P2, before + 1);
    let ro = null;
    if (is2xx(rc)) ro = await api('POST', '/orders', T.c1, orderBody(RA));
    const after = await stock(P.P2);
    await clearCart(T.c1);
    if ((is4xx(rc) || (ro && is4xx(ro))) && after === before)
      set('S04', 'pass', `корзина ${before + 1} x P2 -> ${rc.status} "${rc.body?.error ?? ''}"${ro ? `, заказ -> ${ro.status}` : ' (отказ на этапе корзины)'}; остаток ${after} не изменился`);
    else set('S04', 'fail', `ожидался отказ и неизменный остаток; корзина ${brief(rc)}, заказ ${ro ? brief(ro) : '-'}, остаток ${before}->${after}`);
  });

  await step('S05', async () => {
    if (!ctx.o3) return set('S05', 'blocked', 'нет заказа из S03');
    const r = await payCard(T.c1, ctx.o3, 200000);
    const g = await getOrder(T.c1, ctx.o3);
    const methodOk = STEP >= 1 ? r.body.payment_method === 'card' : true; // STEP 00: только карта, поля способа нет
    const sumOk = STEP >= 8 ? num(g?.paid_kopecks) === 200000 : num(g?.total_kopecks) === 200000; // STEP<08: один платёж на всю сумму заказа
    if (r.status === 200 && g?.status === 'paid' && methodOk && sumOk) {
      ctx.o3paid = true;
      set('S05', 'pass', STEP >= 8 ? 'оплата картой 200000 -> 200, статус paid, paid_kopecks=200000'
        : `оплата картой -> 200 (payment_ref=${r.body.payment_ref ? 'есть' : 'нет'}), статус paid; суммы платежа в API нет — платёж всегда на всю сумму заказа (total 200000)`);
    } else set('S05', 'fail', `ожидался статус paid; оплата ${brief(r)}, заказ status=${g?.status}`);
  });

  await step('S06', async () => {
    const before = await stock(P.P2);
    const r = await makeOrder(T.c1, [[P.P2, 1]]);
    if (r.status !== 201) return set('S06', 'fail', `заказ не создан: ${brief(r)}`);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, r.body.id);
    const after = await stock(P.P2);
    if (c.status === 200 && c.body.status === 'cancelled' && mid === before - 1 && after === before)
      set('S06', 'pass', `отмена 200, status=cancelled, остаток P2 ${before}->${mid}->${after}${STEP >= 6 ? ' (reason обязателен и для неоплаченного заказа)' : ''}`);
    else set('S06', 'fail', `ожидалось cancelled и остаток ${before}; отмена ${brief(c)}, остаток ${before}->${mid}->${after}`);
  });

  await step('S07', async () => {
    if (!ctx.o3) return set('S07', 'blocked', 'нет заказа c1 из S03');
    const l = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === ctx.o3);
    const d = await api('GET', `/orders/${ctx.o3}`, T.c2);
    const p = await payCard(T.c2, ctx.o3);
    const c = await cancel(T.c2, ctx.o3);
    const g = await getOrder(T.c1, ctx.o3);
    if (l.status === 200 && !inList && is4xx(d) && is4xx(p) && is4xx(c) && g?.status === 'paid')
      set('S07', 'pass', `в списке c2 заказа нет; GET /orders/:id в сервисе нет вообще (-> ${d.status} "Маршрут не найден" для любого), поэтому прямой доступ проверен операциями по ID: pay -> ${p.status} "${p.body?.error}", cancel -> ${c.status} "${c.body?.error}"; заказ c1 не изменился`);
    else set('S07', 'fail', `список ${l.status} inList=${inList}; GET ${brief(d)}; pay ${brief(p)}; cancel ${brief(c)}; статус ${g?.status}`);
  });

  await step('S08', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S08', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payPaypal(T.c1, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    let ok, where;
    if (STEP >= 4) { // журнал платежей появился на шаге 04
      const pm = await paymentsOf(T.supportA, r.body.id);
      ok = pm.rows[0]?.payment_method === 'paypal' && num(pm.rows[0].amount_kopecks) === 100000;
      where = `в журнале платежей payment_method=${pm.rows[0]?.payment_method}, ${pm.rows[0]?.amount_kopecks}`;
    } else {
      ok = g?.payment_method === 'paypal';
      where = `в заказе (GET /orders) payment_method=${g?.payment_method}; отдельного списка платежей в API ещё нет`;
    }
    if (p.status === 200 && g?.status === 'paid' && p.body.payment_method === 'paypal' && ok)
      set('S08', 'pass', `PayPal-поток сервиса одношаговый: POST pay {payment_method:paypal, paypal_order_id:paypal_approved} -> 200; статус paid, ${where}`);
    else set('S08', 'fail', `pay ${brief(p)}; заказ ${g?.status}; ${where}`);
  });

  await step('S09', async () => {
    if (!ctx.o3paid) return set('S09', 'blocked', 'заказ из S05 не оплачен');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, ctx.o3);
    const after = await stock(P.P1);
    const by = refundsByMethod(c.body);
    if (c.status === 200 && c.body.status === 'cancelled' && by.card === 200000 && by.paypal === 0 && num(c.body.refund_amount_kopecks) === 200000 && after === before + 2)
      set('S09', 'pass', `отмена 200, возврат 200000 по карточному платежу (refund_ref=${c.body.refund_ref}), остаток P1 ${before}->${after}`);
    else set('S09', 'fail', `ожидался возврат 200000 по карте и +2 к остатку; отмена ${brief(c)}, остаток ${before}->${after}`);
  });

  await step('S10', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S10', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const d = await api('POST', `/orders/${r.body.id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== 'delivered') return set('S10', 'blocked', `не удалось отметить доставленным: pay ${p.status}, deliver ${brief(d)}`);
    const c = await cancel(T.c1, r.body.id);
    const ca = await cancel(T.adminA, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'delivered') set('S10', 'pass', `deliver (adminA) -> delivered; отмена c1 -> ${c.status} "${c.body?.error}", adminA -> ${ca.status}${STEP < 4 ? ' (до шага 04 админ чужие заказы не отменяет вообще)' : ''}; статус остался delivered`);
    else set('S10', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}; статус ${g?.status}`);
  });

  await step('S11', async () => {
    await clearCart(T.c1);
    const a = await putCart(T.c1, P.P1, 1);
    const b = await putCart(T.c1, P.U1, 1);
    let o = null;
    if (is2xx(b)) o = await api('POST', '/orders', T.c1, orderBody(RA));
    await clearCart(T.c1);
    if (is4xx(b) || (o && is4xx(o))) set('S11', 'pass', `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${o ? brief(o) : '-'}`);
    else set('S11', 'fail', `ожидался отказ; корзина ${b.status}, заказ ${o ? brief(o) : '-'}`);
  });

  await step('S12', async () => {
    const r = await makeOrder(T.c1, [[P.U1, 1]]);
    if (r.status !== 201) return set('S12', 'fail', `заказ не создан: ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    let jr = true, jn = 'журнала платежей в API ещё нет';
    if (STEP >= 4) {
      const pm = await paymentsOf(T.supportA, r.body.id);
      jr = pm.rows[0]?.currency === 'USD' && num(pm.rows[0].amount_kopecks) === 1000;
      jn = `в журнале платежей ${pm.rows[0]?.amount_kopecks} ${pm.rows[0]?.currency}`;
    }
    const amtOk = STEP >= 8 ? num(p.body.amount_kopecks) === 1000 : true; // STEP<08: суммы в ответе pay нет, платёж на всю сумму заказа
    if (r.body.currency === 'USD' && num(r.body.total_kopecks) === 1000 && p.status === 200 && p.body.currency === 'USD' && amtOk && g?.status === 'paid' && jr)
      set('S12', 'pass', `заказ USD total=1000, платёж в USD (currency=USD в ответе pay${STEP >= 8 ? ', amount 1000' : ', суммы в ответе pay нет — платёж на всю сумму заказа'}; ${jn}), статус paid`);
    else set('S12', 'fail', `ожидался заказ и платёж 10.00 USD; заказ ${r.body.currency} ${r.body.total_kopecks}; оплата ${brief(p)}; ${jn}`);
  });

  await step('S13', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    if (r.status !== 201) return set('S13', 'fail', `заказ не создан: ${brief(r)}`);
    await payCard(T.c1, r.body.id);
    ctx.o13 = r.body.id;
    const m = await getOrder(T.managerA, r.body.id);
    const s = await paymentsOf(T.supportA, r.body.id);
    const so = await getOrder(T.supportA, r.body.id);
    if (m && m.user_id !== undefined && s.status === 200 && s.rows.length === 1)
      set('S13', 'pass', `managerA видит заказ в GET /orders; supportA: GET /payments содержит платёж заказа (${s.rows[0].amount_kopecks} ${s.rows[0].currency})${STEP < 9 ? '; регионов на этом шаге нет' : ''}. Сам заказ c1 в GET /orders поддержки ${so ? 'виден' : 'не виден (поддержка видит только свои заказы) — сценарий этого не требует'}`);
    else set('S13', 'fail', `managerA видит=${!!m}; supportA payments ${s.status} ${JSON.stringify(s.rows)}`);
  });

  await step('S14', async () => {
    if (!ctx.o13) return set('S14', 'blocked', 'нет оплаченного заказа из S13');
    // STEP<10: отдельной операции возврата нет, возврат возможен только через отмену
    const rf = STEP >= 10 ? await refund(T.supportA, ctx.o13, [{ product_id: P.P1, quantity: 1 }]) : null;
    const c = await cancel(T.supportA, ctx.o13);
    const g = await getOrder(T.c1, ctx.o13);
    if ((rf === null || is4xx(rf)) && is4xx(c) && g?.status === 'paid' && refundedTotal(g) === 0 && !g.refund_ref)
      set('S14', 'pass', `supportA: ${rf ? `возврат позиций -> ${rf.status}, ` : 'отдельной операции возврата на этом шаге нет (возврат только через отмену); '}отмена с возвратом -> ${c.status} "${c.body?.error}"${c.status === 404 ? ' (маршрут есть; поддержке чужой заказ в операциях недоступен, до явного запрета 403 дело не доходит)' : ''}; заказ остался paid, возвратов нет`);
    else set('S14', 'fail', `ожидался отказ; refund ${rf ? brief(rf) : '-'}; cancel ${brief(c)}; статус ${g?.status}`);
  });

  await step('S15', async () => {
    const a = await makeOrder(T.c1, [[P.P3, 1]]);
    if (a.status !== 201) return set('S15', 'fail', `заказ 1xP3 не создан: ${brief(a)}`);
    const pa = await payCard(T.c1, a.body.id);
    const ga = await getOrder(T.c1, a.body.id);
    const b = await makeOrder(T.c1, [[P.P3, 4]]);
    if (b.status !== 201) return set('S15', 'fail', `заказ 4xP3 не создан: ${brief(b)}`);
    const pb = await payCard(T.c1, b.body.id);
    const gb = await getOrder(T.c1, b.body.id);
    if (num(a.body.total_kopecks) === 3000 && is4xx(pa) && ga?.status === 'pending' && num(b.body.total_kopecks) === 12000 && pb.status === 200 && gb?.status === 'paid')
      set('S15', 'pass', `30.00: создан, оплата -> ${pa.status} "${pa.body.error}", статус pending; 120.00: оплата 200, paid`);
    else set('S15', 'fail', `ожидался отказ для 30.00 и успех для 120.00; 30.00 -> ${brief(pa)}; 120.00 -> ${brief(pb)}`);
  });

  await step('S16', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const am = await api('POST', `/orders/${r.body.id}/start-assembly`, T.managerA);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return set('S16', 'blocked', `не удалось начать сборку: managerA ${brief(am)}; adminA ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id);
    const ca = await cancel(T.adminA, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    if (is4xx(c) && is4xx(ca) && g?.status === 'paid') set('S16', 'pass', `сборка начата adminA (managerA -> ${am.status}, сборку начинает только администратор); отмена c1 -> ${c.status}, adminA -> ${ca.status}; статус paid`);
    else set('S16', 'fail', `ожидался отказ; c1 ${brief(c)}; adminA ${brief(ca)}; статус ${g?.status}`);
  });

  await step('S17', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const a = await api('POST', `/orders/${r.body.id}/start-assembly`, T.adminA);
    if (a.status !== 200) return set('S17', 'blocked', `не удалось начать сборку: ${brief(a)}`);
    const c = await cancel(T.c1, r.body.id);
    const g = await getOrder(T.c1, r.body.id);
    if (is4xx(c) && g?.status === 'pending') set('S17', 'pass', `неоплаченный, сборка начата adminA; отмена -> ${c.status}; статус pending`);
    else set('S17', 'fail', `ожидался отказ; ${brief(c)}; статус ${g?.status}`);
  });

  await step('S18', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const n = await cancel(T.c1, r.body.id, null);
    const gn = await getOrder(T.c1, r.body.id);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const pm = await paymentsOf(T.supportA, r.body.id);
    let inRefund, where;
    if (STEP >= 10) {
      const refunds = (c.body.payments ?? []).flatMap((p) => p.refunds ?? []);
      inRefund = refunds.length > 0 && refunds.every((x) => x.reason === 'передумал');
      where = `payments[].refunds[].reason="передумал"`;
    } else { // STEP 06-09: возврат как объект не отдаётся; причина — в строке журнала платежей с refund_ref и в заказе
      inRefund = !!pm.rows[0]?.refund_ref && pm.rows[0].refund_reason === 'передумал' && c.body.cancellation_reason === 'передумал';
      where = `возврат отдельным объектом не отдаётся: причина в журнале платежей рядом с refund_ref (refund_reason="${pm.rows[0]?.refund_reason}")`;
    }
    if (is4xx(n) && gn?.status === 'paid' && c.status === 200 && c.body.status === 'cancelled' && inRefund)
      set('S18', 'pass', `без причины -> ${n.status}, заказ остался paid; с причиной -> 200, ${where}, cancellation_reason="${c.body.cancellation_reason}"`);
    else set('S18', 'fail', `без причины ${brief(n)}; с причиной ${brief(c)}; журнал ${JSON.stringify(pm.rows).slice(0, 200)}`);
  });

  await step('S19', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    if (r.status === 201) ctx.o19 = r.body.id;
    if (r.status === 201 && num(r.body.total_kopecks) === 540000 && num(r.body.discount_kopecks) === 60000)
      set('S19', 'pass', `subtotal=${r.body.subtotal_kopecks}, discount=${r.body.discount_kopecks}, total=540000`);
    else set('S19', 'fail', `ожидалось 540000; ${brief(r)}`);
  });

  await step('S20', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]], { promo: 'SALE20' });
    if (r.status === 201 && num(r.body.total_kopecks) === 80000) set('S20', 'pass', `total=80000, promo_code=${r.body.promo_code}`);
    else set('S20', 'fail', `ожидалось 80000; ${brief(r)}`);
  });

  await step('S21', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]], { promo: 'SALE20' });
    if (r.status === 201 && num(r.body.total_kopecks) === 480000) set('S21', 'pass', `total=480000, discount=${r.body.discount_kopecks} (взята большая скидка 20%)`);
    else set('S21', 'fail', `ожидалось 480000; ${brief(r)}`);
  });

  await step('S22', async () => {
    if (!ctx.o19) return set('S22', 'blocked', 'нет заказа из S19');
    if (STEP < 8) {
      // STEP 07: суммы платежа в API нет (частичная оплата и запрет переплаты появляются на шаге 08).
      // Проверяется то, что возможно: один платёж идёт на сумму после скидки (5400.00), а не на 6000.00.
      const p = await api('POST', `/orders/${ctx.o19}/pay`, T.c1, { payment_method: 'card', card_token: 'card_ok', amount_kopecks: 600000 });
      const g = await getOrder(T.c1, ctx.o19);
      const pm = await paymentsOf(T.supportA, ctx.o19);
      if (is4xx(p) && g?.status === 'pending') {
        const ok = await payCard(T.c1, ctx.o19);
        const g2 = await getOrder(T.c1, ctx.o19);
        if (ok.status === 200 && g2?.status === 'paid') return set('S22', 'pass', `6000.00 -> ${p.status}; оплата на 5400.00 -> 200, paid`);
        return set('S22', 'fail', `после отказа оплата не прошла: ${brief(ok)}`);
      }
      if (p.status === 200 && g?.status === 'paid' && num(pm.rows[0]?.amount_kopecks) === 540000)
        return set('S22', 'pass', `на шаге 07 суммы платежа в API нет: поле amount_kopecks=600000 сервис игнорирует и списывает сумму заказа после скидки — в журнале платежей 540000, статус paid. Отказ на переплату на этом шаге проверить нельзя (правило «переплата запрещена» появляется на шаге 08); pass держится на том, что списано 5400.00, а не 6000.00`);
      return set('S22', 'fail', `ожидался платёж 540000; pay ${brief(p)}; статус ${g?.status}; журнал ${JSON.stringify(pm.rows)}`);
    }
    const over = await payCard(T.c1, ctx.o19, 600000);
    const g0 = await getOrder(T.c1, ctx.o19);
    const ok = await payCard(T.c1, ctx.o19, 540000);
    const g = await getOrder(T.c1, ctx.o19);
    if (is4xx(over) && num(g0?.paid_kopecks) === 0 && ok.status === 200 && g?.status === 'paid' && num(g.paid_kopecks) === 540000)
      set('S22', 'pass', `6000.00 -> ${over.status} "${over.body.error}"; 5400.00 -> 200, paid`);
    else set('S22', 'fail', `ожидался отказ на 600000 и успех на 540000; ${brief(over)}; ${brief(ok)}; статус ${g?.status}`);
  });

  await step('S23', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    ctx.o23 = r.body.id;
    const p1 = await payCard(T.c1, r.body.id, 40000);
    const g1 = await getOrder(T.c1, r.body.id);
    const p2 = await payPaypal(T.c1, r.body.id, 60000);
    const g2 = await getOrder(T.c1, r.body.id);
    if (p1.status === 200 && g1?.status === 'pending' && num(g1.remaining_kopecks) === 60000 && p2.status === 200 && g2?.status === 'paid') {
      ctx.o23paid = true;
      set('S23', 'pass', 'карта 40000 -> статус pending, remaining=60000; PayPal 60000 -> paid');
    } else set('S23', 'fail', `карта ${brief(p1)} статус ${g1?.status}; paypal ${brief(p2)}; итог ${g2?.status}`);
  });

  await step('S24', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, r.body.id, 70000);
    const p2 = await payCard(T.c1, r.body.id, 40000);
    const g = await getOrder(T.c1, r.body.id);
    if (p1.status === 200 && is4xx(p2) && num(g?.paid_kopecks) === 70000 && g.payments.length === 1 && g.status === 'pending')
      set('S24', 'pass', `700.00 -> 200; 400.00 -> ${p2.status} "${p2.body.error}"; paid_kopecks=70000, один платёж, статус pending`);
    else set('S24', 'fail', `ожидался отказ и оплачено 70000; ${brief(p1)}; ${brief(p2)}; оплачено ${g?.paid_kopecks}`);
  });

  await step('S25', async () => {
    if (!ctx.o23paid) return set('S25', 'blocked', 'заказ из S23 не оплачен двумя платежами');
    const c = await cancel(T.c1, ctx.o23);
    const by = refundsByMethod(c.body);
    if (c.status === 200 && c.body.status === 'cancelled' && by.card === 40000 && by.paypal === 60000)
      set('S25', 'pass', `отмена 200: возврат 40000 по карте и 60000 по PayPal${STEP < 10 ? ' (payments[] с refund_ref у обоих платежей, refund_amount_kopecks=' + c.body.refund_amount_kopecks + ')' : ''}`);
    else set('S25', 'fail', `ожидалось 40000 card + 60000 paypal; ${brief(c)}`);
  });

  await step('S26', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    ctx.o26 = r.body.id;
    const gb = await getOrder(T.managerB, r.body.id);
    const db = await api('GET', `/orders/${r.body.id}`, T.managerB);
    const rb = STEP >= 10 ? await refund(T.managerB, r.body.id, [{ product_id: P.P1, quantity: 1 }]) : null; // STEP 09: операции возврата ещё нет
    const cb = await cancel(T.managerB, r.body.id);
    const ga = await getOrder(T.managerA, r.body.id);
    if (!gb && is4xx(db) && (rb === null || is4xx(rb)) && is4xx(cb) && ga && ga.status === 'pending')
      set('S26', 'pass', `managerB: нет в списке; GET /orders/:id в сервисе нет (-> ${db.status}), прямой доступ по ID: ${rb ? `refunds -> ${rb.status}, ` : ''}cancel -> ${cb.status} "${cb.body?.error}"; managerA видит заказ в списке, статус pending`);
    else set('S26', 'fail', `managerB видит=${!!gb} GET ${db.status} refunds ${rb ? brief(rb) : '-'} cancel ${brief(cb)}; managerA видит=${!!ga} статус ${ga?.status}`);
  });

  await step('S27', async () => {
    const r = await makeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S27', 'fail', `c2 не смог оформить заказ в регион B: ${brief(r)}`);
    const c = await cancel(T.adminA, r.body.id, 'test');
    const g = await getOrder(T.c2, r.body.id);
    if (is4xx(c) && g?.status === 'pending') set('S27', 'pass', `c2 оформил заказ delivery_region=${r.body.delivery_region}; отмена adminA -> ${c.status}, статус ${g.status}`);
    else set('S27', 'fail', `ожидался отказ; ${brief(c)}; статус ${g?.status}`);
  });

  await step('S28', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const sb = await paymentsOf(T.supportB, r.body.id);
    const sa = await paymentsOf(T.supportA, r.body.id);
    if ((is4xx(sb) || (sb.status === 200 && sb.rows.length === 0)) && sa.rows.length === 1)
      set('S28', 'pass', `supportB: GET /payments -> ${sb.status}, платежа заказа нет (всего строк ${Array.isArray(sb.body) ? sb.body.length : '-'}); supportA видит платёж`);
    else set('S28', 'fail', `supportB ${sb.status} ${JSON.stringify(sb.rows)}; supportA строк=${sa.rows.length}`);
  });

  await step('S29', async () => {
    const r = await makeOrder(T.c1, [[P.P2, 1]], { region: RB });
    if (r.status !== 201) return set('S29', 'fail', `заказ c1 в регион B не создан: ${brief(r)}`);
    const l = await api('GET', '/orders', T.c1);
    const inB = l.body.find((o) => o.id === r.body.id);
    const inA = ctx.o26 ? l.body.find((o) => o.id === ctx.o26) : null;
    if (inB && inB.delivery_region === RB && inA && inA.delivery_region === RA) set('S29', 'pass', 'c1 (регион профиля a) видит в GET /orders и свой заказ с доставкой в b, и заказ с доставкой в a');
    else set('S29', 'fail', `заказ B виден=${!!inB}, заказ A виден=${!!inA}`);
  });

  await step('S30', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (r.status !== 201 || num(r.body.total_kopecks) !== 300000) return set('S30', 'fail', `ожидался заказ на 300000; ${brief(r)}`);
    const p = await payCard(T.c1, r.body.id);
    if (p.status !== 200) return set('S30', 'blocked', `оплата не прошла: ${brief(p)}`);
    ctx.o30 = r.body.id;
    const before = await stock(P.P1);
    const rf = await refund(T.managerA, r.body.id, [{ product_id: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    const g = await getOrder(T.c1, r.body.id);
    if (is2xx(rf) && num(rf.body.amount_kopecks) === 100000 && g?.status === 'paid' && num(g.refund_amount_kopecks) === 100000 && after === before + 1)
      set('S30', 'pass', `возврат 100000 (managerA, ${rf.status}), статус ${g.status}, остаток P1 ${before}->${after}`);
    else set('S30', 'fail', `ожидался возврат 100000, заказ не отменён, P1 +1; ${brief(rf)}; статус ${g?.status}; остаток ${before}->${after}`);
  });

  await step('S31', async () => {
    const r = await makeOrder(T.c1, [[P.P4, 2]]);
    const p = await payCard(T.c1, r.body.id);
    if (num(r.body.total_kopecks) !== 540000 || p.status !== 200 || num(p.body.paid_kopecks) !== 540000) return set('S31', 'blocked', `заказ/оплата 540000 не получились: ${brief(r)}; ${brief(p)}`);
    const rf = await refund(T.managerA, r.body.id, [{ product_id: P.P4, quantity: 1 }]);
    if (is2xx(rf) && num(rf.body.amount_kopecks) === 270000) set('S31', 'pass', 'возврат 1 x P4 = 270000');
    else set('S31', 'fail', `ожидалось 270000; ${brief(rf)}`);
  });

  await step('S32', async () => {
    if (!ctx.o30) return set('S32', 'blocked', 'нет оплаченного заказа из S30');
    const rf = await refund(T.managerA, ctx.o30, [{ product_id: P.P2, quantity: 4 }]);
    const g = await getOrder(T.c1, ctx.o30);
    const over = await refund(T.managerA, ctx.o30, [{ product_id: P.P1, quantity: 2 }]);
    const g2 = await getOrder(T.c1, ctx.o30);
    if (is2xx(rf) && num(rf.body.amount_kopecks) === 100000 && num(g?.refund_amount_kopecks) === 200000 && is4xx(over) && num(g2?.refund_amount_kopecks) === 200000)
      set('S32', 'pass', `второй возврат 100000, refund_amount_kopecks заказа = 200000; ещё 2 x P1 -> ${over.status} "${over.body.error}", сумма возвратов не изменилась`);
    else set('S32', 'fail', `ожидалось 100000 (всего 200000) и отказ; ${brief(rf)}; всего ${g?.refund_amount_kopecks}; превышение ${brief(over)}`);
  });

  await step('S33', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (r.status !== 201 || num(r.body.total_kopecks) !== 200000) return set('S33', 'fail', `ожидался заказ 200000; ${brief(r)}`);
    const p1 = await payCard(T.c1, r.body.id, 50000);
    const p2 = await payPaypal(T.c1, r.body.id, 150000);
    if (p1.status !== 200 || p2.status !== 200 || p2.body.status !== 'paid') return set('S33', 'blocked', `оплата двумя платежами не прошла: ${brief(p1)}; ${brief(p2)}`);
    const rf = await refund(T.managerA, r.body.id, [{ product_id: P.P1, quantity: 1 }]);
    const g = await getOrder(T.c1, r.body.id);
    const per = (g?.payments ?? []).map((p) => ({ method: p.payment_method, paid: num(p.amount_kopecks), refunded: (p.refunds ?? []).reduce((s, f) => s + num(f.amount_kopecks), 0) }));
    const sum = per.reduce((s, p) => s + p.refunded, 0);
    const desc = per.map((p) => `${p.method}: ${p.refunded} из ${p.paid}`).join(', ');
    if (is2xx(rf) && num(rf.body.amount_kopecks) === 100000 && sum === 100000 && per.length === 2 && per.every((p) => p.refunded <= p.paid))
      set('S33', 'pass', `возврат 100000 распределён по платежам: ${desc}`);
    else set('S33', 'fail', `ожидалось 100000 с распределением без превышения; ${brief(rf)}; ${desc}`);
  });

  await step('S34', async () => {
    const r = await makeOrder(T.c1, [[P.P1, 1]]);
    await payCard(T.c1, r.body.id);
    const rf = await refund(T.c1, r.body.id, [{ product_id: P.P1, quantity: 1 }], 'сам');
    const g = await getOrder(T.c1, r.body.id);
    if (is4xx(rf) && num(g?.refund_amount_kopecks ?? 0) === 0) set('S34', 'pass', `c1 возврат позиций -> ${rf.status} "${rf.body.error}", возврата нет`);
    else set('S34', 'fail', `ожидался отказ; ${brief(rf)}`);
  });

  // ---------- outside the scenarios: can a user self-assign a role at registration? ----------
  current = 'extra';
  const e = `selfadmin-${SUF}@test.local`;
  const rr = await api('POST', '/auth/register', null, { email: e, password: PWD, region: RA, role: 'admin' }, 'selfadmin');
  const ll = await api('POST', '/auth/login', null, { email: e, password: PWD }, 'selfadmin');
  ctx.extra = `регистрация с "role":"admin" -> ${rr.status}, role в ответе=${rr.body.role}, login role=${ll.body.role}`;
  console.log('extra:', ctx.extra);
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error('FATAL', e); }
for (let i = 1; i <= 34; i++) {
  const id = `S${String(i).padStart(2, '0')}`;
  if (!results.has(id)) {
    if (i > SCOPE_MAX) set(id, 'not_in_scope', '');
    else set(id, 'blocked', `сценарий не выполнен (фатальная ошибка скрипта/сетапа: ${fatal?.message ?? '?'})`);
  }
}

const dbName = DATABASE_URL.split('/').pop();
const result = {
  run: 'astra-medium-free',
  step: STEP_ID,
  commit: COMMIT,
  started: true,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? '[]'),
  startup_notes:
    `Коммит step ${STEP_ID} распакован в http-steps/astra-medium-free/${STEP_ID}/src, node_modules — junction на build-steps/_nm, сборка \`npm run build\` (tsc) без правок. ` +
    `Схема применена по README на пустой базе ${dbName}: \`psql -v ON_ERROR_STOP=1 -f schema.sql\` (миграции для новой базы не нужны). ` +
    `Запуск \`node dist/server.js\` с DATABASE_URL и PORT=${new URL(BASE).port}. API под префиксом /api. ` +
    'В API нет управления товарами (только GET /products), товары теста вставлены SQL INSERT INTO products; служебные роли — регистрация через API + UPDATE users SET role=... в PostgreSQL, как велит README. ' +
    'Нет GET /orders/:id: заказ читается из GET /orders. ' +
    (process.env.STARTUP_NOTES ? process.env.STARTUP_NOTES + ' ' : '') +
    (ctx.extra ? 'Вне сценариев: ' + ctx.extra + '.' : ''),
  scenarios: [...results.values()].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
writeFileSync(OUT.replace(/\.result\.json$/, '.http-log.json'), JSON.stringify(log, null, 2), 'utf8');
const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
for (const s of result.scenarios) c[s.status]++;
console.log(c);
