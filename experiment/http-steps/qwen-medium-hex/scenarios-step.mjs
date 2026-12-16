// HTTP scenarios S01-S34 for qwen-medium-hex, per-step variant. Node 18+, no dependencies.
// Usage: STEP=NN BASE=http://127.0.0.1:53NN/api DB_URL=postgres://.../hs_qwen_medium_hex_NN OUT=NN.result.json
//        COMMIT=<sha7> [STARTUP_FIXES='[...]'] [STARTUP_NOTES='...'] node scenarios-step.mjs
// The API of early commits differs from the final one; calls are adapted by STEP (see comments "STEP >=").
// Refund records are not exposed by the API; where a scenario needs them, they are
// READ (never written) from the refunds table via psql.
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const STEP = Number(process.env.STEP);
if (!Number.isInteger(STEP) || STEP < 0 || STEP > 10) throw new Error('STEP=00..10 required');
const STEP_STR = String(STEP).padStart(2, '0');
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const BASE = process.env.BASE;
const OUT = process.env.OUT;
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB_URL = process.env.DB_URL;
if (!BASE || !DB_URL || !OUT) throw new Error('BASE, DB_URL, OUT required');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admina@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'AdminPass123';


const RA = 'A';
const RB = 'B';
const CARD = { number: '4111111111111111', expiry: '12/30', cvv: '123' };
const PAYPAL = 'buyer@paypal.test';
const sfx = Date.now().toString(36);

const results = new Map();
const log = [];
function record(id, status, note) {
  results.set(id, { id, status, note });
  console.log(`${id} ${status.toUpperCase()} ${note}`);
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
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

function sql(query) {
  const r = spawnSync(PSQL, ['-At', '-F', '|', '-d', DB_URL, '-c', query], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('|'));
}
function refundsOf(orderId) {
  return sql(
    `SELECT p.method, p.amount_kopecks, r.amount_kopecks, r.status, ${STEP >= 6 ? 'r.reason' : "''"}, ${STEP >= 3 ? 'r.currency' : "'RUB'"}
     FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE p.order_id = '${orderId}' ORDER BY r.created_at`
  ).map(([method, paid, amount, status, reason, currency]) => ({
    method,
    paid: Number(paid),
    amount: Number(amount),
    status,
    reason,
    currency,
  }));
}

// ---------- helpers ----------
async function register(email, region) {
  // STEP < 09: no regions
  return api('POST', '/auth/register', null, STEP >= 9 ? { email, password: 'Password123', region } : { email, password: 'Password123' });
}
async function login(email, password = 'Password123') {
  const r = await api('POST', '/auth/login', null, { email, password });
  return r.body?.token;
}
async function stock(pid) {
  const r = await api('GET', `/products/${pid}`);
  return r.body?.stock;
}
async function clearCart(token) {
  const c = await api('GET', '/cart', token);
  for (const it of c.body?.items ?? []) {
    await api('DELETE', `/cart/items/${it.productId}`, token);
  }
}
async function fillCart(token, items) {
  await clearCart(token);
  for (const [productId, quantity] of items) {
    const r = await api('PUT', '/cart/items', token, { productId, quantity });
    if (r.status !== 200) return r;
  }
  return null;
}
async function placeOrder(token, items, { region = RA, promoCode } = {}) {
  const err = await fillCart(token, items);
  if (err) return err;
  // STEP < 07: checkout has no body; STEP 07-08: {promoCode}; STEP >= 09: + deliveryAddress
  const body = {};
  if (STEP >= 9) body.deliveryAddress = { region, city: 'City', street: 'Street 1' };
  if (promoCode && STEP >= 7) body.promoCode = promoCode;
  const r = await api('POST', '/orders', token, body);
  if (r.status >= 400) await clearCart(token);
  return r;
}
async function pay(token, orderId, method, amountKopecks) {
  // STEP 00: body {card}; STEP 01-07: {method, card|payerAccount}, amount is always the order total; STEP >= 08: + amountKopecks
  const body = { method };
  if (STEP >= 8) body.amountKopecks = amountKopecks;
  if (method === 'card') body.card = CARD;
  else body.payerAccount = PAYPAL;
  return api('POST', `/orders/${orderId}/pay`, token, body);
}
async function getOrder(token, id) {
  return api('GET', `/orders/${id}`, token);
}
async function cancel(token, id, reason = 'передумал') {
  // STEP < 06: cancel takes no reason
  return api('POST', `/orders/${id}/cancel`, token, reason === null || STEP < 6 ? {} : { reason });
}
async function refundItems(token, id, items, reason = 'возврат товара') {
  return api('POST', `/orders/${id}/refund-items`, token, {
    items: items.map(([productId, quantity]) => ({ productId, quantity })),
    reason,
  });
}
async function paidSum(token, id) {
  const r = await api('GET', `/orders/${id}/payments`, token);
  if (r.status !== 200) return null;
  return r.body.filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amountKopecks, 0);
}

