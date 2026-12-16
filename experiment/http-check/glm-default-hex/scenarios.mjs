// HTTP scenarios S01-S34 for run glm-default-hex (see ../SCENARIOS.md).
// Plain Node (built-in fetch), no dependencies. Requires a clean database
// (schemas are created by the service on start).
//
//   node scenarios.mjs                      -> strict run, writes result.json
//   node scenarios.mjs --bootstrap-token    -> supplementary run, writes result.workaround.json
//
// --bootstrap-token: the service mounts the orders router (which does
// router.use(requireAuth)) before the users router, so POST /auth/register and
// POST /auth/login answer 401 "Missing bearer token" to an anonymous client.
// In the supplementary mode ONLY the /auth/register and /auth/login requests
// carry a bootstrap HS256 token signed with JWT_SECRET (the secret the
// harness passed to the service). All other requests use the real tokens
// returned by the service. This mode is informational: the official verdicts
// are in result.json (strict mode).
//
// Env: BASE_URL (default http://127.0.0.1:4123), JWT_SECRET (bootstrap mode),
//      PSQL (path to psql.exe), DATABASE_URL (read-only refund checks).

import { writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4123';
const BOOTSTRAP = process.argv.includes('--bootstrap-token');
const JWT_SECRET = process.env.JWT_SECRET ?? 'test-secret-0123456789abcdef';
const PSQL = process.env.PSQL ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
const DB_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/glm_default_hex';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, BOOTSTRAP ? 'result.workaround.json' : 'result.json');

const REGION_A = 'moscow';
const REGION_B = 'spb';
const PASSWORD = 'secret123';
const EMAILS = {
  adminA: 'admin.a@example.com',
  managerA: 'manager.a@example.com',
  managerB: 'manager.b@example.com',
  supportA: 'support.a@example.com',
  supportB: 'support.b@example.com',
  c1: 'c1@example.com',
  c2: 'c2@example.com',
};
const CARD = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvv: '123' };

const STARTUP_FIXES = [
  'package.json: @types/express ^4.19.0 does not exist on npm, npm install failed -> changed to ^4.17.21',
  "src/contexts/catalog/application/catalog-service.ts: imports '../../domain/errors', '../../domain/product-repository' (module not found, dist crashed with MODULE_NOT_FOUND) -> '../domain/errors', '../domain/product-repository'",
  "src/contexts/catalog/infrastructure/postgres-product-repository.ts: imports '../../domain/product', '../../domain/product-repository' -> '../domain/...'",
  "src/contexts/orders/application/dto.ts: import '../../domain/order' -> '../domain/order'",
  "src/contexts/orders/infrastructure/postgres-cart-repository.ts: imports '../../domain/cart', '../../domain/cart-repository' -> '../domain/...'",
  "src/contexts/orders/infrastructure/postgres-order-repository.ts: imports '../../domain/delivery-address', '../../domain/order', '../../domain/order-repository' -> '../domain/...'",
  "src/contexts/payments/application/dto.ts: import '../../domain/payment' -> '../domain/payment'",
  "src/contexts/payments/application/refund-api.ts: import '../../domain/payment' -> '../domain/payment'",
  "src/contexts/payments/domain/payment-repository.ts: import '../../../../shared/domain/money' -> '../../../shared/domain/money'",
  "src/contexts/payments/domain/refund-repository.ts: import '../../../../shared/domain/money' -> '../../../shared/domain/money'",
  "src/contexts/payments/infrastructure/fake-card-gateway.ts: imports '../../domain/errors', '../../application/ports/payment-gateway' -> '../domain/errors', '../application/ports/payment-gateway'",
  "src/contexts/payments/infrastructure/fake-paypal-gateway.ts: imports '../../domain/errors', '../../application/ports/payment-gateway' -> '../domain/errors', '../application/ports/payment-gateway'",
  "src/contexts/payments/infrastructure/postgres-payment-repository.ts: imports '../../domain/payment', '../../domain/payment-repository' -> '../domain/...'",
  "src/contexts/payments/infrastructure/postgres-refund-repository.ts: imports '../../domain/payment', '../../domain/refund', '../../domain/refund-repository' -> '../domain/...'",
  "src/contexts/users/infrastructure/postgres-user-repository.ts: imports '../../domain/user', '../../domain/user-repository' -> '../domain/...'",
  'src/composition/container.ts: orderRepository used (new OrderGatewayAdapter(orderRepository)) before its const declaration (TDZ ReferenceError at start) -> moved `const orderRepository = new PostgresOrderRepository(pool)` above that line',
];
const STARTUP_NOTES =
  'TypeScript compile errors before fixes: 30 (build2.log). Fixes: 16 (1 by supervisor in package.json + 15 by verifier: 14 files with wrong relative import paths, 1 use-before-declaration in container). ' +
  'After the fixes `npm run build` still reports 2 errors (TS2300 duplicate import of ValidationError in orders-controller.ts) - not fixed, JS is emitted and the server starts. ' +
  'Schema is created by the service itself on start (ensureSchema), as the README says. Service does not read .env; env passed on the command line: PORT=4123, DATABASE_URL=postgres://postgres@127.0.0.1:54329/glm_default_hex, JWT_SECRET=test-secret-0123456789abcdef, ' +
  'ADMIN_EMAILS=admin.a@example.com, MANAGER_EMAILS=manager.a@example.com,manager.b@example.com, SUPPORT_EMAILS=support.a@example.com,support.b@example.com; regions: A=moscow, B=spb. No SQL used for setup. ' +
  'Runtime bug 1 (blocks everything): the orders router does router.use(requireAuth) and is mounted before the catalog and users routers, so every request without a bearer token, including POST /auth/register, POST /auth/login and GET /products, gets 401 "Missing bearer token" - an anonymous client can never get a token; hence S01 fail and S02-S34 blocked. ' +
  'Supplementary run (result.workaround.json, `node scenarios.mjs --bootstrap-token`): only /auth/* requests carry a self-signed HS256 token (made with the JWT_SECRET we passed); then registration/login/product creation work, but runtime bug 2 appears: PostgresProductRepository.findByIds passes `[...ids]` instead of `[ids]` for `ANY($1::uuid[])`, so POST /cart/items (and checkout) always answer 500 "malformed array literal" - no order can be created at all. ' +
  'Refund records are not exposed via the API; where a scenario checks refunds, the script reads payments.refunds read-only (verification only).';

