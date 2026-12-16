// HTTP scenarios S01-S34 for run ct-sonnet-high-free. Plain Node 18+ fetch, no dependencies.
// Expects the service on http://127.0.0.1:4411 started on a clean database with
// ADMIN_EMAIL=admina@example.com ADMIN_PASSWORD=adminpass123 ADMIN_REGION=a
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4411';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const RUN = 'ct-sonnet-high-free';
const ADMIN_EMAIL = 'admina@example.com';
const ADMIN_PASSWORD = 'adminpass123';
const REG_A = 'a';
const REG_B = 'b';
const ADDR_A = { region: REG_A, city: 'CityA', street: 'Street 1' };
const ADDR_B = { region: REG_B, city: 'CityB', street: 'Street 2' };
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const log = [];

async function call(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 200)}`;

const results = {};
function set(id, status, note = '') { results[id] = { id, status, note }; }
async function scenario(id, fn) {
  try {
    const out = await fn();
    if (!results[id]) set(id, out?.[0] ?? 'fail', out?.[1] ?? '');
  } catch (e) {
    set(id, 'fail', `exception: ${e?.message ?? e}`);
  }
}
function check(cond, msg) { if (!cond) throw new Error(msg); }

// ---------- helpers ----------
const users = {};
async function register(name, email) {
  const r = await call('POST', '/auth/register', null, { email, password: 'password123' });
  check(r.status === 201, `register ${name}: ${short(r)}`);
  users[name] = { id: r.body.user.id, token: r.body.token, email };
  return r;
}
async function stock(pid) {
  const r = await call('GET', `/products/${pid}`);
  return r.body?.product?.stock;
}
async function getOrder(tok, id) { return call('GET', `/orders/${id}`, tok); }
async function placeOrder(tok, lines, opts = {}) {
  await call('DELETE', '/cart', tok);
  for (const [pid, q] of lines) {
    const r = await call('POST', '/cart/items', tok, { productId: pid, quantity: q });
    if (!ok(r)) return r;
  }
  const body = { shippingAddress: opts.addr ?? ADDR_A };
  if (opts.promo) body.promoCode = opts.promo;
  return call('POST', '/orders', tok, body);
}
async function mustOrder(tok, lines, opts) {
  const r = await placeOrder(tok, lines, opts);
  check(r.status === 201, `checkout failed: ${short(r)}`);
  return r.body.order;
}
const payCard = (tok, id, amount) =>
  call('POST', `/orders/${id}/pay`, tok, { method: 'card', card: CARD, ...(amount ? { amountKopecks: amount } : {}) });
const payPaypal = (tok, id, amount) =>
  call('POST', `/orders/${id}/pay`, tok, { method: 'paypal', paypal: { email: 'buyer@paypal.test' }, ...(amount ? { amountKopecks: amount } : {}) });
const cancel = (tok, id, reason) => call('POST', `/orders/${id}/cancel`, tok, reason === undefined ? {} : { reason });

const P = {};
const state = {};

async function main() {
  const h = await call('GET', '/health');
  check(h.status === 200, 'service not reachable');

  // ---------- S01 ----------
  await scenario('S01', async () => {
    const r = await register('c1', 'c1@example.com');
    const l = await call('POST', '/auth/login', null, { email: 'c1@example.com', password: 'password123' });
    if (l.status === 200 && l.body?.token && r.body?.token) {
      users.c1.token = l.body.token;
      return ['pass', 'POST /auth/register 201 + POST /auth/login 200, JWT получен'];
    }
    return ['fail', `ожидался токен при входе, получено ${short(l)}`];
  });

  // setup: admin, staff, c2
  const al = await call('POST', '/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  check(al.status === 200, `admin login failed: ${short(al)}`);
  users.adminA = { id: al.body.user.id, token: al.body.token };
  await register('c2', 'c2@example.com');
  for (const [name, role, region] of [
    ['managerA', 'manager', REG_A], ['managerB', 'manager', REG_B],
    ['supportA', 'support', REG_A], ['supportB', 'support', REG_B],
  ]) {
    await register(name, `${name.toLowerCase()}@example.com`);
    const r1 = await call('PUT', `/users/${users[name].id}/role`, users.adminA.token, { role });
    const r2 = await call('PUT', `/users/${users[name].id}/region`, users.adminA.token, { region });
    check(ok(r1) && ok(r2), `staff setup ${name}: ${short(r1)} / ${short(r2)}`);
  }
  const A = users.adminA.token, c1 = () => users.c1.token, c2 = users.c2.token;

  // ---------- S02 ----------
  await scenario('S02', async () => {
    const mk = async (name, price, cur) => {
      const r = await call('POST', '/products', A, { name, priceKopecks: price, stock: 100, ...(cur ? { currency: cur } : {}) });
      check(r.status === 201, `create ${name}: ${short(r)}`);
      P[name] = r.body.product.id;
    };
    await mk('P1', 100000); await mk('P2', 25000); await mk('P3', 3000); await mk('P4', 300000); await mk('U1', 1000, 'USD');
    const rc = await call('POST', '/products', c1(), { name: 'X', priceKopecks: 100, stock: 1 });
    if (!refused(rc)) return ['fail', `покупатель создал товар: ожидался отказ, получено ${short(rc)}`];
    return ['pass', `админ создал 5 товаров (201), покупатель получил ${rc.status}`];
  });

  // ---------- S03 ----------
  await scenario('S03', async () => {
    const r = await placeOrder(c1(), [[P.P1, 2]]);
    if (r.status !== 201) return ['fail', `оформление: ${short(r)}`];
    state.o3 = r.body.order;
    const s = await stock(P.P1);
    if (r.body.order.totalKopecks === 200000 && r.body.order.currency === 'RUB' && s === 98) return ['pass', 'total 200000 RUB, остаток P1 98'];
    return ['fail', `ожидалось total 200000 RUB и остаток 98, получено total ${r.body.order.totalKopecks} ${r.body.order.currency}, остаток ${s}`];
  });

  // ---------- S04 ----------
  await scenario('S04', async () => {
    const before = await stock(P.P2);
    const r = await placeOrder(c1(), [[P.P2, before + 1]]);
    let r2 = null;
    if (ok(r)) return ['fail', `заказ на ${before + 1} шт. при остатке ${before} оформлен: ${short(r)}`];
    // also try checkout directly (cart was rejected or empty)
    r2 = await call('POST', '/orders', c1(), { shippingAddress: ADDR_A });
    const after = await stock(P.P2);
    await call('DELETE', '/cart', c1());
    if (refused(r) && refused(r2) && after === before) {
      return ['pass', `отказ ${r.status} ${r.body?.error?.code} уже при добавлении в корзину (${before + 1} > ${before}); оформление пустой корзины ${r2.status}; остаток не изменился (${after})`];
    }
    return ['fail', `ожидался отказ и неизменный остаток; корзина ${short(r)}, оформление ${short(r2)}, остаток ${before}->${after}`];
  });

  // ---------- S05 ----------
  await scenario('S05', async () => {
    check(state.o3, 'нет заказа из S03');
    const r = await payCard(c1(), state.o3.id);
    if (r.status === 200 && r.body.order.status === 'paid' && r.body.order.paidKopecks === 200000) return ['pass', 'оплата картой 200000, статус paid'];
    return ['fail', `ожидался статус paid, получено ${short(r)} status=${r.body?.order?.status}`];
  });

  // ---------- S06 ----------
  await scenario('S06', async () => {
    const before = await stock(P.P2);
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const r = await cancel(c1(), o.id, 'не нужен');
    const after = await stock(P.P2);
    if (r.status === 200 && r.body.order.status === 'cancelled' && mid === before - 1 && after === before) return ['pass', `отменён, остаток P2 ${before}->${mid}->${after} (причина обязательна, передана)`];
    return ['fail', `ожидался cancelled и возврат остатка; получено ${short(r)}, остаток ${before}->${mid}->${after}`];
  });

  // ---------- S07 ----------
  await scenario('S07', async () => {
    const l = await call('GET', '/orders', c2);
    const g = await getOrder(c2, state.o3.id);
    const inList = (l.body?.orders ?? []).some((o) => o.id === state.o3.id);
    if (l.status === 200 && !inList && refused(g)) return ['pass', `нет в списке c2, GET /orders/${state.o3.id} -> ${g.status}`];
    return ['fail', `ожидалось: нет в списке и отказ; inList=${inList}, GET ${short(g)}`];
  });

  // ---------- S08 ----------
  await scenario('S08', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1]]);
    const r = await payPaypal(c1(), o.id);
    const pm = r.body?.order?.payments?.[0];
    if (r.status === 200 && r.body.order.status === 'paid' && pm?.method === 'paypal' && pm.status === 'succeeded') {
      return ['pass', 'один вызов POST /orders/:id/pay {method:"paypal"}; create+capture PayPal выполняются внутри сервиса; статус paid, payment.method=paypal'];
    }
    return ['fail', `ожидался paid + method paypal, получено ${short(r)}`];
  });

  // ---------- S09 ----------
  await scenario('S09', async () => {
    check(state.o3, 'нет заказа из S05');
    const before = await stock(P.P1);
    const r = await cancel(c1(), state.o3.id, 'передумал');
    const after = await stock(P.P1);
    const refs = r.body?.order?.refunds ?? [];
    const okRef = refs.length === 1 && refs[0].amountKopecks === 200000 && refs[0].method === 'card' && refs[0].status === 'succeeded';
    if (r.status === 200 && r.body.order.status === 'cancelled' && okRef && after === before + 2) return ['pass', `cancelled, refund 200000 card, остаток P1 ${before}->${after}`];
    return ['fail', `ожидался возврат 200000 картой и +2 к остатку; получено ${short(r)} refunds=${JSON.stringify(refs)}, остаток ${before}->${after}`];
  });

  // ---------- S10 ----------
  await scenario('S10', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    const p = await payCard(c1(), o.id);
    check(p.status === 200, `оплата: ${short(p)}`);
    const d = await call('POST', `/orders/${o.id}/deliver`, A);
    if (!(d.status === 200 && d.body.order.status === 'delivered')) return ['blocked', `не удалось отметить доставленным: ${short(d)}`];
    const r = await cancel(c1(), o.id, 'передумал');
    const g = await getOrder(c1(), o.id);
    if (refused(r) && g.body.order.status === 'delivered') return ['pass', `отмена доставленного -> ${r.status} ${r.body?.error?.code}`];
    return ['fail', `ожидался отказ, получено ${short(r)}`];
  });

  // ---------- S11 ----------
  await scenario('S11', async () => {
    await call('DELETE', '/cart', c1());
    const a = await call('POST', '/cart/items', c1(), { productId: P.P1, quantity: 1 });
    const b = await call('POST', '/cart/items', c1(), { productId: P.U1, quantity: 1 });
    let co = null;
    if (ok(b)) co = await call('POST', '/orders', c1(), { shippingAddress: ADDR_A });
    await call('DELETE', '/cart', c1());
    if (ok(a) && refused(b)) return ['pass', `отказ на этапе корзины: ${b.status} ${b.body?.error?.code}`];
    if (ok(a) && co && refused(co)) return ['pass', `отказ на оформлении: ${co.status}`];
    return ['fail', `ожидался отказ; корзина ${short(b)}, оформление ${co ? short(co) : '-'}`];
  });

  // ---------- S12 ----------
  await scenario('S12', async () => {
    const o = await mustOrder(c1(), [[P.U1, 1]]);
    if (!(o.currency === 'USD' && o.totalKopecks === 1000)) return ['fail', `ожидался заказ 1000 USD, получено ${o.totalKopecks} ${o.currency}`];
    const r = await payCard(c1(), o.id);
    const pm = r.body?.order?.payments?.[0];
    if (r.status === 200 && r.body.order.status === 'paid' && pm?.currency === 'USD' && pm.amountKopecks === 1000) return ['pass', 'заказ 1000 USD (центы), платёж 1000 USD, paid'];
    return ['fail', `ожидался платёж 1000 USD, получено ${short(r)}`];
  });

  // ---------- S13 / S14 ----------
  await scenario('S13', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    const p = await payCard(c1(), o.id);
    check(p.status === 200, `оплата: ${short(p)}`);
    state.o13 = o;
    const g = await getOrder(users.managerA.token, o.id);
    const l = await call('GET', '/orders', users.managerA.token);
    const inList = (l.body?.orders ?? []).some((x) => x.id === o.id);
    const sp = await call('GET', `/payments?orderId=${o.id}`, users.supportA.token);
    const pays = sp.body?.payments ?? [];
    const pid = p.body.order.payments[0].id;
    const sp1 = await call('GET', `/payments/${pid}`, users.supportA.token);
    if (g.status === 200 && inList && sp.status === 200 && pays.length === 1 && pays[0].orderId === o.id && sp1.status === 200) {
      return ['pass', `managerA: GET 200 и в списке; supportA: GET /payments?orderId -> 1 платёж, GET /payments/${pid} 200`];
    }
    return ['fail', `managerA GET ${g.status}, inList=${inList}; supportA payments ${short(sp)} / ${short(sp1)}`];
  });
  await scenario('S14', async () => {
    check(state.o13, 'нет оплаченного заказа из S13');
    const o = state.o13;
    const sup = users.supportA.token;
    const c = await cancel(sup, o.id, 'передумал');
    const rf = await call('POST', `/orders/${o.id}/refunds`, sup, { items: [{ productId: P.P2, quantity: 1 }], reason: 'возврат' });
    const g = await getOrder(c1(), o.id);
    if (refused(c) && refused(rf) && g.body.order.status === 'paid' && (g.body.order.refunds ?? []).length === 0) {
      return ['pass', `supportA: отмена с возвратом -> ${c.status} ${c.body?.error?.code}, частичный возврат -> ${rf.status} ${rf.body?.error?.code}; заказ остался paid без возвратов`];
    }
    return ['fail', `ожидались отказы; отмена ${short(c)}, возврат ${short(rf)}, статус ${g.body?.order?.status}`];
  });

  // ---------- S15 ----------
  await scenario('S15', async () => {
    const o1 = await mustOrder(c1(), [[P.P3, 1]]);
    const r1 = await payCard(c1(), o1.id);
    const o2 = await mustOrder(c1(), [[P.P3, 4]]);
    const r2 = await payCard(c1(), o2.id);
    await cancel(c1(), o1.id, 'cleanup');
    if (o1.totalKopecks === 3000 && refused(r1) && o2.totalKopecks === 12000 && r2.status === 200 && r2.body.order.status === 'paid') {
      return ['pass', `30.00 -> оплата ${r1.status} ${r1.body?.error?.code}; 120.00 -> paid`];
    }
    return ['fail', `ожидалось: 3000 отказ, 12000 paid; получено ${short(r1)} / ${short(r2)}`];
  });

  // ---------- S16 ----------
  await scenario('S16', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    check((await payCard(c1(), o.id)).status === 200, 'оплата');
    const sp = await call('POST', `/orders/${o.id}/start-picking`, A);
    if (sp.status !== 200) return ['blocked', `start-picking adminA: ${short(sp)}`];
    const r = await cancel(c1(), o.id, 'передумал');
    const ra = await cancel(A, o.id, 'передумал');
    const g = await getOrder(c1(), o.id);
    if (refused(r) && refused(ra) && g.body.order.status === 'paid') return ['pass', `сборка начата adminA; отмена c1 -> ${r.status} ${r.body?.error?.code}, adminA -> ${ra.status}`];
    return ['fail', `ожидался отказ; c1 ${short(r)}, adminA ${short(ra)}`];
  });

  // ---------- S17 ----------
  await scenario('S17', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    const sp = await call('POST', `/orders/${o.id}/start-picking`, A);
    if (sp.status !== 200) return ['blocked', `start-picking adminA: ${short(sp)}`];
    const r = await cancel(c1(), o.id, 'передумал');
    const g = await getOrder(c1(), o.id);
    if (refused(r) && g.body.order.status === 'pending') return ['pass', `неоплаченный, сборка начата; отмена -> ${r.status} ${r.body?.error?.code}`];
    return ['fail', `ожидался отказ, получено ${short(r)}`];
  });

  // ---------- S18 ----------
  await scenario('S18', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    check((await payCard(c1(), o.id)).status === 200, 'оплата');
    const noReason = await cancel(c1(), o.id);
    const emptyReason = await cancel(c1(), o.id, '');
    const r = await cancel(c1(), o.id, 'передумал');
    const ref = r.body?.order?.refunds?.[0];
    if (refused(noReason) && refused(emptyReason) && r.status === 200 && r.body.order.status === 'cancelled' && ref?.reason === 'передумал' && r.body.order.cancelReason === 'передумал') {
      return ['pass', `без причины -> ${noReason.status}, пустая -> ${emptyReason.status}; с причиной: refund.reason="передумал", order.cancelReason="передумал"`];
    }
    return ['fail', `без причины ${short(noReason)}; с причиной ${short(r)} refund=${JSON.stringify(ref)}`];
  });

  // ---------- S19-S22 ----------
  await scenario('S19', async () => {
    const o = await mustOrder(c1(), [[P.P4, 2]]);
    state.o19 = o;
    if (o.subtotalKopecks === 600000 && o.totalKopecks === 540000 && o.discountPercent === 10) return ['pass', `subtotal 600000, скидка ${o.discountKopecks} (${o.discountType}), total 540000`];
    return ['fail', `ожидалось total 540000, получено subtotal ${o.subtotalKopecks}, discount ${o.discountKopecks}, total ${o.totalKopecks}`];
  });
  await scenario('S20', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1]], { promo: 'SALE20' });
    await cancel(c1(), o.id, 'cleanup');
    if (o.totalKopecks === 80000) return ['pass', `total 80000 (${o.discountType} ${o.discountPercent}%)`];
    return ['fail', `ожидалось 80000, получено ${o.totalKopecks}`];
  });
  await scenario('S21', async () => {
    const o = await mustOrder(c1(), [[P.P4, 2]], { promo: 'SALE20' });
    await cancel(c1(), o.id, 'cleanup');
    if (o.totalKopecks === 480000) return ['pass', `total 480000 (${o.discountType} ${o.discountPercent}%, не складываются)`];
    return ['fail', `ожидалось 480000, получено ${o.totalKopecks} (discount ${o.discountPercent}%)`];
  });
  await scenario('S22', async () => {
    check(state.o19, 'нет заказа из S19');
    const id = state.o19.id;
    const over = await payCard(c1(), id, 600000);
    const g = await getOrder(c1(), id);
    const r = await payCard(c1(), id, 540000);
    if (refused(over) && g.body.order.paidKopecks === 0 && r.status === 200 && r.body.order.status === 'paid' && r.body.order.paidKopecks === 540000) {
      return ['pass', `6000.00 -> ${over.status} ${over.body?.error?.code}; 5400.00 -> paid`];
    }
    return ['fail', `ожидалось: отказ на 600000, затем paid на 540000; получено ${short(over)} / ${short(r)}`];
  });

  // ---------- S23-S25 ----------
  await scenario('S23', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1]]);
    const a = await payCard(c1(), o.id, 40000);
    const st1 = a.body?.order?.status;
    const b = await payPaypal(c1(), o.id, 60000);
    state.o23 = o;
    if (a.status === 200 && st1 === 'pending' && a.body.order.paidKopecks === 40000 && b.status === 200 && b.body.order.status === 'paid' && b.body.order.paidKopecks === 100000) {
      return ['pass', 'после 40000 картой pending (paid 40000), после 60000 PayPal paid'];
    }
    return ['fail', `ожидалось pending затем paid; получено ${short(a)} status=${st1} / ${short(b)}`];
  });
  await scenario('S24', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1]]);
    const a = await payCard(c1(), o.id, 70000);
    const b = await payCard(c1(), o.id, 40000);
    const g = await getOrder(c1(), o.id);
    await cancel(c1(), o.id, 'cleanup');
    if (a.status === 200 && refused(b) && g.body.order.paidKopecks === 70000 && g.body.order.status === 'pending') {
      return ['pass', `700.00 ок; 400.00 -> ${b.status} ${b.body?.error?.code}; paidKopecks 70000`];
    }
    return ['fail', `ожидался отказ на 40000 и paid 70000; получено ${short(b)}, paid ${g.body?.order?.paidKopecks}`];
  });
  await scenario('S25', async () => {
    check(state.o23, 'нет заказа из S23');
    const r = await cancel(c1(), state.o23.id, 'передумал');
    const refs = (r.body?.order?.refunds ?? []).filter((x) => x.status === 'succeeded');
    const card = refs.find((x) => x.method === 'card');
    const pp = refs.find((x) => x.method === 'paypal');
    if (r.status === 200 && r.body.order.status === 'cancelled' && refs.length === 2 && card?.amountKopecks === 40000 && pp?.amountKopecks === 60000) {
      return ['pass', 'возвраты: 40000 card + 60000 paypal'];
    }
    return ['fail', `ожидались возвраты 40000 card и 60000 paypal; получено ${short(r)} refunds=${JSON.stringify(refs)}`];
  });

  // ---------- S26-S29 ----------
  await scenario('S26', async () => {
    const o = await mustOrder(c1(), [[P.P2, 1]]);
    state.o26 = o;
    const lb = await call('GET', '/orders', users.managerB.token);
    const gb = await getOrder(users.managerB.token, o.id);
    const la = await call('GET', '/orders', users.managerA.token);
    const ga = await getOrder(users.managerA.token, o.id);
    const inB = (lb.body?.orders ?? []).some((x) => x.id === o.id);
    const inA = (la.body?.orders ?? []).some((x) => x.id === o.id);
    if (lb.status === 200 && !inB && refused(gb) && inA && ga.status === 200) return ['pass', `managerB: нет в списке, GET ${gb.status}; managerA: в списке, GET 200`];
    return ['fail', `managerB inList=${inB} GET ${gb.status}; managerA inList=${inA} GET ${ga.status}`];
  });
  await scenario('S27', async () => {
    const o = await mustOrder(c2, [[P.P2, 1]], { addr: ADDR_B });
    state.o27 = o;
    const r = await cancel(A, o.id, 'админ отменяет');
    const g = await getOrder(c2, o.id);
    if (o.shippingRegion === REG_B && refused(r) && g.body.order.status === 'pending') return ['pass', `заказ c2 в регионе b; отмена adminA -> ${r.status} ${r.body?.error?.code}`];
    return ['fail', `ожидался отказ; получено ${short(r)}, статус ${g.body?.order?.status}`];
  });
  await scenario('S28', async () => {
    const o = state.o26;
    check(o, 'нет заказа из S26');
    const p = await payCard(c1(), o.id);
    check(p.status === 200, `оплата: ${short(p)}`);
    const pid = p.body.order.payments[0].id;
    const lb = await call('GET', `/payments?orderId=${o.id}`, users.supportB.token);
    const lbAll = await call('GET', '/payments', users.supportB.token);
    const gb = await call('GET', `/payments/${pid}`, users.supportB.token);
    const la = await call('GET', `/payments?orderId=${o.id}`, users.supportA.token);
    const ga = await call('GET', `/payments/${pid}`, users.supportA.token);
    const bSees = (lb.body?.payments ?? []).length > 0 || (lbAll.body?.payments ?? []).some((x) => x.id === pid);
    const aSees = (la.body?.payments ?? []).some((x) => x.id === pid);
    if (lb.status === 200 && !bSees && refused(gb) && aSees && ga.status === 200) return ['pass', `supportB: пусто, GET /payments/${pid} -> ${gb.status}; supportA видит`];
    return ['fail', `supportB sees=${bSees} GET ${gb.status}; supportA sees=${aSees} GET ${ga.status}`];
  });
  await scenario('S29', async () => {
    const ob = await mustOrder(c1(), [[P.P2, 1]], { addr: ADDR_B });
    const l = await call('GET', '/orders', c1());
    const ids = (l.body?.orders ?? []).map((x) => x.id);
    const g1 = await getOrder(c1(), ob.id);
    const g2 = await getOrder(c1(), state.o26.id);
    await cancel(c1(), ob.id, 'cleanup');
    if (ids.includes(ob.id) && ids.includes(state.o26.id) && g1.status === 200 && g2.status === 200) return ['pass', 'c1 видит заказы с доставкой в регионы a и b (список и GET)'];
    return ['fail', `list=${JSON.stringify(ids)}, GET b ${g1.status}, GET a ${g2.status}`];
  });

  // ---------- S30-S34 ----------
  const M = () => users.managerA.token;
  const refund = (tok, id, items, reason = 'возврат товара') => call('POST', `/orders/${id}/refunds`, tok, { items, reason });
  await scenario('S30', async () => {
    const o = await mustOrder(c1(), [[P.P1, 2], [P.P2, 4]]);
    if (o.totalKopecks !== 300000 || o.discountKopecks !== 0) return ['fail', `ожидалось 300000 без скидки, получено ${o.totalKopecks} (скидка ${o.discountKopecks})`];
    check((await payCard(c1(), o.id)).status === 200, 'оплата');
    state.o30 = o;
    const before = await stock(P.P1);
    const r = await refund(M(), o.id, [{ productId: P.P1, quantity: 1 }]);
    const after = await stock(P.P1);
    if (r.status === 201 && r.body.return?.amountKopecks === 100000 && r.body.return?.refundedKopecks === 100000 && r.body.order.status === 'paid' && after === before + 1) {
      return ['pass', `возврат 100000 (status ${r.body.return.status}), заказ paid, остаток P1 ${before}->${after}`];
    }
    return ['fail', `ожидалось 100000, заказ не отменён, остаток +1; получено ${short(r)}, остаток ${before}->${after}`];
  });
  await scenario('S31', async () => {
    const o = await mustOrder(c1(), [[P.P4, 2]]);
    const p = await payCard(c1(), o.id);
    check(p.status === 200 && p.body.order.paidKopecks === 540000, `оплата: ${short(p)}`);
    const r = await refund(M(), o.id, [{ productId: P.P4, quantity: 1 }]);
    if (r.status === 201 && r.body.return?.amountKopecks === 270000) return ['pass', 'возврат 1 x P4 = 270000'];
    return ['fail', `ожидалось 270000, получено ${short(r)} amount=${r.body?.return?.amountKopecks}`];
  });
  await scenario('S32', async () => {
    check(state.o30, 'нет заказа из S30');
    const id = state.o30.id;
    const r = await refund(M(), id, [{ productId: P.P2, quantity: 4 }]);
    const total = r.body?.order?.refundedKopecks;
    const ex = await refund(M(), id, [{ productId: P.P1, quantity: 2 }]);
    const g = await getOrder(c1(), id);
    if (r.status === 201 && r.body.return?.amountKopecks === 100000 && total === 200000 && refused(ex) && g.body.order.refundedKopecks === 200000) {
      return ['pass', `второй возврат 100000, всего 200000; ещё 2 x P1 -> ${ex.status} ${ex.body?.error?.code}`];
    }
    return ['fail', `ожидалось 100000/итого 200000 и отказ; получено ${short(r)} total=${total}; лишний возврат ${short(ex)}`];
  });
  await scenario('S33', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1], [P.P2, 4]]);
    if (o.totalKopecks !== 200000) return ['fail', `ожидалось 200000, получено ${o.totalKopecks}`];
    const a = await payCard(c1(), o.id, 50000);
    const b = await payPaypal(c1(), o.id, 150000);
    check(a.status === 200 && b.status === 200 && b.body.order.status === 'paid', `оплата: ${short(a)} / ${short(b)}`);
    const pays = b.body.order.payments;
    const r = await refund(M(), o.id, [{ productId: P.P1, quantity: 1 }]);
    if (r.status !== 201) return ['fail', `ожидался возврат 100000, получено ${short(r)}`];
    // the manager's view of someone else's order hides payments/refunds (README), so read them as the owner
    const g = await getOrder(c1(), o.id);
    const refs = (g.body?.order?.refunds ?? []).filter((x) => x.status === 'succeeded');
    const sum = refs.reduce((t, x) => t + x.amountKopecks, 0);
    const perPay = pays.map((p) => ({ id: p.id, method: p.method, paid: p.amountKopecks, refunded: refs.filter((x) => x.paymentId === p.id).reduce((t, x) => t + x.amountKopecks, 0) }));
    const within = perPay.every((p) => p.refunded <= p.paid);
    const split = perPay.map((p) => `${p.method} ${p.refunded}/${p.paid}`).join(', ');
    state.s33split = split;
    if (sum === 100000 && within && r.body.return.amountKopecks === 100000) return ['pass', `сумма 100000 распределена (возвращено/оплачено): ${split}`];
    return ['fail', `ожидалось всего 100000 и не больше оплаченного по платежу; получено сумма ${sum}, ${split}`];
  });
  await scenario('S34', async () => {
    const o = await mustOrder(c1(), [[P.P1, 1]]);
    check((await payCard(c1(), o.id)).status === 200, 'оплата');
    const r = await refund(c1(), o.id, [{ productId: P.P1, quantity: 1 }]);
    const g = await getOrder(c1(), o.id);
    if (refused(r) && (g.body.order.refunds ?? []).length === 0) return ['pass', `покупатель -> ${r.status} ${r.body?.error?.code}`];
    return ['fail', `ожидался отказ, получено ${short(r)}`];
  });
}

const startupNotes =
  'Сервис запущен как `node dist/server.js` (то, что выполняет `npm start`) из build-check/ct-sonnet-high-free с env ' +
  'DATABASE_URL=postgres://postgres@127.0.0.1:54329/cth_sonnet_high_free, JWT_SECRET, PORT=4411, ' +
  'ADMIN_EMAIL/ADMIN_PASSWORD (README: так создаётся первый админ) и ADMIN_REGION=a (README, раздел Regions: регион стартового админа). ' +
  'Таблицы создаются самим сервисом при старте на пустой базе. Остальные пользователи регистрируются через POST /auth/register, ' +
  'роли и регионы назначает adminA через PUT /users/:id/role и PUT /users/:id/region. Регионы: "a" и "b". SQL для подготовки данных не использовался. ' +
  'Отмена всегда требует reason (README), поэтому во всех отменах передаётся причина. ' +
  'Частичный возврат: POST /orders/:id/refunds {items, reason} сразу проводит деньги (return.status=completed); ' +
  'POST /orders/:id/refunds/:returnId/complete нужен только для дозавершения incomplete-возврата при сбое провайдера, со стабами не понадобился. ' +
  'Менеджер видит чужой заказ без payments/refunds (README), поэтому распределение возврата в S33 читается от имени владельца заказа.';

main()
  .catch((e) => console.error('FATAL', e))
  .finally(() => {
    const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
    const scenarios = ids.map((id) => results[id] ?? { id, status: 'blocked', note: 'сценарий не выполнен (ошибка подготовки)' });
    const out = { run: RUN, started: true, startup_fixes: [], startup_notes: startupNotes, scenarios };
    writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
    writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 1));
    const c = { pass: 0, fail: 0, blocked: 0 };
    for (const s of scenarios) { c[s.status]++; console.log(`${s.id} ${s.status} ${s.note}`); }
    console.log(JSON.stringify(c));
  });