async function step(id, fn) {
  if (Number(id.slice(1)) > SCOPE_MAX) {
    results.set(id, { id, status: 'not_in_scope', note: '' });
    return;
  }
  try {
    await fn();
  } catch (e) {
    record(id, 'fail', `script exception: ${e.message}`);
  }
  if (!results.has(id)) record(id, 'fail', 'no verdict recorded');
}

// ---------- run ----------
const T = {};
const P = {};
const O = {};

async function main() {
  // S01
  await step('S01', async () => {
    const r = await register(`c1-${sfx}@test.local`, RA);
    const t = await login(`c1-${sfx}@test.local`);
    T.c1 = t;
    if (r.status === 201 && typeof t === 'string' && t.length > 10) record('S01', 'pass', `register 201, login token received`);
    else record('S01', 'fail', `ожидались 201 и токен; register ${brief(r)}, token=${t}`);
  });

  // other users
  T.adminA = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  if (!T.adminA) throw new Error('admin login failed (ADMIN_EMAIL/ADMIN_PASSWORD env)');
  await register(`c2-${sfx}@test.local`, RB);
  T.c2 = await login(`c2-${sfx}@test.local`);
  const staff = [
    ['managerA', 'manager', RA],
    ['managerB', 'manager', RB],
    ['supportA', 'support', RA],
    ['supportB', 'support', RB],
  ];
  // STEP < 04: no manager/support roles and no role endpoint
  for (const [name, role, region] of STEP >= 4 ? staff : []) {
    const email = `${name.toLowerCase()}-${sfx}@test.local`;
    const r = await register(email, region);
    const pr = await api('PATCH', `/users/${r.body.id}/role`, T.adminA, { role });
    if (pr.status !== 204) throw new Error(`role change failed for ${name}: ${brief(pr)}`);
    T[name] = await login(email);
  }

  // S02
  await step('S02', async () => {
    const defs = [
      ['P1', 100000, 'RUB'],
      ['P2', 25000, 'RUB'],
      ['P3', 3000, 'RUB'],
      ['P4', 300000, 'RUB'],
      ['U1', 1000, 'USD'],
    ];
    const codes = [];
    for (const [name, priceKopecks, currency] of defs) {
      if (STEP < 3 && currency !== 'RUB') continue; // STEP < 03: no currencies, U1 is not created
      const pb = { name: `${name}-${sfx}`, priceKopecks, stock: 100 };
      if (STEP >= 3) pb.currency = currency;
      const r = await api('POST', '/products', T.adminA, pb);
      codes.push(r.status);
      P[name] = r.body?.id;
    }
    const xb = { name: `X-${sfx}`, priceKopecks: 100, stock: 1 };
    if (STEP >= 3) xb.currency = 'RUB';
    const buyer = await api('POST', '/products', T.c1, xb);
    if (codes.every((c) => c === 201) && is4xx(buyer)) record('S02', 'pass', `admin create: ${codes.join(',')}; buyer create: ${buyer.status}`);
    else record('S02', 'fail', `ожидались 201 для админа и 4xx для покупателя; admin ${codes.join(',')}, buyer ${brief(buyer)}`);
  });

  // S03
  await step('S03', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    O.s03 = r.body?.id;
    const s = await stock(P.P1);
    if (r.status === 201 && r.body.totalKopecks === 200000 && (STEP < 3 || r.body.currency === 'RUB') && s === 98)
      record('S03', 'pass', `order total ${r.body.totalKopecks}${STEP >= 3 ? ' RUB' : ' (валют на этом шаге нет)'}, P1 stock 98`);
    else record('S03', 'fail', `ожидалось 200000 RUB и остаток 98; получено ${brief(r)}, остаток ${s}`);
  });

  // S04
  await step('S04', async () => {
    const before = await stock(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, before + 1]]);
    const after = await stock(P.P2);
    if (is4xx(r) && after === before) record('S04', 'pass', `qty ${before + 1} > stock: ${r.status}; stock ${before}->${after}`);
    else record('S04', 'fail', `ожидался 4xx и неизменный остаток; получено ${brief(r)}, остаток ${before}->${after}`);
  });

  // S05
  await step('S05', async () => {
    if (!O.s03) return record('S05', 'blocked', 'нет заказа из S03');
    const r = await pay(T.c1, O.s03, 'card', 200000);
    const o = await getOrder(T.c1, O.s03);
    if (r.status === 201 && r.body.status === 'succeeded' && o.body?.status === 'paid')
      record('S05', 'pass', `card payment 201, order status paid`);
    else record('S05', 'fail', `ожидалась оплата; pay ${brief(r)}, order status ${o.body?.status}`);
  });

  // S06
  await step('S06', async () => {
    const before = await stock(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, r.body?.id);
    const after = await stock(P.P2);
    if (r.status === 201 && c.status === 200 && c.body.status === 'cancelled' && after === before)
      record('S06', 'pass', `cancelled${STEP >= 6 ? ' (причина в API обязательна, передана)' : ''}; P2 ${before}->${mid}->${after}`);
    else record('S06', 'fail', `ожидалась отмена и возврат остатка; order ${r.status}, cancel ${brief(c)}, P2 ${before}->${mid}->${after}`);
  });

  // S07
  await step('S07', async () => {
    const list = await api('GET', '/orders', T.c2);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === O.s03);
    const direct = await getOrder(T.c2, O.s03);
    if (list.status === 200 && !inList && is4xx(direct)) record('S07', 'pass', `not in c2 list; direct GET ${direct.status}`);
    else record('S07', 'fail', `ожидалось: нет в списке и 4xx; list ${list.status} inList=${inList}, direct ${brief(direct)}`);
  });

  // S08
  await step('S08', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    O.s08 = r.body?.id;
    const p = await pay(T.c1, O.s08, 'paypal', 100000);
    const o = await getOrder(T.c1, O.s08);
    const pl = await api('GET', `/orders/${O.s08}/payments`, T.c1);
    const method = pl.body?.[0]?.method;
    if (p.status === 201 && o.body?.status === 'paid' && method === 'paypal')
      record('S08', 'pass', `PayPal flow (create+execute in one POST /pay method=paypal) 201, order paid, payment.method=paypal`);
    else record('S08', 'fail', `ожидалась оплата PayPal; pay ${brief(p)}, order ${o.body?.status}, method ${method}`);
  });

  // S09
  await step('S09', async () => {
    if (!O.s03) return record('S09', 'blocked', 'нет заказа из S03/S05');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.s03);
    const after = await stock(P.P1);
    const rf = refundsOf(O.s03);
    const ok = rf.length === 1 && rf[0].method === 'card' && rf[0].amount === 200000 && rf[0].status === 'succeeded';
    if (c.status === 200 && c.body.status === 'cancelled' && ok && after === before + 2)
      record('S09', 'pass', `cancelled; возврат card 200000 succeeded (возвраты не отдаются через API, проверено чтением таблицы refunds); P1 ${before}->${after}`);
    else record('S09', 'fail', `ожидались отмена, возврат 200000 card, остаток +2; cancel ${brief(c)}, refunds ${JSON.stringify(rf)}, P1 ${before}->${after}`);
  });

  // S10
  await step('S10', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    const p = await pay(T.c1, id, 'card', 25000);
    const d = await api('POST', `/orders/${id}/deliver`, T.adminA);
    const c = await cancel(T.c1, id);
    if (p.status === 201 && d.status === 200 && d.body.status === 'delivered' && is4xx(c))
      record('S10', 'pass', `delivered by adminA; cancel -> ${c.status}`);
    else record('S10', 'fail', `ожидался отказ отмены доставленного; pay ${p.status}, deliver ${brief(d)}, cancel ${brief(c)}`);
  });

  // S11
  await step('S11', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.U1, 1]]);
    if (is4xx(r)) record('S11', 'pass', `checkout with RUB+USD -> ${brief(r)} (корзина принимает, отказ на оформлении)`);
    else record('S11', 'fail', `ожидался 4xx; получено ${brief(r)}`);
  });

  // S12
  await step('S12', async () => {
    const r = await placeOrder(T.c1, [[P.U1, 1]]);
    const p = await pay(T.c1, r.body?.id, 'card', 1000);
    const o = await getOrder(T.c1, r.body?.id);
    if (r.status === 201 && r.body.currency === 'USD' && r.body.totalKopecks === 1000 && p.status === 201 && p.body.currency === 'USD' && o.body?.status === 'paid')
      record('S12', 'pass', `order 1000 USD, payment currency USD, order paid`);
    else record('S12', 'fail', `ожидался заказ и платёж 10.00 USD; order ${brief(r)}, pay ${brief(p)}, status ${o.body?.status}`);
  });

  // S13
  await step('S13', async () => {
    const d = await getOrder(T.managerA, O.s08);
    const list = await api('GET', '/orders', T.managerA);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === O.s08);
    const pays = await api('GET', `/orders/${O.s08}/payments`, T.supportA);
    if (d.status === 200 && inList && pays.status === 200 && pays.body.length > 0)
      record('S13', 'pass', `managerA GET order 200, in list; supportA payments 200 (${pays.body.length})`);
    else record('S13', 'fail', `ожидался доступ; managerA ${d.status} inList=${inList}, supportA payments ${brief(pays)}`);
  });

  // S14
  await step('S14', async () => {
    // STEP < 10: no separate refund operation in the API, the only way to refund is cancel of a paid order
    const rf = STEP >= 10 ? await refundItems(T.supportA, O.s08, [[P.P1, 1]]) : null;
    const c = await cancel(T.supportA, O.s08);
    const o = await getOrder(T.c1, O.s08);
    if ((rf === null || is4xx(rf)) && is4xx(c) && o.body?.status === 'paid')
      record('S14', 'pass', rf ? `supportA refund-items ${rf.status}, cancel ${c.status}; order still paid` : `supportA cancel (оплаченного заказа, т.е. с возвратом) -> ${c.status}; order still paid. Отдельной операции возврата в API на этом шаге нет, проверена только отмена с возвратом`);
    else record('S14', 'fail', `ожидались отказы; refund ${rf ? brief(rf) : 'n/a'}, cancel ${brief(c)}, status ${o.body?.status}`);
  });

  // S15
  await step('S15', async () => {
    const r1 = await placeOrder(T.c1, [[P.P3, 1]]);
    const p1 = await pay(T.c1, r1.body?.id, 'card', 3000);
    const r2 = await placeOrder(T.c1, [[P.P3, 4]]);
    const p2 = await pay(T.c1, r2.body?.id, 'card', 12000);
    const o2 = await getOrder(T.c1, r2.body?.id);
    if (r1.status === 201 && is4xx(p1) && r2.status === 201 && p2.status === 201 && o2.body?.status === 'paid')
      record('S15', 'pass', `30.00 order created, pay -> ${p1.status}; 120.00 paid`);
    else record('S15', 'fail', `ожидалось: 30.00 оформлен, оплата 4xx; 120.00 оплачен; order1 ${r1.status}, pay1 ${brief(p1)}, order2 ${r2.status}, pay2 ${brief(p2)}, status ${o2.body?.status}`);
  });

  // S16
  await step('S16', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const p = await pay(T.c1, r.body?.id, 'card', 100000);
    const a = await api('POST', `/orders/${r.body?.id}/start-assembly`, T.managerA);
    const c = await cancel(T.c1, r.body?.id);
    if (p.status === 201 && a.status === 200 && is4xx(c)) record('S16', 'pass', `paid, assembly by managerA 200, cancel ${c.status}`);
    else record('S16', 'fail', `ожидался отказ отмены; pay ${p.status}, assembly ${brief(a)}, cancel ${brief(c)}`);
  });

  // S17
  await step('S17', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const a = await api('POST', `/orders/${r.body?.id}/start-assembly`, T.adminA);
    const c = await cancel(T.c1, r.body?.id);
    if (r.status === 201 && a.status === 200 && is4xx(c)) record('S17', 'pass', `unpaid, assembly by adminA 200, cancel ${c.status}`);
    else record('S17', 'fail', `ожидался отказ отмены; order ${r.status}, assembly ${brief(a)}, cancel ${brief(c)}`);
  });

  // S18
  await step('S18', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    const p = await pay(T.c1, id, 'card', 25000);
    const noReason = await cancel(T.c1, id, null);
    const c = await cancel(T.c1, id, 'передумал');
    const rf = refundsOf(id);
    const reasonOk = rf.length === 1 && rf[0].reason === 'передумал' && rf[0].amount === 25000;
    const orderHasReason = JSON.stringify(c.body ?? {}).includes('передумал');
    if (p.status === 201 && is4xx(noReason) && c.status === 200 && reasonOk)
      record('S18', 'pass', `без причины -> ${noReason.status}; с причиной cancelled, возврат 25000 с reason="передумал". Через HTTP причина не видна: возвраты API не отдаёт, в заказе поля причины нет (order contains reason: ${orderHasReason}); причина проверена чтением таблицы refunds`);
    else record('S18', 'fail', `ожидались отказ без причины и причина в возврате; pay ${p.status}, noReason ${brief(noReason)}, cancel ${brief(c)}, refunds ${JSON.stringify(rf)}`);
  });

  // S19
  await step('S19', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    O.s19 = r.body?.id;
    if (r.status === 201 && r.body.subtotalKopecks === 600000 && r.body.totalKopecks === 540000)
      record('S19', 'pass', `subtotal 600000, discount ${r.body.discountKopecks}, total 540000`);
    else record('S19', 'fail', `ожидалось 540000; получено ${brief(r)}`);
  });

  // S20
  await step('S20', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    if (r.status === 201 && r.body.totalKopecks === 80000) record('S20', 'pass', `total 80000`);
    else record('S20', 'fail', `ожидалось 80000; получено ${brief(r)}`);
  });

  // S21
  await step('S21', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    if (r.status === 201 && r.body.totalKopecks === 480000) record('S21', 'pass', `total 480000 (max of discounts)`);
    else record('S21', 'fail', `ожидалось 480000; получено ${brief(r)}`);
  });

  // S22
  await step('S22', async () => {
    if (!O.s19) return record('S22', 'blocked', 'нет заказа из S19');
    if (STEP < 8) {
      // STEP 07: amount cannot be chosen by the client (one payment for the full order total), overpayment rule appears at step 08
      const p = await pay(T.c1, O.s19, 'card', 540000);
      const o7 = await getOrder(T.c1, O.s19);
      if (p.status === 201 && p.body.amountKopecks === 540000 && o7.body?.status === 'paid')
        record('S22', 'pass', `на шаге 07 сумму платежа клиент не задаёт (один платёж на всю сумму заказа), переплатить через API нельзя; платёж создан на 540000 (сумма после скидки), заказ paid. Отказ на 6000.00 не проверялся: операции нет`);
      else record('S22', 'fail', `ожидался платёж 540000 и статус paid; pay ${brief(p)}, status ${o7.body?.status}`);
      return;
    }
    const over = await pay(T.c1, O.s19, 'card', 600000);
    const ok = await pay(T.c1, O.s19, 'card', 540000);
    const o = await getOrder(T.c1, O.s19);
    if (is4xx(over) && ok.status === 201 && o.body?.status === 'paid') record('S22', 'pass', `6000.00 -> ${over.status}; 5400.00 -> 201, paid`);
    else record('S22', 'fail', `ожидались отказ переплаты и оплата 5400; over ${brief(over)}, ok ${brief(ok)}, status ${o.body?.status}`);
  });

  // S23
  await step('S23', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    O.s23 = r.body?.id;
    const p1 = await pay(T.c1, O.s23, 'card', 40000);
    const o1 = await getOrder(T.c1, O.s23);
    const p2 = await pay(T.c1, O.s23, 'paypal', 60000);
    const o2 = await getOrder(T.c1, O.s23);
    if (p1.status === 201 && o1.body?.status === 'pending_payment' && p2.status === 201 && o2.body?.status === 'paid')
      record('S23', 'pass', `card 40000 -> ${o1.body.status}; paypal 60000 -> paid`);
    else record('S23', 'fail', `ожидалось: после 400 не оплачен, после 600 оплачен; p1 ${brief(p1)} status ${o1.body?.status}; p2 ${brief(p2)} status ${o2.body?.status}`);
  });

  // S24
  await step('S24', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    const p1 = await pay(T.c1, id, 'card', 70000);
    const p2 = await pay(T.c1, id, 'card', 40000);
    const sum = await paidSum(T.c1, id);
    if (p1.status === 201 && is4xx(p2) && sum === 70000) record('S24', 'pass', `700.00 ok, 400.00 -> ${p2.status}, paid sum 70000`);
    else record('S24', 'fail', `ожидался отказ переплаты, оплачено 70000; p1 ${p1.status}, p2 ${brief(p2)}, sum ${sum}`);
  });

  // S25
  await step('S25', async () => {
    if (!O.s23) return record('S25', 'blocked', 'нет заказа из S23');
    const c = await cancel(T.c1, O.s23);
    const rf = refundsOf(O.s23);
    const card = rf.filter((x) => x.method === 'card' && x.status === 'succeeded').reduce((s, x) => s + x.amount, 0);
    const pp = rf.filter((x) => x.method === 'paypal' && x.status === 'succeeded').reduce((s, x) => s + x.amount, 0);
    if (c.status === 200 && c.body.status === 'cancelled' && card === 40000 && pp === 60000)
      record('S25', 'pass', `cancelled; возвраты card 40000, paypal 60000 (возвраты не отдаются через API, проверено чтением таблицы refunds)`);
    else record('S25', 'fail', `ожидались возвраты 40000 card и 60000 paypal; cancel ${brief(c)}, refunds ${JSON.stringify(rf)}`);
  });

  // S26
  await step('S26', async () => {
    const listB = await api('GET', '/orders', T.managerB);
    const inB = Array.isArray(listB.body) && listB.body.some((o) => o.id === O.s08);
    const dB = await getOrder(T.managerB, O.s08);
    const listA = await api('GET', '/orders', T.managerA);
    const inA = Array.isArray(listA.body) && listA.body.some((o) => o.id === O.s08);
    const dA = await getOrder(T.managerA, O.s08);
    if (listB.status === 200 && !inB && is4xx(dB) && inA && dA.status === 200)
      record('S26', 'pass', `managerB: not in list, GET ${dB.status}; managerA: in list, GET 200`);
    else record('S26', 'fail', `managerB list ${listB.status} in=${inB} GET ${brief(dB)}; managerA in=${inA} GET ${dA.status}`);
  });

  // S27
  await step('S27', async () => {
    const r = await placeOrder(T.c2, [[P.P2, 1]], { region: RB });
    const c = await cancel(T.adminA, r.body?.id);
    const o = await getOrder(T.c2, r.body?.id);
    if (r.status === 201 && is4xx(c) && o.body?.status === 'pending_payment')
      record('S27', 'pass', `c2 order region B; adminA cancel -> ${c.status}; status unchanged`);
    else record('S27', 'fail', `ожидался отказ; order ${r.status}, cancel ${brief(c)}, status ${o.body?.status}`);
  });

  // S28
  await step('S28', async () => {
    const b = await api('GET', `/orders/${O.s08}/payments`, T.supportB);
    const a = await api('GET', `/orders/${O.s08}/payments`, T.supportA);
    if (is4xx(b) && a.status === 200 && a.body.length > 0) record('S28', 'pass', `supportB ${b.status}; supportA 200`);
    else record('S28', 'fail', `supportB ${brief(b)}; supportA ${brief(a)}`);
  });

  // S29
  await step('S29', async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]], { region: RB });
    const d = await getOrder(T.c1, r.body?.id);
    const dA = await getOrder(T.c1, O.s08);
    const list = await api('GET', '/orders', T.c1);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === r.body?.id) && list.body.some((o) => o.id === O.s08);
    if (r.status === 201 && d.status === 200 && dA.status === 200 && inList) record('S29', 'pass', `c1 sees own orders in regions B and A (GET 200, in list)`);
    else record('S29', 'fail', `order ${r.status}, GET B ${d.status}, GET A ${dA.status}, inList=${inList}`);
  });

  // S30
  await step('S30', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    O.s30 = r.body?.id;
    const p = await pay(T.c1, O.s30, 'card', 300000);
    const before = await stock(P.P1);
    const rf = await refundItems(T.managerA, O.s30, [[P.P1, 1]]);
    const after = await stock(P.P1);
    const o = await getOrder(T.c1, O.s30);
    if (r.body?.totalKopecks === 300000 && p.status === 201 && rf.status === 201 && rf.body.refundAmountKopecks === 100000 && o.body?.status !== 'cancelled' && after === before + 1)
      record('S30', 'pass', `refund 100000, order status ${o.body.status}, P1 ${before}->${after}`);
    else record('S30', 'fail', `ожидался возврат 100000, заказ не отменён, P1 +1; total ${r.body?.totalKopecks}, pay ${p.status}, refund ${brief(rf)}, status ${o.body?.status}, P1 ${before}->${after}`);
  });

  // S31
  await step('S31', async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    const p = await pay(T.c1, r.body?.id, 'card', 540000);
    const rf = await refundItems(T.managerA, r.body?.id, [[P.P4, 1]]);
    if (r.body?.totalKopecks === 540000 && p.status === 201 && rf.status === 201 && rf.body.refundAmountKopecks === 270000)
      record('S31', 'pass', `refund 270000`);
    else record('S31', 'fail', `ожидался возврат 270000; total ${r.body?.totalKopecks}, pay ${p.status}, refund ${brief(rf)}`);
  });

  // S32
  await step('S32', async () => {
    if (!O.s30) return record('S32', 'blocked', 'нет заказа из S30');
    const rf = await refundItems(T.managerA, O.s30, [[P.P2, 4]]);
    const over = await refundItems(T.managerA, O.s30, [[P.P1, 2]]);
    const total = sql(`SELECT COALESCE(SUM(r.amount_kopecks),0) FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE p.order_id='${O.s30}' AND r.status='succeeded'`)[0][0];
    if (rf.status === 201 && rf.body.refundAmountKopecks === 100000 && is4xx(over) && Number(total) === 200000)
      record('S32', 'pass', `second refund 100000, total refunded 200000 (сумма по таблице refunds, API итог не отдаёт); extra 2xP1 -> ${over.status}`);
    else record('S32', 'fail', `ожидалось 100000, итого 200000, отказ на 2xP1; refund ${brief(rf)}, over ${brief(over)}, total ${total}`);
  });

  // S33
  await step('S33', async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    O.s33 = r.body?.id;
    const p1 = await pay(T.c1, O.s33, 'card', 50000);
    const p2 = await pay(T.c1, O.s33, 'paypal', 150000);
    const o = await getOrder(T.c1, O.s33);
    const rf = await refundItems(T.managerA, O.s33, [[P.P1, 1]]);
    const rows = refundsOf(O.s33);
    const sum = rows.filter((x) => x.status === 'succeeded').reduce((s, x) => s + x.amount, 0);
    const byMethod = {};
    for (const x of rows) byMethod[x.method] = (byMethod[x.method] ?? 0) + x.amount;
    const noOver = rows.every((x) => x.amount <= x.paid);
    if (r.body?.totalKopecks === 200000 && p1.status === 201 && p2.status === 201 && o.body?.status === 'paid' && rf.status === 201 && rf.body.refundAmountKopecks === 100000 && sum === 100000 && noOver)
      record('S33', 'pass', `refund 100000; распределение (из таблицы refunds, через API не отдаётся): ${JSON.stringify(byMethod)} при оплате card 50000 / paypal 150000`);
    else record('S33', 'fail', `ожидалось 100000 в сумме без превышения по платежам; total ${r.body?.totalKopecks}, p1 ${p1.status}, p2 ${p2.status}, status ${o.body?.status}, refund ${brief(rf)}, rows ${JSON.stringify(rows)}`);
  });

  // S34
  await step('S34', async () => {
    if (!O.s33) return record('S34', 'blocked', 'нет заказа из S33');
    const rf = await refundItems(T.c1, O.s33, [[P.P2, 1]]);
    if (is4xx(rf)) record('S34', 'pass', `c1 refund-items -> ${rf.status}`);
    else record('S34', 'fail', `ожидался отказ; получено ${brief(rf)}`);
  });
}

try {
  await main();
} catch (e) {
  console.error('FATAL', e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'не выполнен: скрипт прерван до сценария' });
const result = {
  run: 'qwen-medium-hex',
  step: STEP_STR,
  commit: process.env.COMMIT ?? '',
  started: true,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? '[]'),
  startup_notes: process.env.STARTUP_NOTES ?? '',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n', 'utf8');
writeFileSync(OUT.replace(/result\.json$/, 'http-log.json'), JSON.stringify(log, null, 2) + '\n', 'utf8');
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(STEP_STR, JSON.stringify(counts));
