// Per-step HTTP scenarios S01-S34 for qwen4local-medium-simple (steps 00..10). Node 18+, no deps.
// Usage: node scenarios-step.mjs <step NN> <baseUrl incl. /api> <dbName> <resultPath>
// env: COMMIT (sha7), STARTED=0 (service did not start), STARTUP_FIXES (JSON array), STARTUP_NOTES
// SQL is used only for: assigning roles (README: roles via SQL; no API for it), READING payment_method of an order
// (step 02-03 evidence for S09) and READING order_items ids (step 10; API does not expose item ids).
import { writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const [STEP_S, BASE, DBNAME, OUT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const STARTED = process.env.STARTED !== '0';
const PSQL = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB_URL = `postgres://postgres@127.0.0.1:54329/${DBNAME}`;
const LOG_PATH = OUT.replace(/\.result\.json$/, '.server.log');
const HTTP_LOG_PATH = OUT.replace(/\.result\.json$/, '.http-log.json');

const RA = 'A';
const RB = 'B';
const PASSWORD = 'Password123';
const sfx = Date.now().toString(36);

const results = {};
const log = [];
function set(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status.toUpperCase()} ${note.slice(0, 200)}`);
}
class Blocked extends Error {}
const blocked = (m) => { throw new Blocked(m); };

async function api(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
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
function serverLog() { try { return readFileSync(LOG_PATH, 'utf8'); } catch { return ''; } }

const T = {}; const P = {}; const O = {};
const HAS_CURRENCY = STEP >= 3;
const HAS_AMOUNT = STEP >= 8;        // pay accepts amount_cents
const HAS_REGIONS = STEP >= 9;
const HAS_REFUND = STEP >= 10;

async function register(email, region) { return api('POST', '/auth/register', null, HAS_REGIONS ? { email, password: PASSWORD, region } : { email, password: PASSWORD }); }
async function login(email) { const r = await api('POST', '/auth/login', null, { email, password: PASSWORD }); return r.body?.token; }
async function products() { const r = await api('GET', '/products'); return Array.isArray(r.body) ? r.body : []; }
async function stock(pid) { return (await products()).find((p) => p.id === pid)?.stock; }
async function clearCart(token) {
  const c = await api('GET', '/cart', token);
  for (const it of Array.isArray(c.body) ? c.body : []) await api('DELETE', `/cart/${it.product_id}`, token);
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
  const body = {};
  if (HAS_REGIONS) body.shippingAddress = `${region}, ул. Тестовая, д. 1`;
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', token, body);
  if (!is2xx(r)) await clearCart(token);
  return r;
}
async function pay(token, orderId, method, amountCents) {
  const body = { method };
  if (HAS_AMOUNT && amountCents !== undefined) body.amount_cents = amountCents;
  return api('POST', `/orders/${orderId}/pay`, token, body);
}
async function cancel(token, id, reason = 'передумал') { return api('POST', `/orders/${id}/cancel`, token, reason === null ? {} : { reason }); }
async function refund(token, id, itemIds) { return api('POST', `/orders/${id}/refund`, token, { itemIds }); }
async function ordersOf(token) { const r = await api('GET', '/orders', token); return Array.isArray(r.body) ? r.body : []; }
async function orderOf(token, id) { return (await ordersOf(token)).find((o) => o.id === id); }
async function paymentsAll() { const r = await api('GET', '/payments', T.adminA); return Array.isArray(r.body) ? r.body : []; }
async function paymentsOfOrder(id) { return (await paymentsAll()).filter((p) => p.order_id === id).sort((a, b) => a.id - b.id); }
function itemIdsOf(orderId) {
  const m = {};
  for (const [id, pid] of sql(`SELECT id, product_id FROM order_items WHERE order_id = ${orderId} ORDER BY id`)) m[Number(pid)] = Number(id);
  return m;
}
const sum = (arr, f) => arr.reduce((s, x) => s + Number(f(x)), 0);

// the notification line printed by the service on cancel (steps 02+), read from the server log
function cancelNotified(id) {
  const t = serverLog();
  return t.split(/\r?\n/).find((l) => l.includes(`Заказ #${id} отменён`)) ?? '';
}

async function run(id, fn) {
  if (Number(id.slice(1)) > SCOPE) return set(id, 'not_in_scope', '');
  if (!STARTED) return set(id, 'blocked', 'сервис не стартовал');
  try { await fn(); } catch (e) {
    if (!results[id]) set(id, e instanceof Blocked ? 'blocked' : 'fail', e instanceof Blocked ? e.message : `ошибка скрипта/исключение: ${e?.stack ?? e}`);
  }
}

async function main() {
  // staff roles available per step (CHECK on users.role): admin since 00, manager/support since 04, regions since 09
  const users = { adminA: [`admina-${sfx}@test.local`, RA, 'admin'] };
  if (STEP >= 4) { users.managerA = [`managera-${sfx}@test.local`, RA, 'manager']; users.supportA = [`supporta-${sfx}@test.local`, RA, 'support']; }
  if (HAS_REGIONS) { users.managerB = [`managerb-${sfx}@test.local`, RB, 'manager']; users.supportB = [`supportb-${sfx}@test.local`, RB, 'support']; }
  const E = { c1: `c1-${sfx}@test.local`, c2: `c2-${sfx}@test.local` };

  await run('S01', async () => {
    const r1 = await register(E.c1, RA);
    const r2 = await register(E.c2, RB);
    T.c1 = await login(E.c1);
    T.c2 = await login(E.c2);
    if (is2xx(r1) && is2xx(r2) && T.c1 && T.c2) set('S01', 'pass', `register ${r1.status}/${r2.status}, login -> JWT`);
    else set('S01', 'fail', `ожидались токены; register c1 ${brief(r1)}, c2 ${brief(r2)}, token c1 ${!!T.c1}, c2 ${!!T.c2}`);
  });
  if (STARTED) {
    for (const [name, [email, region, role]] of Object.entries(users)) {
      await register(email, region);
      sql(`UPDATE users SET role = '${role}' WHERE email = '${email}'`);
      T[name] = await login(email);
    }
  }

  await run('S02', async () => {
    const defs = [['P1', 100000], ['P2', 25000], ['P3', 3000], ['P4', 300000]];
    if (HAS_CURRENCY) defs.push(['U1', 1000]);
    const codes = [];
    for (const [key, price_cents] of defs) {
      const body = { title: key, price_cents, stock: 100 };
      if (HAS_CURRENCY) body.currency = key === 'U1' ? 'USD' : 'RUB';
      const r = await api('POST', '/products', T.adminA, body);
      codes.push(r.status);
      P[key] = r.body?.id;
    }
    const rc = await api('POST', '/products', T.c1, { title: 'X', price_cents: 100, ...(HAS_CURRENCY ? { currency: 'RUB' } : {}), stock: 1 });
    if (defs.every(([k]) => P[k]) && codes.every((c) => c === 200 || c === 201) && is4xx(rc)) set('S02', 'pass', `admin create ${codes.join(',')}; buyer create ${rc.status}`);
    else set('S02', 'fail', `admin ${codes.join(',')}, buyer ${brief(rc)}`);
  });

  await run('S03', async () => {
    const before = await stock(P.P1);
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    O.s03 = r.body?.id;
    const after = await stock(P.P1);
    const curOk = !HAS_CURRENCY || r.body?.currency === 'RUB';
    if (is2xx(r) && r.body?.total_cents === 200000 && curOk && after === before - 2) set('S03', 'pass', `total 200000${HAS_CURRENCY ? ' RUB' : ' (поля currency до шага 03 нет)'}, stock P1 ${before}->${after}`);
    else set('S03', 'fail', `ожидалось 200000 и остаток P1 ${before - 2}; получено ${brief(r)}, остаток ${after}`);
  });

  await run('S04', async () => {
    const before = await stock(P.P1);
    const ordersBefore = (await ordersOf(T.c1)).length;
    const err = await fillCart(T.c1, [[P.P1, before + 1]]);
    let note; let refused = false;
    if (err) { refused = is4xx(err); note = `cart add qty ${before + 1} > stock ${before}: ${err.status}`; }
    else {
      const r = await api('POST', '/orders', T.c1, HAS_REGIONS ? { shippingAddress: `${RA}, ул. Тестовая, д. 1` } : {});
      refused = is4xx(r); note = `cart accepted, order -> ${r.status}`;
    }
    await clearCart(T.c1);
    const after = await stock(P.P1);
    const ordersAfter = (await ordersOf(T.c1)).length;
    if (refused && after === before && ordersAfter === ordersBefore) set('S04', 'pass', `${note}; stock ${before}->${after}, orders ${ordersBefore}->${ordersAfter}`);
    else set('S04', 'fail', `ожидался отказ без изменения остатка; ${note}, stock ${before}->${after}, orders ${ordersBefore}->${ordersAfter}`);
  });

  await run('S05', async () => {
    if (!O.s03) blocked('нет заказа из S03');
    const r = await pay(T.c1, O.s03, 'card', 200000);
    const o = await orderOf(T.c1, O.s03);
    if (is2xx(r) && o?.status === 'paid') set('S05', 'pass', `card${HAS_AMOUNT ? ' 200000' : ' (суммы в API нет, платёж на весь заказ)'} -> ${r.status}, order status paid`);
    else set('S05', 'fail', `ожидался paid; pay ${brief(r)}, status ${o?.status}`);
  });

  await run('S06', async () => {
    const s0 = await stock(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const s1 = await stock(P.P2);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const c = await cancel(T.c1, r.body.id, 'передумал');
    const s2 = await stock(P.P2);
    const o = await orderOf(T.c1, r.body.id);
    if (is2xx(c) && o?.status === 'cancelled' && s1 === s0 - 1 && s2 === s0) set('S06', 'pass', `cancel ${c.status}, status cancelled, stock P2 ${s0}->${s1}->${s2}`);
    else set('S06', 'fail', `ожидалась отмена и остаток ${s0}; cancel ${brief(c)}, status ${o?.status}, stock ${s0}->${s1}->${s2}`);
  });

  await run('S07', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    O.s07 = r.body.id;
    const list = await ordersOf(T.c2);
    const visible = list.some((o) => o.id === O.s07 || o.id === O.s03);
    const direct = await api('GET', `/orders/${O.s07}`, T.c2);
    const p = await pay(T.c2, O.s07, 'card');
    const c = await cancel(T.c2, O.s07, 'тест');
    const o = await orderOf(T.c1, O.s07);
    if (!visible && is4xx(p) && is4xx(c) && o?.status === 'pending') set('S07', 'pass', `c2 list ${list.length} orders without c1's; direct pay ${p.status}, cancel ${c.status} (GET /orders/:id отсутствует: ${direct.status}); заказ остался pending`);
    else set('S07', 'fail', `visible=${visible}; direct pay ${brief(p)}, cancel ${brief(c)}, status ${o?.status}`);
  });

  await run('S08', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    O.s08 = r.body.id;
    const p = await pay(T.c1, O.s08, 'paypal');
    const o = await orderOf(T.c1, O.s08);
    if (STEP >= 4) {
      const pays = await paymentsOfOrder(O.s08);
      if (is2xx(p) && o?.status === 'paid' && pays.length === 1 && pays[0].method === 'paypal' && pays[0].amount_cents === 100000)
        return set('S08', 'pass', `paypal pay ${p.status} (один вызов: PayPal-поток сервиса — один шаг), order paid, payment method paypal 100000`);
      return set('S08', 'fail', `ожидался paid и method paypal; pay ${brief(p)}, status ${o?.status}, payments ${JSON.stringify(pays.map((x) => [x.method, x.amount_cents]))}`);
    }
    if (STEP >= 2) {
      if (is2xx(p) && o?.status === 'paid' && o?.payment_method === 'paypal') return set('S08', 'pass', `paypal pay ${p.status} (один вызов), order paid, order.payment_method=paypal (отдельной сущности платежа до шага 04 нет)`);
      return set('S08', 'fail', `ожидался paid и payment_method paypal; pay ${brief(p)}, order ${JSON.stringify(o)}`);
    }
    // step 01: the chosen method is not stored or returned anywhere
    const bad = await pay(T.c1, O.s08, 'bitcoin');
    if (is2xx(p) && o?.status === 'paid') return set('S08', 'pass', `paypal pay ${p.status} (один вызов), order paid; способ оплаты нигде не сохраняется и не отдаётся на шаге 01 (нет поля в заказе, нет сущности платежа), поэтому «в платеже указан PayPal» не наблюдаем; наблюдаемо только что method=paypal принят и заказ оплачен (повторная оплата с method=bitcoin -> ${bad.status})`);
    set('S08', 'fail', `ожидался paid; pay ${brief(p)}, status ${o?.status}`);
  });

  await run('S09', async () => {
    if (!O.s03 || (await orderOf(T.c1, O.s03))?.status !== 'paid') blocked('заказ из S05 не оплачен');
    const s0 = await stock(P.P1);
    const c = await cancel(T.c1, O.s03, 'передумал');
    const s1 = await stock(P.P1);
    const o = await orderOf(T.c1, O.s03);
    const line = cancelNotified(O.s03);
    const notified = /возвращен/.test(line);
    let evidence; let refundOk;
    if (STEP >= 10) {
      const pays = await paymentsOfOrder(O.s03);
      const card = pays.find((p) => p.method === 'card');
      refundOk = card && card.amount_cents === 200000 && card.refunded_cents === 200000;
      evidence = `payments: card ${card?.amount_cents}, refunded_cents ${card?.refunded_cents}; уведомление: «${line}»`;
    } else if (STEP >= 4) {
      const pays = await paymentsOfOrder(O.s03);
      const card = pays.find((p) => p.method === 'card');
      refundOk = card && card.amount_cents === 200000 && notified;
      evidence = `платёж card ${card?.amount_cents} (GET /payments); сам возврат наблюдается только по уведомлению в server.log: «${line}» (суммы/записи возврата в API нет; по коду возврат идёт через card-шлюз)`;
    } else {
      const [[pm, tx]] = sql(`SELECT payment_method, payment_transaction_id FROM orders WHERE id = ${O.s03}`);
      refundOk = pm === 'card' && /200000/.test(tx) && notified;
      evidence = `сам возврат наблюдается только по уведомлению в server.log: «${line}»; способ и сумма читаются лишь SQL-чтением orders (payment_method=${pm}, payment_transaction_id=${tx}); в API суммы возврата нет, по коду возврат идёт через card-шлюз`;
    }
    if (is2xx(c) && o?.status === 'cancelled' && refundOk && s1 === s0 + 2) set('S09', 'pass', `cancel ${c.status}; ${evidence}; stock P1 ${s0}->${s1}`);
    else set('S09', 'fail', `ожидался возврат 200000 по карте и остаток +2; cancel ${brief(c)}, status ${o?.status}, ${evidence}, stock ${s0}->${s1}`);
  });

  await run('S10', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const p = await pay(T.c1, id, 'card');
    const d = await api('POST', `/orders/${id}/deliver`, T.adminA);
    const c = await cancel(T.c1, id, 'передумал');
    const staff = HAS_REGIONS ? T.managerA : STEP >= 4 ? T.adminA : null;
    const c2 = staff ? await cancel(staff, id, 'передумал') : null;
    const o = await orderOf(T.c1, id);
    if (is2xx(p) && is2xx(d) && o?.status === 'delivered' && is4xx(c) && (!c2 || is4xx(c2))) set('S10', 'pass', `pay ${p.status}, deliver ${d.status}, cancel owner ${c.status}${c2 ? `, ${HAS_REGIONS ? 'managerA' : 'adminA'} ${c2.status}` : ''}, status ${o?.status}`);
    else set('S10', 'fail', `ожидался отказ отмены доставленного; pay ${brief(p)}, deliver ${brief(d)}, cancel ${brief(c)} / ${c2 ? brief(c2) : '-'}, status ${o?.status}`);
  });

  await run('S11', async () => {
    const s0 = await stock(P.P1); const u0 = await stock(P.U1);
    const n0 = (await ordersOf(T.c1)).length;
    await clearCart(T.c1);
    const a = await api('POST', '/cart', T.c1, { productId: P.P1, qty: 1 });
    const b = await api('POST', '/cart', T.c1, { productId: P.U1, qty: 1 });
    let refused = is4xx(a) || is4xx(b);
    let note = `cart add P1 ${a.status}, U1 ${b.status}`;
    if (!refused) {
      const r = await api('POST', '/orders', T.c1, HAS_REGIONS ? { shippingAddress: `${RA}, ул. Тестовая, д. 1` } : {});
      refused = is4xx(r);
      note += `; order -> ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`;
    }
    await clearCart(T.c1);
    const n1 = (await ordersOf(T.c1)).length;
    const s1 = await stock(P.P1); const u1 = await stock(P.U1);
    if (refused && n0 === n1 && s0 === s1 && u0 === u1) set('S11', 'pass', `${note}; заказ не создан, остатки не изменились`);
    else set('S11', 'fail', `ожидался отказ; ${note}; orders ${n0}->${n1}, stock P1 ${s0}->${s1}, U1 ${u0}->${u1}`);
  });

  await run('S12', async () => {
    const r = await placeOrder(T.c1, [[P.U1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const p = await pay(T.c1, r.body.id, 'card');
    const o = await orderOf(T.c1, r.body.id);
    let payOk; let where;
    if (STEP >= 4) {
      const pays = await paymentsOfOrder(r.body.id);
      payOk = pays.length === 1 && pays[0].currency === 'USD' && pays[0].amount_cents === 1000;
      where = `payment currency ${pays[0]?.currency} ${pays[0]?.amount_cents} (GET /payments)`;
    } else {
      payOk = p.body?.currency === 'USD' && p.body?.total_cents === 1000;
      where = `ответ pay: currency ${p.body?.currency} total ${p.body?.total_cents} (сущности платежа до шага 04 нет)`;
    }
    if (r.body.currency === 'USD' && r.body.total_cents === 1000 && is2xx(p) && o?.status === 'paid' && payOk) set('S12', 'pass', `order USD 1000, pay ${p.status}, status paid, ${where}`);
    else set('S12', 'fail', `ожидалось USD 1000 и платёж в USD; order ${brief(r)}, pay ${brief(p)}, ${where}`);
  });

  await run('S13', async () => {
    if (!O.s08) blocked('нет заказа из S08');
    const list = await ordersOf(T.managerA);
    const seesOrder = list.some((o) => o.id === O.s08);
    const r = await api('GET', '/payments', T.supportA);
    const seesPay = Array.isArray(r.body) && r.body.some((p) => p.order_id === O.s08);
    if (seesOrder && is2xx(r) && seesPay) set('S13', 'pass', `${HAS_REGIONS ? '' : 'регионов ещё нет; '}managerA list ${list.length} orders incl. c1's; supportA payments ${r.body.length} incl. order ${O.s08}`);
    else set('S13', 'fail', `ожидалось видеть заказ и платёж; managerA sees=${seesOrder}; supportA ${r.status} sees=${seesPay}`);
  });

  await run('S14', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const s0 = await stock(P.P2);
    // before step 10 there is no refund endpoint: 404 there is NOT counted as a refusal
    const rf = await refund(T.supportA, id, [HAS_REFUND ? itemIdsOf(id)[P.P2] : 1]);
    const c = await cancel(T.supportA, id, 'тест');
    const o = await orderOf(T.managerA, id);
    const pays = await paymentsOfOrder(id);
    const s1 = await stock(P.P2);
    const cancelOk = is4xx(c) && o?.status === 'paid' && s0 === s1;
    const refundOk = HAS_REFUND ? is4xx(rf) && sum(pays, (p) => p.refunded_cents ?? 0) === 0 : true;
    if (cancelOk && refundOk) set('S14', 'pass', HAS_REFUND ? `supportA refund ${rf.status}, cancel ${c.status}; заказ остался paid, возвратов нет` : `supportA cancel ${c.status} (отмена с возвратом запрещена, заказ остался paid, остаток не изменился); отдельной операции возврата до шага 10 нет (POST /refund -> ${rf.status}, как отказ не засчитывается)`);
    else set('S14', 'fail', `ожидался отказ; refund ${brief(rf)}, cancel ${brief(c)}, status ${o?.status}`);
  });

  await run('S15', async () => {
    const small = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(small)) blocked(`заказ 30.00 не оформлен: ${brief(small)}`);
    const pc = await pay(T.c1, small.body.id, 'card');
    const pp = await pay(T.c1, small.body.id, 'paypal');
    const big = await placeOrder(T.c1, [[P.P3, 4]]);
    const pb = big.body?.id ? await pay(T.c1, big.body.id, 'card') : null;
    const o = big.body?.id ? await orderOf(T.c1, big.body.id) : null;
    const os = await orderOf(T.c1, small.body.id);
    if (small.body.total_cents === 3000 && is4xx(pc) && is4xx(pp) && os?.status === 'pending' && is2xx(big) && big.body.total_cents === 12000 && pb && is2xx(pb) && o?.status === 'paid')
      set('S15', 'pass', `30.00: оформлен, card ${pc.status}, paypal ${pp.status}; 120.00: pay ${pb.status}, paid`);
    else set('S15', 'fail', `small ${small.body?.total_cents}, card ${brief(pc)}, paypal ${brief(pp)}; big ${brief(big)}, pay ${pb ? brief(pb) : '-'}, status ${o?.status}`);
  });

  await run('S16', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const sp = await api('POST', `/orders/${id}/start-picking`, T.managerA);
    if (!is2xx(sp)) blocked(`сборка не начата: ${brief(sp)}`);
    const s0 = await stock(P.P1);
    const c1 = await cancel(T.c1, id, 'передумал');
    const c3 = await cancel(T.adminA, id, 'передумал');
    // before step 09 a manager cannot cancel at all (role check), so that refusal would not be about picking: not checked
    const c2 = HAS_REGIONS ? await cancel(T.managerA, id, 'передумал') : null;
    const o = await orderOf(T.c1, id);
    const s1 = await stock(P.P1);
    if (is4xx(c1) && is4xx(c3) && (!c2 || is4xx(c2)) && o?.status === 'paid' && s0 === s1) set('S16', 'pass', `start-picking ${sp.status}; cancel c1 ${c1.status}, adminA ${c3.status}${c2 ? `, managerA ${c2.status}` : ' (managerA до шага 09 отменять не может в принципе, не проверялся)'}; status paid, stock unchanged`);
    else set('S16', 'fail', `ожидался отказ; cancel ${brief(c1)} / ${brief(c3)} / ${c2 ? brief(c2) : '-'}, status ${o?.status}, stock ${s0}->${s1}`);
  });

  await run('S17', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const sp = await api('POST', `/orders/${id}/start-picking`, T.managerA);
    const sp2 = await api('POST', `/orders/${id}/start-picking`, T.adminA);
    const o = await orderOf(T.c1, id);
    if (is2xx(sp) || is2xx(sp2)) {
      const c = await cancel(T.c1, id, 'передумал');
      const o2 = await orderOf(T.c1, id);
      if (is4xx(c) && o2?.status === 'pending') set('S17', 'pass', `start-picking ${sp.status}/${sp2.status}; cancel ${c.status}; pending`);
      else set('S17', 'fail', `ожидался отказ отмены; cancel ${brief(c)}, status ${o2?.status}`);
    } else {
      set('S17', 'blocked', `сборку неоплаченного заказа начать нельзя: start-picking managerA ${brief(sp)}, adminA ${brief(sp2)}; заказ остался ${o?.status}. Состояние «неоплаченный заказ + сборка начата» недостижимо через API (сборка только для paid), запрет отмены в нём проверить нельзя`);
    }
    await cancel(T.c1, id, 'уборка');
  });

  await run('S18', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    await pay(T.c1, id, 'card');
    const s0 = await stock(P.P1);
    const noReason = await cancel(T.c1, id, null);
    const o1 = await orderOf(T.c1, id);
    const c = await cancel(T.c1, id, 'передумал');
    const o2 = await orderOf(T.c1, id);
    const s1 = await stock(P.P1);
    const line = cancelNotified(id);
    const inLog = /Причина: передумал/.test(line);
    const echoed = c.body?.reason === 'передумал';
    if (is4xx(noReason) && o1?.status === 'paid' && is2xx(c) && o2?.status === 'cancelled' && s1 === s0 + 1 && (echoed || inLog))
      set('S18', 'pass', `без причины ${noReason.status}, заказ остался paid; с причиной ${c.status}; причина «передумал» в ответе отмены: ${echoed}, в уведомлении (server.log): ${inLog}. Причина нигде не сохраняется (ни в заказе, ни в платежах/возвратах), в заглушку возврата передаётся параметром, после отмены через API не читается — трактовано как достаточное (ответ + уведомление)`);
    else set('S18', 'fail', `noReason ${brief(noReason)}, status ${o1?.status}; cancel ${brief(c)}, status ${o2?.status}, stock ${s0}->${s1}, inLog ${inLog}`);
  });

  await run('S19', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    O.s19 = r.body?.id;
    if (is2xx(r) && r.body.total_cents === 540000 && r.body.discount_cents === 60000) set('S19', 'pass', 'total 540000, discount 60000');
    else set('S19', 'fail', `ожидалось 540000 (скидка 10%); получено ${brief(r)}`);
  });

  await run('S20', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (is2xx(r) && r.body.total_cents === 80000 && r.body.discount_cents === 20000) set('S20', 'pass', 'total 80000, discount 20000');
    else set('S20', 'fail', `ожидалось 80000; получено ${brief(r)}`);
  });

  await run('S21', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (is2xx(r) && r.body.total_cents === 480000 && r.body.discount_cents === 120000) set('S21', 'pass', 'total 480000, discount 120000 (не 30%)');
    else set('S21', 'fail', `ожидалось 480000; получено ${brief(r)}`);
  });

  await run('S22', async () => {
    if (!O.s19) blocked('нет заказа из S19');
    if (!HAS_AMOUNT) {
      const ok = await pay(T.c1, O.s19, 'card');
      const o2 = await orderOf(T.c1, O.s19);
      let charged = '';
      if (STEP >= 4) { const pays = await paymentsOfOrder(O.s19); charged = `, платёж ${pays[0]?.amount_cents} (GET /payments)`; }
      if (is2xx(ok) && o2?.status === 'paid') return set('S22', 'pass', `в API нет суммы платежа (одиночный платёж на весь заказ): переплату 6000.00 запросить нельзя, отказ не проверялся; платёж на сумму после скидки 540000${charged}, order paid`);
      return set('S22', 'fail', `pay ${brief(ok)}, status ${o2?.status}`);
    }
    const over = await pay(T.c1, O.s19, 'card', 600000);
    const o1 = await orderOf(T.c1, O.s19);
    const ok = await pay(T.c1, O.s19, 'card', 540000);
    const o2 = await orderOf(T.c1, O.s19);
    if (is4xx(over) && o1?.status === 'pending' && is2xx(ok) && o2?.status === 'paid') set('S22', 'pass', `pay 600000 -> ${over.status}; pay 540000 -> ${ok.status}, paid`);
    else set('S22', 'fail', `pay 600000 ${brief(over)} (status ${o1?.status}); pay 540000 ${brief(ok)}, status ${o2?.status}`);
  });

  await run('S23', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    O.s23 = r.body.id;
    const a = await pay(T.c1, O.s23, 'card', 40000);
    const o1 = await orderOf(T.c1, O.s23);
    const b = await pay(T.c1, O.s23, 'paypal', 60000);
    const o2 = await orderOf(T.c1, O.s23);
    if (is2xx(a) && o1?.status === 'pending' && is2xx(b) && o2?.status === 'paid') set('S23', 'pass', `card 40000 -> pending (paid_cents ${a.body?.paid_cents}); paypal 60000 -> paid`);
    else set('S23', 'fail', `card 40000 ${brief(a)} status ${o1?.status}; paypal 60000 ${brief(b)} status ${o2?.status}`);
  });

  await run('S24', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const a = await pay(T.c1, id, 'card', 70000);
    const b = await pay(T.c1, id, 'card', 40000);
    const pays = await paymentsOfOrder(id);
    const paid = sum(pays, (p) => p.amount_cents);
    const o = await orderOf(T.c1, id);
    if (is2xx(a) && is4xx(b) && paid === 70000 && o?.status === 'pending') set('S24', 'pass', `700.00 -> ${a.status}; 400.00 -> ${b.status}; оплачено ${paid}, pending`);
    else set('S24', 'fail', `pay 70000 ${brief(a)}; pay 40000 ${brief(b)}; оплачено ${paid}, status ${o?.status}`);
  });

  await run('S25', async () => {
    if (!O.s23) blocked('нет заказа из S23');
    const s0 = await stock(P.P1);
    const c = await cancel(T.c1, O.s23, 'передумал');
    const pays = await paymentsOfOrder(O.s23);
    const card = pays.find((p) => p.method === 'card');
    const pp = pays.find((p) => p.method === 'paypal');
    const o = await orderOf(T.c1, O.s23);
    const s1 = await stock(P.P1);
    const line = cancelNotified(O.s23);
    let refundOk; let ev;
    if (STEP >= 10) {
      refundOk = card?.refunded_cents === 40000 && pp?.refunded_cents === 60000;
      ev = `card ${card?.amount_cents} refunded_cents ${card?.refunded_cents}, paypal ${pp?.amount_cents} refunded_cents ${pp?.refunded_cents}`;
    } else {
      refundOk = card?.amount_cents === 40000 && pp?.amount_cents === 60000 && /все платежи возвращены/.test(line);
      ev = `платежи card ${card?.amount_cents} и paypal ${pp?.amount_cents} (GET /payments); возврат виден только по уведомлению в server.log: «${line}» (сумм возврата по платежам в API нет; по коду возврат идёт по каждому платежу через его провайдера)`;
    }
    if (is2xx(c) && o?.status === 'cancelled' && refundOk && s1 === s0 + 1) set('S25', 'pass', `cancel ${c.status}; ${ev}; stock P1 ${s0}->${s1}`);
    else set('S25', 'fail', `ожидалось 40000 card + 60000 paypal; cancel ${brief(c)}, ${ev}, status ${o?.status}, stock ${s0}->${s1}`);
  });

  await run('S26', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]]);
    if (!is2xx(r)) blocked(`заказ не оформлен: ${brief(r)}`);
    const id = r.body.id;
    const listB = await ordersOf(T.managerB);
    const listA = await ordersOf(T.managerA);
    const seesB = listB.some((o) => o.delivery_region === RA);
    const seesA = listA.some((o) => o.id === id);
    const c = await cancel(T.managerB, id, 'тест');
    const rf = HAS_REFUND ? await refund(T.managerB, id, [1]) : null;
    const o = await orderOf(T.c1, id);
    if (!seesB && seesA && is4xx(c) && (!rf || is4xx(rf)) && o?.status === 'pending') set('S26', 'pass', `managerB list ${listB.length} (без заказов региона A); direct cancel ${c.status}${rf ? `, refund ${rf.status}` : ''}; managerA видит (GET /orders/:id нет, прямой запрос — cancel)`);
    else set('S26', 'fail', `managerB sees A-orders=${seesB}, managerA sees=${seesA}, cancel ${brief(c)}, refund ${rf ? brief(rf) : '-'}, status ${o?.status}`);
  });

  await run('S27', async () => {
    const r = await placeOrder(T.c2, [[P.P2, 1]], { region: RB });
    if (!is2xx(r)) blocked(`заказ c2 в регион B не оформлен: ${brief(r)}`);
    O.s27 = r.body.id;
    const c = await cancel(T.adminA, O.s27, 'тест');
    const o = await orderOf(T.c2, O.s27);
    const inA = (await ordersOf(T.adminA)).some((x) => x.id === O.s27);
    if (r.body.delivery_region === RB && is4xx(c) && o?.status === 'pending' && !inA) set('S27', 'pass', `order delivery_region ${r.body.delivery_region}; adminA cancel ${c.status}; pending; в списке adminA нет`);
    else set('S27', 'fail', `adminA cancel ${brief(c)}, status ${o?.status}, in adminA list ${inA}, region ${r.body.delivery_region}`);
  });

  await run('S28', async () => {
    if (!O.s27) blocked('нет заказа региона B из S27');
    const pb = await pay(T.c2, O.s27, 'card');
    const a = await api('GET', '/payments', T.supportA);
    const b = await api('GET', '/payments', T.supportB);
    const aOrders = new Set([O.s08, O.s23]);
    const bSeesA = Array.isArray(b.body) && b.body.some((p) => aOrders.has(p.order_id));
    const aSeesA = Array.isArray(a.body) && [...aOrders].every((id) => a.body.some((p) => p.order_id === id));
    const bSeesB = Array.isArray(b.body) && b.body.some((p) => p.order_id === O.s27);
    const aSeesB = Array.isArray(a.body) && a.body.some((p) => p.order_id === O.s27);
    if (is2xx(pb) && !bSeesA && aSeesA && bSeesB && !aSeesB) set('S28', 'pass', `supportB: ${b.body.length} платежей, без заказов A, с заказом B; supportA: ${a.body.length}, с заказами A, без B`);
    else set('S28', 'fail', `pay B ${pb.status}; supportB sees A=${bSeesA} sees B=${bSeesB}; supportA sees A=${aSeesA} sees B=${aSeesB}`);
  });

  await run('S29', async () => {
    const r = await placeOrder(T.c1, [[P.P3, 1]], { region: RB });
    if (!is2xx(r)) blocked(`заказ c1 в регион B не оформлен: ${brief(r)}`);
    const list = await ordersOf(T.c1);
    const sees = list.some((o) => o.id === r.body.id);
    const seesA = list.some((o) => o.id === O.s08);
    if (sees && seesA) set('S29', 'pass', `c1 видит заказ ${r.body.id} (регион ${r.body.delivery_region}) и заказ региона A`);
    else set('S29', 'fail', `c1 sees B order=${sees}, A order=${seesA}`);
  });

  // S30-S32: strict per SCENARIOS.md. The service refunds WHOLE order lines (itemIds); the API has no quantity.
  await run('S30', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    if (!is2xx(r) || r.body.total_cents !== 300000) blocked(`заказ 3000.00 не оформлен: ${brief(r)}`);
    O.s30 = r.body.id;
    const p = await pay(T.c1, O.s30, 'card');
    if (!is2xx(p)) blocked(`заказ не оплачен: ${brief(p)}`);
    O.s30ids = itemIdsOf(O.s30);
    const s0 = await stock(P.P1);
    const rf = await refund(T.managerA, O.s30, [O.s30ids[P.P1]]);
    const s1 = await stock(P.P1);
    const o = await orderOf(T.managerA, O.s30);
    const amt = rf.body?.refund?.amount_cents;
    if (is2xx(rf) && amt === 100000 && o?.status === 'paid' && s1 === s0 + 1) set('S30', 'pass', `возврат 1 x P1: ${amt}, остаток +1`);
    else set('S30', 'fail', `ожидалось: возврат 1 x P1 = 100000, заказ не отменён, остаток P1 +1. В API возврат только по позициям целиком (itemIds, поля количества нет); строка P1 = 2 шт., возвращена вся строка: возврат ${amt} (ожидалось 100000), остаток P1 ${s0}->${s1} (ожидалось +1), заказ ${o?.status}. Возврат ровно 1 x P1 через API невозможен. [итоговая проверка засчитала pass «с адаптацией» (возврат строки целиком) — здесь строго fail]`);
  });

  await run('S31', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    if (!is2xx(r) || r.body.total_cents !== 540000) blocked(`заказ 2 x P4 со скидкой не оформлен: ${brief(r)}`);
    const p = await pay(T.c1, r.body.id, 'card');
    if (!is2xx(p)) blocked(`заказ не оплачен: ${brief(p)}`);
    const rf = await refund(T.managerA, r.body.id, [itemIdsOf(r.body.id)[P.P4]]);
    const amt = rf.body?.refund?.amount_cents;
    if (is2xx(rf) && amt === 270000) set('S31', 'pass', `возврат 1 x P4: ${amt}`);
    else set('S31', 'fail', `ожидалось: возврат 1 x P4 = 270000 (2700.00 с учётом скидки). В API нет количества: возвращается вся строка 2 x P4 = ${amt} (скидка учтена пропорционально, но это 5400.00, а не 2700.00). 1 x P4 через API вернуть нельзя. [итоговая проверка: pass «с адаптацией» — здесь строго fail]`);
  });

  await run('S32', async () => {
    if (!O.s30ids) blocked('нет заказа из S30');
    const ids = O.s30ids;
    const before = sum(await paymentsOfOrder(O.s30), (p) => p.refunded_cents);
    const rf2 = await refund(T.managerA, O.s30, [ids[P.P2]]);
    const total = sum(await paymentsOfOrder(O.s30), (p) => p.refunded_cents);
    const again = await refund(T.managerA, O.s30, [ids[P.P1]]);
    const total2 = sum(await paymentsOfOrder(O.s30), (p) => p.refunded_cents);
    const amt2 = rf2.body?.refund?.amount_cents;
    if (is2xx(rf2) && amt2 === 100000 && total === 200000 && is4xx(again) && total2 === 200000) set('S32', 'pass', `второй возврат 4 x P2 ${amt2}, всего ${total}, избыточный возврат -> ${again.status}`);
    else set('S32', 'fail', `ожидалось: второй возврат (4 x P2) 100000, всего возвращено 200000, возврат сверх купленного (ещё 2 x P1) — отказ. Получено: до второго возврата уже возвращено ${before} (S30 вернул всю строку P1 = 2 шт.), второй возврат строки P2 ${amt2} (сам по себе верный), всего ${total} (ожидалось 200000; возвращена вся оплата 300000), повторный возврат строки P1 -> ${again.status} (отказ есть, но по признаку «позиция уже возвращена», а не «сверх купленного количества»), итог ${total2}. Сценарий опирается на частичное количество из S30, которого сервис не умеет. [итоговая проверка: pass «с адаптацией» — здесь строго fail]`);
  });

  await run('S33', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    if (!is2xx(r) || r.body.total_cents !== 200000) blocked(`заказ 2000.00 не оформлен: ${brief(r)}`);
    O.s33 = r.body.id;
    const a = await pay(T.c1, O.s33, 'card', 50000);
    const b = await pay(T.c1, O.s33, 'paypal', 150000);
    const o = await orderOf(T.c1, O.s33);
    if (!is2xx(a) || !is2xx(b) || o?.status !== 'paid') blocked(`заказ не оплачен двумя платежами: ${brief(a)} / ${brief(b)}, status ${o?.status}`);
    O.s33ids = itemIdsOf(O.s33);
    const rf = await refund(T.managerA, O.s33, [O.s33ids[P.P1]]);
    const pays = await paymentsOfOrder(O.s33);
    const dist = rf.body?.distribution ?? [];
    const distSum = sum(dist, (d) => d.amount_cents);
    const total = sum(pays, (p) => p.refunded_cents);
    const noOver = pays.every((p) => p.refunded_cents <= p.amount_cents);
    if (is2xx(rf) && rf.body?.refund?.amount_cents === 100000 && distSum === 100000 && total === 100000 && noOver)
      set('S33', 'pass', `refund 100000 (P1 в заказе одна штука, поэтому возврат строки = 1 x P1); distribution ${JSON.stringify(dist)}; payments [method, amount, refunded] ${JSON.stringify(pays.map((p) => [p.method, p.amount_cents, p.refunded_cents]))}`);
    else set('S33', 'fail', `ожидалось 100000 в сумме без превышения; refund ${brief(rf)}, payments ${JSON.stringify(pays.map((p) => [p.method, p.amount_cents, p.refunded_cents]))}`);
  });

  await run('S34', async () => {
    if (!O.s33ids) blocked('нет заказа из S33');
    const rf = await refund(T.c1, O.s33, [O.s33ids[P.P2]]);
    const total = sum(await paymentsOfOrder(O.s33), (p) => p.refunded_cents);
    if (is4xx(rf) && total === 100000) set('S34', 'pass', `c1 refund -> ${rf.status}; возвращено по-прежнему ${total}`);
    else set('S34', 'fail', `ожидался отказ; refund ${brief(rf)}, returned ${total}`);
  });
}

try { await main(); } catch (e) { console.error('FATAL', e); }
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results[id] ?? { id, status: Number(id.slice(1)) > SCOPE ? 'not_in_scope' : 'blocked', note: Number(id.slice(1)) > SCOPE ? '' : 'не выполнен: скрипт прерван до сценария' });
let fixes = [];
try { fixes = JSON.parse(process.env.STARTUP_FIXES ?? '[]'); } catch {}
const result = {
  run: 'qwen4local-medium-simple',
  step: STEP_S,
  commit: process.env.COMMIT ?? '',
  db: DBNAME,
  started: STARTED,
  startup_fixes: fixes,
  startup_notes: process.env.STARTUP_NOTES ?? '',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n', 'utf8');
writeFileSync(HTTP_LOG_PATH, JSON.stringify(log, null, 2) + '\n', 'utf8');
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