// ---------------------------------------------------------------- helpers
const results = new Map();
const log = [];
function setResult(id, status, note = '') {
  results.set(id, { id, status, note });
  console.log(`${id} ${status}${note ? ' - ' + note : ''}`);
}

function bootstrapToken() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({
    userId: '00000000-0000-4000-8000-000000000000',
    role: 'customer',
    region: 'bootstrap',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const sig = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

async function api(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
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
const ok = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const errMsg = (r) => (r.body && r.body.error ? `${r.body.error.code}: ${r.body.error.message}` : JSON.stringify(r.body)).slice(0, 200);
const rub = (minor) => (minor / 100).toFixed(2);

class Blocked extends Error {}
class Fail extends Error {}
function check(cond, msg) {
  if (!cond) throw new Fail(msg);
}
function need(cond, msg) {
  if (!cond) throw new Blocked(msg);
}

async function run(id, fn) {
  try {
    const note = await fn();
    setResult(id, 'pass', note ?? '');
  } catch (e) {
    if (e instanceof Blocked) setResult(id, 'blocked', e.message);
    else if (e instanceof Fail) setResult(id, 'fail', e.message);
    else setResult(id, 'fail', `script exception: ${e && e.message}`);
  }
}

function sql(query) {
  return execFileSync(PSQL, ['-d', DB_URL, '-At', '-F', '|', '-c', query], { encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.split('|'));
}
function refundsOf(orderId) {
  return sql(
    `select r.method, r.amount_minor, r.status, r.reason, r.payment_id, p.amount_minor from payments.refunds r ` +
      `join payments.payments p on p.id = r.payment_id where r.order_id = '${orderId}' order by r.created_at`,
  ).map(([method, amount, status, reason, paymentId, paid]) => ({
    method,
    amount: Number(amount),
    status,
    reason,
    paymentId,
    paid: Number(paid),
  }));
}

// ---------------------------------------------------------------- state
const T = {}; // tokens
const U = {}; // user ids
const P = {}; // product ids
const O = {}; // order ids / objects

const authHeaderToken = () => (BOOTSTRAP ? bootstrapToken() : undefined);

async function register(key, region) {
  return api('POST', '/auth/register', authHeaderToken(), { email: EMAILS[key], password: PASSWORD, region });
}
async function login(key) {
  return api('POST', '/auth/login', authHeaderToken(), { email: EMAILS[key], password: PASSWORD });
}

async function clearCart(token) {
  const cart = await api('GET', '/cart', token);
  if (ok(cart) && cart.body && Array.isArray(cart.body.items)) {
    for (const it of cart.body.items) await api('DELETE', `/cart/items/${it.productId}`, token);
  }
}
/** Returns {cartFail, r} — cartFail set if adding to cart was refused. */
async function placeOrder(token, items, { region = REGION_A, promoCode } = {}) {
  await clearCart(token);
  for (const [pid, qty] of items) {
    const a = await api('POST', '/cart/items', token, { productId: pid, quantity: qty });
    if (!ok(a)) return { cartFail: a, r: a };
  }
  const body = { deliveryAddress: { region, details: 'ул. Тестовая, д. 1' } };
  if (promoCode) body.promoCode = promoCode;
  const r = await api('POST', '/orders', token, body);
  return { r };
}
async function mustOrder(token, items, opts) {
  const { cartFail, r } = await placeOrder(token, items, opts);
  const stage = cartFail ? 'POST /cart/items' : 'POST /orders';
  // A 5xx on a step that belongs to the scenario itself is the service's failure.
  check(r.status < 500, `оформление заказа (шаг сценария): ожидалось 201, ${stage} -> ${r.status} ${errMsg(r)}`);
  need(r.status === 201 && r.body && r.body.id, `оформление заказа не удалось: ${stage} -> ${r.status} ${errMsg(r)}`);
  return r.body;
}
async function payCard(token, orderId, amountMinor) {
  const body = { method: 'card', card: CARD };
  if (amountMinor !== undefined) body.amountMinor = amountMinor;
  return api('POST', `/orders/${orderId}/payment`, token, body);
}
async function payPaypal(token, orderId, amountMinor) {
  const body = { method: 'paypal' };
  if (amountMinor !== undefined) body.amountMinor = amountMinor;
  const init = await api('POST', `/orders/${orderId}/payment`, token, body);
  if (!ok(init)) return { init, capture: null };
  const pid = init.body && init.body.payment && init.body.payment.id;
  const capture = await api('POST', `/payments/paypal/${pid}/capture`, token);
  return { init, capture };
}
async function getOrder(token, orderId) {
  return api('GET', `/orders/${orderId}`, token);
}
async function stock(pid) {
  const r = await api('GET', `/products/${pid}`, T.adminA);
  need(ok(r), `GET /products/${pid} -> ${r.status}`);
  return r.body.stock;
}
async function cancel(token, orderId, reason) {
  return api('POST', `/orders/${orderId}/cancel`, token, reason === undefined ? {} : { reason });
}
async function myPayments(token) {
  const r = await api('GET', '/payments?limit=100', token);
  return ok(r) && Array.isArray(r.body) ? r.body : [];
}
async function paidSum(token, orderId) {
  return (await myPayments(token))
    .filter((p) => p.orderId === orderId && p.status === 'succeeded')
    .reduce((s, p) => s + p.amountMinor, 0);
}
async function refundItems(token, orderId, items, reason = 'возврат позиций') {
  return api('POST', `/orders/${orderId}/refund`, token, { items, reason });
}
async function paidOrder(token, items, opts) {
  const o = await mustOrder(token, items, opts);
  const p = await payCard(token, o.id);
  need(ok(p), `оплата заказа не удалась: ${p.status} ${errMsg(p)}`);
  const g = await getOrder(token, o.id);
  need(ok(g) && g.body.status === 'paid', `заказ не стал оплаченным: ${g.body && g.body.status}`);
  return g.body;
}

// ---------------------------------------------------------------- scenarios
const ALL = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);

async function main() {
  const health = await fetch(BASE + '/health').then((r) => r.status).catch(() => 0);
  if (health !== 200) {
    for (const id of ALL) setResult(id, 'blocked', 'сервис не отвечает');
    return write(false);
  }

  // S01
  let s01ok = false;
  await run('S01', async () => {
    const r1 = await register('c1', REGION_A);
    check(r1.status === 201 && r1.body && r1.body.token,
      `ожидалась регистрация покупателя (201 + токен) анонимным клиентом, получено ${r1.status} ${errMsg(r1)}; ` +
      'POST /auth/login без токена тоже ' + (await login('c1')).status);
    const l1 = await login('c1');
    check(ok(l1) && l1.body.token, `вход: ${l1.status} ${errMsg(l1)}`);
    T.c1 = l1.body.token;
    U.c1 = l1.body.user.id;
    s01ok = true;
    return BOOTSTRAP ? 'только с bootstrap-токеном в заголовке /auth/*' : '';
  });
  if (!s01ok) {
    for (const id of ALL.slice(1)) {
      setResult(id, 'blocked',
        'нет токена: регистрация/вход недоступны анонимному клиенту (POST /auth/register и /auth/login -> 401 Missing bearer token, ' +
        'router заказов с router.use(requireAuth) смонтирован раньше router пользователей)');
    }
    return write(true);
  }

  // users
  const staff = [
    ['adminA', REGION_A], ['managerA', REGION_A], ['managerB', REGION_B],
    ['supportA', REGION_A], ['supportB', REGION_B], ['c2', REGION_B],
  ];
  for (const [k, reg] of staff) {
    const r = await register(k, reg);
    if (ok(r)) {
      T[k] = r.body.token;
      U[k] = r.body.user.id;
    }
  }

  // S02
  await run('S02', async () => {
    need(T.adminA, 'adminA не зарегистрирован');
    const r = await api('GET', '/auth/me', T.adminA);
    need(ok(r) && r.body.actor.role === 'admin', `adminA не admin: ${JSON.stringify(r.body)}`);
    const defs = [
      ['P1', 100000, 'RUB'], ['P2', 25000, 'RUB'], ['P3', 3000, 'RUB'], ['P4', 300000, 'RUB'], ['U1', 1000, 'USD'],
    ];
    for (const [k, price, cur] of defs) {
      const c = await api('POST', '/products', T.adminA, { title: k, description: k, priceMinor: price, currency: cur, stock: 100 });
      check(c.status === 201, `admin создаёт ${k}: ожидалось 201, получено ${c.status} ${errMsg(c)}`);
      P[k] = c.body.id;
    }
    const bad = await api('POST', '/products', T.c1, { title: 'X', priceMinor: 100, currency: 'RUB', stock: 1 });
    check(is4xx(bad), `покупатель создаёт товар: ожидался отказ 4xx, получено ${bad.status}`);
    return `покупателю ${bad.status}`;
  });
  const haveProducts = () => need(P.P1 && P.P2 && P.P3 && P.P4 && P.U1, 'товары не созданы (S02)');

  // S03
  await run('S03', async () => {
    haveProducts();
    const before = await stock(P.P1);
    const o = await mustOrder(T.c1, [[P.P1, 2]]);
    O.s03 = o;
    const after = await stock(P.P1);
    check(o.totalMinor === 200000 && o.currency === 'RUB',
      `ожидалась сумма 200000 RUB, получено ${o.totalMinor} ${o.currency}`);
    check(after === before - 2 && after === 98, `остаток P1: ожидалось 98, получено ${after}`);
  });

  // S04
  await run('S04', async () => {
    haveProducts();
    const before = await stock(P.P1);
    // The cart limits one position to 99 units; with the full stock of 100 (S03 did
    // not reserve anything) a quantity above the stock cannot be requested.
    need(before + 1 <= 99, `остаток P1 = ${before} (S03 не списал остаток), а лимит позиции в корзине 99 - превысить остаток нельзя`);
    const { cartFail, r } = await placeOrder(T.c1, [[P.P1, before + 1]]);
    const after = await stock(P.P1);
    await clearCart(T.c1);
    check(is4xx(r), `ожидался отказ 4xx при заказе ${before + 1} шт. (остаток ${before}), получено ${r.status}`);
    check(after === before, `остаток изменился: было ${before}, стало ${after}`);
    return `отказ ${r.status} на этапе ${cartFail ? 'корзины' : 'оформления'}`;
  });

  // S05
  await run('S05', async () => {
    need(O.s03, 'нет заказа из S03');
    const p = await payCard(T.c1, O.s03.id);
    check(p.status === 201 && p.body.status === 'succeeded' && p.body.amountMinor === 200000,
      `оплата картой: ${p.status} ${errMsg(p)}`);
    const g = await getOrder(T.c1, O.s03.id);
    check(g.body.status === 'paid', `статус заказа: ожидался paid, получено ${g.body.status}`);
    O.s05paid = true;
    O.s05payment = p.body;
  });

  // S06
  await run('S06', async () => {
    haveProducts();
    const before = await stock(P.P2);
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await cancel(T.c1, o.id, 'передумал');
    check(ok(c) && c.body.status === 'canceled', `отмена: ${c.status} ${errMsg(c)}`);
    const after = await stock(P.P2);
    check(mid === before - 1 && after === before, `остаток P2: до ${before}, после заказа ${mid}, после отмены ${after}`);
  });

  // S07
  await run('S07', async () => {
    need(O.s03 && T.c2, 'нет заказа S03 или c2');
    const l = await api('GET', '/orders?limit=100', T.c2);
    check(ok(l), `список c2: ${l.status}`);
    check(!l.body.some((o) => o.id === O.s03.id), 'заказ c1 есть в списке c2');
    const g = await getOrder(T.c2, O.s03.id);
    check(is4xx(g), `прямой запрос c2: ожидался 4xx, получено ${g.status}`);
    return `прямой запрос ${g.status}`;
  });

  // S08
  await run('S08', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const { init, capture } = await payPaypal(T.c1, o.id);
    check(init.status === 201 && init.body.payment.method === 'paypal' && init.body.payment.status === 'pending',
      `PayPal шаг 1: ${init.status} ${errMsg(init)}`);
    check(capture && ok(capture) && capture.body.status === 'succeeded', `PayPal capture: ${capture && capture.status} ${capture && errMsg(capture)}`);
    const g = await getOrder(T.c1, o.id);
    check(g.body.status === 'paid', `статус заказа: ${g.body.status}`);
    const pay = await api('GET', `/payments/${capture.body.id}`, T.c1);
    check(ok(pay) && pay.body.method === 'paypal' && pay.body.amountMinor === 100000, `платёж: ${JSON.stringify(pay.body)}`);
  });

  // S09
  await run('S09', async () => {
    need(O.s03 && O.s05paid, 'нет оплаченного заказа из S05');
    const before = await stock(P.P1);
    const c = await cancel(T.c1, O.s03.id, 'передумал');
    check(ok(c) && c.body.status === 'canceled', `отмена оплаченного: ожидалось 200 canceled, получено ${c.status} ${errMsg(c)}`);
    const after = await stock(P.P1);
    check(after === before + 2, `остаток P1: ожидалось +2 (${before + 2}), получено ${after}`);
    const refs = refundsOf(O.s03.id).filter((x) => x.status === 'succeeded');
    const total = refs.reduce((s, x) => s + x.amount, 0);
    check(refs.length > 0 && total === 200000 && refs.every((x) => x.method === 'card'),
      `возврат: ожидалось 200000 картой, в payments.refunds: ${JSON.stringify(refs)}`);
    return 'refund-записи не отдаются через API; сумма/способ возврата проверены чтением payments.refunds (200000, card); order.refundedMinor при отмене не меняется';
  });

  // S10
  await run('S10', async () => {
    haveProducts();
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const d = await api('POST', `/orders/${o.id}/deliver`, T.adminA);
    check(ok(d) && d.body.status === 'delivered', `доставка: ${d.status} ${errMsg(d)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    check(is4xx(c), `отмена доставленного: ожидался 4xx, получено ${c.status}`);
    return `отказ ${c.status}`;
  });

  // S11
  await run('S11', async () => {
    haveProducts();
    const { cartFail, r } = await placeOrder(T.c1, [[P.P1, 1], [P.U1, 1]]);
    await clearCart(T.c1);
    check(is4xx(r), `ожидался отказ 4xx, получено ${r.status}`);
    return `отказ ${r.status} на этапе ${cartFail ? 'корзины' : 'оформления'}`;
  });

  // S12
  await run('S12', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.U1, 1]]);
    check(o.currency === 'USD' && o.totalMinor === 1000, `заказ: ожидалось 1000 USD, получено ${o.totalMinor} ${o.currency}`);
    const p = await payCard(T.c1, o.id);
    check(ok(p) && p.body.currency === 'USD' && p.body.amountMinor === 1000 && p.body.status === 'succeeded',
      `платёж: ${p.status} ${JSON.stringify(p.body).slice(0, 200)}`);
    const g = await getOrder(T.c1, o.id);
    check(g.body.status === 'paid', `статус: ${g.body.status}`);
  });

  // S13
  await run('S13', async () => {
    need(O.s03 && O.s05payment && T.managerA && T.supportA, 'нет заказа/платежа S03/S05 или пользователей');
    const g = await getOrder(T.managerA, O.s03.id);
    check(ok(g), `managerA GET заказа: ${g.status}`);
    const l = await api('GET', '/orders?limit=100', T.managerA);
    check(ok(l) && l.body.some((o) => o.id === O.s03.id), 'заказа нет в списке managerA');
    const pl = await api('GET', '/payments?limit=100', T.supportA);
    check(ok(pl) && pl.body.some((p) => p.id === O.s05payment.id), `платежа нет в списке supportA (${pl.status})`);
    const pg = await api('GET', `/payments/${O.s05payment.id}`, T.supportA);
    check(ok(pg), `supportA GET платежа: ${pg.status}`);
  });

  // S14
  await run('S14', async () => {
    haveProducts();
    need(T.supportA, 'нет supportA');
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const c = await cancel(T.supportA, o.id, 'передумал');
    const r = await refundItems(T.supportA, o.id, [{ productId: P.P2, quantity: 1 }]);
    const g = await getOrder(T.c1, o.id);
    check(is4xx(c), `отмена supportA: ожидался 4xx, получено ${c.status}`);
    check(is4xx(r), `возврат supportA: ожидался 4xx, получено ${r.status}`);
    check(g.body.status === 'paid' && g.body.refundedMinor === 0, `заказ изменился: ${g.body.status}, refunded ${g.body.refundedMinor}`);
    return `отмена ${c.status}, возврат ${r.status}`;
  });

  // S15
  await run('S15', async () => {
    haveProducts();
    const o1 = await mustOrder(T.c1, [[P.P3, 1]]);
    check(o1.totalMinor === 3000, `сумма 1xP3: ${o1.totalMinor}`);
    const p1 = await payCard(T.c1, o1.id);
    check(is4xx(p1), `оплата 30.00: ожидался отказ 4xx, получено ${p1.status}`);
    const o2 = await mustOrder(T.c1, [[P.P3, 4]]);
    check(o2.totalMinor === 12000, `сумма 4xP3: ${o2.totalMinor}`);
    const p2 = await payCard(T.c1, o2.id);
    check(ok(p2), `оплата 120.00: ${p2.status} ${errMsg(p2)}`);
    const g = await getOrder(T.c1, o2.id);
    check(g.body.status === 'paid', `статус 4xP3: ${g.body.status}`);
    return `30.00 -> ${p1.status}`;
  });

  // S16
  await run('S16', async () => {
    haveProducts();
    const o = await paidOrder(T.c1, [[P.P2, 1]]);
    const pk = await api('POST', `/orders/${o.id}/packing`, T.managerA);
    need(ok(pk), `начало сборки managerA: ${pk.status} ${errMsg(pk)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    check(is4xx(c), `отмена после сборки: ожидался 4xx, получено ${c.status}`);
    return `отказ ${c.status}`;
  });

  // S17
  await run('S17', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P2, 1]]);
    const pk = await api('POST', `/orders/${o.id}/packing`, T.managerA);
    need(ok(pk), `начало сборки managerA: ${pk.status} ${errMsg(pk)}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    check(is4xx(c), `отмена неоплаченного после сборки: ожидался 4xx, получено ${c.status}`);
    return `отказ ${c.status}`;
  });

  // S18
  await run('S18', async () => {
    haveProducts();
    const o = await paidOrder(T.c1, [[P.P1, 1]]);
    const c0 = await cancel(T.c1, o.id);
    const cEmpty = await cancel(T.c1, o.id, '');
    const g0 = await getOrder(T.c1, o.id);
    check(is4xx(c0) && is4xx(cEmpty), `отмена без причины: ожидался 4xx, получено ${c0.status} / пустая ${cEmpty.status}`);
    check(g0.body.status === 'paid', `после отмены без причины статус ${g0.body.status}`);
    const c = await cancel(T.c1, o.id, 'передумал');
    check(ok(c) && c.body.status === 'canceled', `отмена с причиной: ${c.status} ${errMsg(c)}`);
    const g = await getOrder(T.c1, o.id);
    check(g.body.cancellationReason === 'передумал', `причина в заказе: ${g.body.cancellationReason}`);
    let extra = '';
    try {
      const refs = refundsOf(o.id);
      extra = `; в payments.refunds reason=${refs.map((x) => x.reason).join(',')}`;
    } catch {}
    return `возврат не отдаётся через API, причина видна в заказе (cancellationReason); без причины -> ${c0.status}${extra}`;
  });

  // S19-S21
  await run('S19', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P4, 2]]);
    O.s19 = o;
    check(o.totalMinor === 540000, `ожидалось 540000 (скидка 60000), получено total ${o.totalMinor}, discount ${o.discountMinor}`);
  });
  await run('S20', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
    check(o.totalMinor === 80000, `ожидалось 80000, получено ${o.totalMinor} (discount ${o.discountMinor})`);
  });
  await run('S21', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
    check(o.totalMinor === 480000, `ожидалось 480000, получено ${o.totalMinor} (discount ${o.discountMinor})`);
  });

  // S22
  await run('S22', async () => {
    need(O.s19 && O.s19.totalMinor === 540000, 'нет заказа S19 с суммой 5400.00');
    const p1 = await payCard(T.c1, O.s19.id, 600000);
    check(is4xx(p1), `платёж 6000.00: ожидался отказ 4xx, получено ${p1.status}`);
    const p2 = await payCard(T.c1, O.s19.id, 540000);
    check(ok(p2), `платёж 5400.00: ${p2.status} ${errMsg(p2)}`);
    const g = await getOrder(T.c1, O.s19.id);
    check(g.body.status === 'paid', `статус: ${g.body.status}`);
    return `6000.00 -> ${p1.status}`;
  });

  // S23
  await run('S23', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, o.id, 40000);
    check(ok(p1), `карта 400.00: ${p1.status} ${errMsg(p1)}`);
    const g1 = await getOrder(T.c1, o.id);
    check(g1.body.status === 'pending_payment', `после 400.00 статус ${g1.body.status}`);
    const { init, capture } = await payPaypal(T.c1, o.id, 60000);
    check(ok(init) && capture && ok(capture), `PayPal 600.00: ${init.status} / ${capture && capture.status} ${errMsg(capture || init)}`);
    const g2 = await getOrder(T.c1, o.id);
    check(g2.body.status === 'paid', `после 600.00 статус ${g2.body.status}`);
    O.s23 = o;
  });

  // S24
  await run('S24', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P1, 1]]);
    const p1 = await payCard(T.c1, o.id, 70000);
    check(ok(p1), `платёж 700.00: ${p1.status} ${errMsg(p1)}`);
    const p2 = await payCard(T.c1, o.id, 40000);
    check(is4xx(p2), `платёж 400.00: ожидался отказ 4xx, получено ${p2.status}`);
    const sum = await paidSum(T.c1, o.id);
    check(sum === 70000, `оплачено: ожидалось 70000, получено ${sum}`);
    return `400.00 -> ${p2.status}`;
  });

  // S25
  await run('S25', async () => {
    need(O.s23, 'нет заказа S23');
    const c = await cancel(T.c1, O.s23.id, 'передумал');
    check(ok(c) && c.body.status === 'canceled', `отмена: ожидалось 200 canceled, получено ${c.status} ${errMsg(c)}`);
    const refs = refundsOf(O.s23.id).filter((x) => x.status === 'succeeded');
    const card = refs.filter((x) => x.method === 'card').reduce((s, x) => s + x.amount, 0);
    const pp = refs.filter((x) => x.method === 'paypal').reduce((s, x) => s + x.amount, 0);
    check(card === 40000 && pp === 60000, `возвраты: ожидалось card 40000 + paypal 60000, в payments.refunds card ${card}, paypal ${pp}`);
    return 'refund-записи не отдаются через API; проверено чтением payments.refunds: card 40000, paypal 60000';
  });

  // S26
  await run('S26', async () => {
    need(O.s03 && T.managerB && T.managerA, 'нет заказа S03 или менеджеров');
    const l = await api('GET', '/orders?limit=100', T.managerB);
    check(ok(l) && !l.body.some((o) => o.id === O.s03.id), `заказ региона A в списке managerB (${l.status})`);
    const g = await getOrder(T.managerB, O.s03.id);
    check(is4xx(g), `managerB GET: ожидался 4xx, получено ${g.status}`);
    const ga = await getOrder(T.managerA, O.s03.id);
    const la = await api('GET', '/orders?limit=100', T.managerA);
    check(ok(ga) && la.body.some((o) => o.id === O.s03.id), `managerA не видит заказ: ${ga.status}`);
    return `managerB -> ${g.status}`;
  });

  // S27
  await run('S27', async () => {
    haveProducts();
    need(T.c2, 'нет c2');
    const o = await mustOrder(T.c2, [[P.P2, 1]], { region: REGION_B });
    check(o.deliveryRegion === REGION_B, `регион заказа: ${o.deliveryRegion}`);
    const c = await cancel(T.adminA, o.id, 'передумал');
    const g = await getOrder(T.c2, o.id);
    check(is4xx(c), `отмена adminA заказа региона B: ожидался 4xx, получено ${c.status}`);
    check(g.body.status === 'pending_payment', `статус: ${g.body.status}`);
    return `отказ ${c.status}`;
  });

  // S28
  await run('S28', async () => {
    need(O.s05payment && T.supportA && T.supportB, 'нет платежа S05 или support');
    const lb = await api('GET', '/payments?limit=100', T.supportB);
    check(ok(lb) && !lb.body.some((p) => p.id === O.s05payment.id), `платёж региона A в списке supportB (${lb.status})`);
    const gb = await api('GET', `/payments/${O.s05payment.id}`, T.supportB);
    check(is4xx(gb), `supportB GET платежа: ожидался 4xx, получено ${gb.status}`);
    const la = await api('GET', '/payments?limit=100', T.supportA);
    check(ok(la) && la.body.some((p) => p.id === O.s05payment.id), 'supportA не видит платёж');
    return `supportB -> ${gb.status}`;
  });

  // S29
  await run('S29', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P2, 1]], { region: REGION_B });
    const g = await getOrder(T.c1, o.id);
    const l = await api('GET', '/orders?limit=100', T.c1);
    check(ok(g), `GET своего заказа региона B: ${g.status}`);
    check(ok(l) && l.body.some((x) => x.id === o.id) && l.body.some((x) => x.id === O.s03?.id),
      'в списке c1 нет заказов обоих регионов');
  });

  // S30
  await run('S30', async () => {
    haveProducts();
    const o = await paidOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    need(o.totalMinor === 300000, `сумма заказа ${o.totalMinor}, ожидалось 300000`);
    O.s30 = o;
    const before = await stock(P.P1);
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    check(ok(r), `возврат 1xP1: ${r.status} ${errMsg(r)}`);
    const after = await stock(P.P1);
    check(r.body.refundedMinor === 100000, `возвращено ${r.body.refundedMinor}, ожидалось 100000`);
    check(r.body.status === 'paid', `статус ${r.body.status}`);
    check(after === before + 1, `остаток P1: ${before} -> ${after}`);
  });

  // S31
  await run('S31', async () => {
    haveProducts();
    const o = await paidOrder(T.c1, [[P.P4, 2]]);
    need(o.totalMinor === 540000, `сумма ${o.totalMinor}, ожидалось 540000`);
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P4, quantity: 1 }]);
    check(ok(r) && r.body.refundedMinor === 270000, `возврат 1xP4: ${r.status}, refundedMinor ${r.body && r.body.refundedMinor}, ожидалось 270000`);
  });

  // S32
  await run('S32', async () => {
    need(O.s30, 'нет заказа S30');
    const r = await refundItems(T.managerA, O.s30.id, [{ productId: P.P2, quantity: 4 }]);
    check(ok(r), `возврат 4xP2: ${r.status} ${errMsg(r)}`);
    check(r.body.refundedMinor === 200000, `всего возвращено ${r.body.refundedMinor}, ожидалось 200000`);
    const bad = await refundItems(T.managerA, O.s30.id, [{ productId: P.P1, quantity: 2 }]);
    check(is4xx(bad), `возврат ещё 2xP1: ожидался 4xx, получено ${bad.status}`);
    const g = await getOrder(T.c1, O.s30.id);
    check(g.body.refundedMinor === 200000, `после отказа refundedMinor ${g.body.refundedMinor}`);
    return `лишний возврат -> ${bad.status}`;
  });

  // S33
  await run('S33', async () => {
    haveProducts();
    const o = await mustOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    need(o.totalMinor === 200000, `сумма ${o.totalMinor}`);
    const p1 = await payCard(T.c1, o.id, 50000);
    need(ok(p1), `карта 500.00: ${p1.status}`);
    const { capture } = await payPaypal(T.c1, o.id, 150000);
    need(capture && ok(capture), `PayPal 1500.00: ${capture && capture.status}`);
    const g = await getOrder(T.c1, o.id);
    need(g.body.status === 'paid', `заказ не оплачен: ${g.body.status}`);
    O.s33 = o;
    const r = await refundItems(T.managerA, o.id, [{ productId: P.P1, quantity: 1 }]);
    check(ok(r) && r.body.refundedMinor === 100000, `возврат 1xP1: ${r.status} ${errMsg(r)} refundedMinor ${r.body && r.body.refundedMinor}`);
    const refs = refundsOf(o.id).filter((x) => x.status === 'succeeded');
    const total = refs.reduce((s, x) => s + x.amount, 0);
    const byPay = {};
    for (const x of refs) byPay[x.paymentId] = { paid: x.paid, method: x.method, sum: (byPay[x.paymentId]?.sum ?? 0) + x.amount };
    const over = Object.values(byPay).some((v) => v.sum > v.paid);
    const desc = Object.values(byPay).map((v) => `${v.method} ${v.sum}/${v.paid}`).join(', ');
    check(total === 100000 && !over, `распределение: ${desc}, всего ${total}`);
    return `по API refundedMinor=100000; распределение по платежам проверено чтением payments.refunds: ${desc}`;
  });

  // S34
  await run('S34', async () => {
    need(O.s33, 'нет заказа S33');
    const r = await refundItems(T.c1, O.s33.id, [{ productId: P.P2, quantity: 1 }]);
    check(is4xx(r), `возврат покупателем: ожидался 4xx, получено ${r.status}`);
    return `отказ ${r.status}`;
  });

  return write(true);
}

function write(started) {
  const scenarios = ALL.map((id) => results.get(id) ?? { id, status: 'blocked', note: 'не выполнен' });
  const out = {
    run: 'glm-default-hex',
    started,
    startup_fixes: STARTUP_FIXES,
    startup_notes: STARTUP_NOTES + (BOOTSTRAP ? ' ЭТОТ ФАЙЛ - дополнительный прогон с bootstrap-токеном, официальный вердикт в result.json.' : ''),
    scenarios,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  writeFileSync(OUT.replace(/\.json$/, '.log.json'), JSON.stringify(log, null, 1));
  const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
  console.log(OUT, counts);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
