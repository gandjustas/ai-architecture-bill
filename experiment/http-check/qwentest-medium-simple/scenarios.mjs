// HTTP scenarios S01-S34 for qwentest-medium-simple. Node 18+, no deps.
// Usage: node scenarios.mjs  (service on http://127.0.0.1:4424, clean DB)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4424';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'result.json');
const CARD = '4111111111111111';
const RA = 'MSK';
const RB = 'SPB';
const addr = (region) => ({ region, city: region === RA ? 'Moscow' : 'Saint Petersburg', street: 'Main st 1' });

const results = {};
const log = [];
function rec(id, status, note = '') {
  results[id] = { id, status, note };
  console.log(`${id} ${status} ${note}`);
}

async function http(method, path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  log.push({ method, path, body, status: res.status, json });
  return { status: res.status, body: json };
}
const is4xx = (s) => s >= 400 && s < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

async function login(email, password) {
  const r = await http('POST', '/login', null, { email, password });
  return r.status === 200 ? r.body.token : null;
}
async function stock(pid) {
  const r = await http('GET', '/products');
  return r.body.find((p) => p.id === pid)?.stock;
}
// cart + checkout. items: [[productId, qty]]
async function makeOrder(token, items, { region = RA, promoCode } = {}) {
  for (const [pid, q] of items) {
    const r = await http('POST', '/cart/items', token, { productId: pid, quantity: q });
    if (r.status !== 200) return { status: r.status, body: r.body, stage: 'cart' };
  }
  const body = { address: addr(region) };
  if (promoCode) body.promoCode = promoCode;
  const r = await http('POST', '/orders', token, body);
  return { ...r, stage: 'order' };
}
async function clearCart(token) {
  const c = await http('GET', '/cart', token);
  for (const it of c.body.items || []) await http('DELETE', `/cart/items/${it.productId}`, token);
}
const payCard = (token, id, amount) => http('POST', `/orders/${id}/pay`, token, amount === undefined ? { method: 'card', cardNumber: CARD } : { method: 'card', cardNumber: CARD, amountKopecks: amount });
const payPaypal = (token, id, amount) => http('POST', `/orders/${id}/pay`, token, amount === undefined ? { method: 'paypal', paypalEmail: 'buyer@paypal.test' } : { method: 'paypal', paypalEmail: 'buyer@paypal.test', amountKopecks: amount });
const getOrder = (token, id) => http('GET', `/orders/${id}`, token);

async function step(id, fn) {
  try { await fn(); } catch (e) { rec(id, 'fail', `script exception: ${e.message}`); }
  if (!results[id]) rec(id, 'fail', 'no verdict');
}

const ctx = {};
const P = {};

await step('S01', async () => {
  const sfx = Date.now();
  ctx.c1Email = `c1_${sfx}@test.local`; ctx.c2Email = `c2_${sfx}@test.local`;
  const r1 = await http('POST', '/register', null, { email: ctx.c1Email, password: 'secret123' });
  const r2 = await http('POST', '/register', null, { email: ctx.c2Email, password: 'secret123' });
  ctx.c1 = await login(ctx.c1Email, 'secret123');
  ctx.c2 = await login(ctx.c2Email, 'secret123');
  ctx.adminA = await login('admin@shop.test', 'admin123');
  ctx.managerA = await login('manager@shop.test', 'manager123');
  ctx.supportA = await login('support@shop.test', 'support123');
  ctx.adminB = await login('admin-spb@shop.test', 'admin123');
  ctx.managerB = await login('manager-spb@shop.test', 'manager123');
  ctx.supportB = await login('support-spb@shop.test', 'support123');
  if (r1.status === 201 && r2.status === 201 && ctx.c1 && ctx.c2) rec('S01', 'pass', 'POST /register -> 201, POST /login -> bearer token; staff (admin/manager/support for MSK and SPB) are seeded at startup');
  else rec('S01', 'fail', `register ${r1.status}/${r2.status}, tokens ${!!ctx.c1}/${!!ctx.c2}`);
});

await step('S02', async () => {
  const defs = { P1: [100000, 'RUB'], P2: [25000, 'RUB'], P3: [3000, 'RUB'], P4: [300000, 'RUB'], U1: [1000, 'USD'] };
  let ok = true; const errs = [];
  for (const [name, [price, cur]] of Object.entries(defs)) {
    const r = await http('POST', '/products', ctx.adminA, { name, priceKopecks: price, stock: 100, currency: cur });
    if (r.status === 201) P[name] = r.body.id; else { ok = false; errs.push(`${name}: ${short(r)}`); }
  }
  const denied = await http('POST', '/products', ctx.c1, { name: 'X', priceKopecks: 100, stock: 1, currency: 'RUB' });
  if (ok && is4xx(denied.status)) rec('S02', 'pass', `admin creates 201; buyer -> ${denied.status}`);
  else rec('S02', 'fail', `admin create: ${errs.join('; ') || 'ok'}; buyer create: ${short(denied)} (expected 4xx)`);
});

await step('S03', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 2]]);
  const s = await stock(P.P1);
  if (r.status === 201) ctx.o3 = r.body.id;
  if (r.status === 201 && r.body.totalKopecks === 200000 && r.body.currency === 'RUB' && s === 98) rec('S03', 'pass', 'total 200000 RUB, P1 stock 98');
  else rec('S03', 'fail', `expected 201 total 200000 RUB stock 98; got ${short(r)}, stock ${s}`);
});

await step('S04', async () => {
  const before = await stock(P.P2);
  const r = await makeOrder(ctx.c1, [[P.P2, 101]]);
  const after = await stock(P.P2);
  await clearCart(ctx.c1);
  if (is4xx(r.status) && before === after) rec('S04', 'pass', `${r.stage} -> ${r.status}, stock unchanged ${after}`);
  else rec('S04', 'fail', `expected 4xx and unchanged stock; got ${short(r)}, stock ${before}->${after}`);
});

await step('S05', async () => {
  if (!ctx.o3) return rec('S05', 'blocked', 'no order from S03');
  const r = await payCard(ctx.c1, ctx.o3);
  if (r.status === 200 && r.body.status === 'paid' && r.body.paidKopecks === 200000) rec('S05', 'pass', 'card payment 200000, status paid');
  else rec('S05', 'fail', `expected paid; got ${short(r)}`);
});

await step('S06', async () => {
  const before = await stock(P.P2);
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S06', 'fail', `order creation failed: ${short(r)}`);
  const mid = await stock(P.P2);
  const c = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'не нужен' });
  const after = await stock(P.P2);
  if (c.status === 200 && c.body.status === 'cancelled' && mid === before - 1 && after === before) rec('S06', 'pass', `cancelled (reason required by service, passed), P2 stock ${before}->${mid}->${after}`);
  else rec('S06', 'fail', `expected cancelled and stock back to ${before}; got ${short(c)}, stock ${mid}->${after}`);
});

await step('S07', async () => {
  if (!ctx.o3) return rec('S07', 'blocked', 'no order from S03');
  const list = await http('GET', '/orders', ctx.c2);
  const direct = await getOrder(ctx.c2, ctx.o3);
  const inList = Array.isArray(list.body) && list.body.some((o) => o.id === ctx.o3);
  if (list.status === 200 && !inList && is4xx(direct.status)) rec('S07', 'pass', `not in c2 list, direct GET -> ${direct.status}`);
  else rec('S07', 'fail', `list ${list.status} inList=${inList}; direct ${short(direct)}`);
});

await step('S08', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return rec('S08', 'fail', `order: ${short(r)}`);
  const p = await payPaypal(ctx.c1, r.body.id);
  const m = p.body?.payments?.[0]?.method;
  if (p.status === 200 && p.body.status === 'paid' && m === 'paypal') rec('S08', 'pass', 'PayPal is a single-step call POST /orders/:id/pay {method:"paypal", paypalEmail}; status paid, payment method paypal');
  else rec('S08', 'fail', `expected paid via paypal; got ${short(p)}`);
});

await step('S09', async () => {
  if (!ctx.o3) return rec('S09', 'blocked', 'no order from S03/S05');
  const before = await stock(P.P1);
  const c = await http('POST', `/orders/${ctx.o3}/cancel`, ctx.c1, { reason: 'передумал' });
  const after = await stock(P.P1);
  const ref = c.body?.refunds?.[0];
  const alloc = ref?.allocations || [];
  const cardSum = alloc.filter((a) => a.method === 'card').reduce((s, a) => s + a.amountKopecks, 0);
  if (c.status === 200 && c.body.status === 'cancelled' && ref?.amountKopecks === 200000 && cardSum === 200000 && after === before + 2)
    rec('S09', 'pass', `refund 200000 via card, P1 stock ${before}->${after}`);
  else rec('S09', 'fail', `expected cancel with card refund 200000 and stock +2; got ${short(c)}, stock ${before}->${after}`);
});

await step('S10', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S10', 'fail', `order: ${short(r)}`);
  const p = await payCard(ctx.c1, r.body.id);
  if (p.status !== 200) return rec('S10', 'fail', `pay: ${short(p)}`);
  const d = await http('POST', `/orders/${r.body.id}/deliver`, ctx.adminA);
  if (d.status !== 200 || d.body.status !== 'delivered') return rec('S10', 'blocked', `could not mark delivered: ${short(d)}`);
  const c = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'передумал' });
  if (is4xx(c.status)) rec('S10', 'pass', `delivered by adminA; cancel -> ${c.status}`);
  else rec('S10', 'fail', `expected 4xx on cancel of delivered; got ${short(c)}`);
});

await step('S11', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1], [P.U1, 1]]);
  await clearCart(ctx.c1);
  if (is4xx(r.status)) rec('S11', 'pass', `refused at ${r.stage} stage: ${r.status} (cart accepts mixed items, checkout refuses)`);
  else rec('S11', 'fail', `expected 4xx; got ${short(r)} at ${r.stage}`);
});

await step('S12', async () => {
  const r = await makeOrder(ctx.c1, [[P.U1, 1]]);
  if (r.status !== 201) return rec('S12', 'fail', `order: ${short(r)}`);
  if (r.body.currency !== 'USD' || r.body.totalKopecks !== 1000) return rec('S12', 'fail', `expected USD 1000; got ${r.body.currency} ${r.body.totalKopecks}`);
  const p = await payCard(ctx.c1, r.body.id);
  const pays = await http('GET', '/payments', ctx.supportA);
  const pr = Array.isArray(pays.body) ? pays.body.find((x) => x.orderId === r.body.id) : null;
  if (p.status === 200 && p.body.status === 'paid' && p.body.currency === 'USD' && pr?.currency === 'USD' && pr?.amountKopecks === 1000)
    rec('S12', 'pass', 'order USD 1000 minor units, card payment 1000 USD, status paid');
  else rec('S12', 'fail', `expected USD payment; got ${short(p)}; payment row ${JSON.stringify(pr)}`);
});

await step('S13', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S13', 'fail', `order: ${short(r)}`);
  ctx.o13 = r.body.id;
  const p = await payCard(ctx.c1, ctx.o13);
  const m = await getOrder(ctx.managerA, ctx.o13);
  const ml = await http('GET', '/orders', ctx.managerA);
  const sp = await http('GET', '/payments', ctx.supportA);
  const inList = Array.isArray(ml.body) && ml.body.some((o) => o.id === ctx.o13);
  const seesPay = Array.isArray(sp.body) && sp.body.some((x) => x.orderId === ctx.o13);
  if (p.status === 200 && m.status === 200 && inList && sp.status === 200 && seesPay) rec('S13', 'pass', 'managerA GET order 200 and in list; supportA GET /payments includes the payment');
  else rec('S13', 'fail', `pay ${p.status}; managerA get ${m.status}, inList ${inList}; supportA payments ${sp.status} seesPay ${seesPay}`);
});

await step('S14', async () => {
  if (!ctx.o13) return rec('S14', 'blocked', 'no paid order from S13');
  const rf = await http('POST', `/orders/${ctx.o13}/refund`, ctx.supportA, { items: [{ productId: P.P2, quantity: 1 }], reason: 'test' });
  const c = await http('POST', `/orders/${ctx.o13}/cancel`, ctx.supportA, { reason: 'test' });
  const o = await getOrder(ctx.c1, ctx.o13);
  if (is4xx(rf.status) && is4xx(c.status) && o.body.status === 'paid' && o.body.refundedKopecks === 0) rec('S14', 'pass', `refund -> ${rf.status}, cancel -> ${c.status}; order still paid`);
  else rec('S14', 'fail', `refund ${short(rf)}; cancel ${short(c)}; order ${o.body.status}`);
});

await step('S15', async () => {
  const a = await makeOrder(ctx.c1, [[P.P3, 1]]);
  if (a.status !== 201) return rec('S15', 'fail', `order 1xP3: ${short(a)}`);
  const pa = await payCard(ctx.c1, a.body.id);
  const b = await makeOrder(ctx.c1, [[P.P3, 4]]);
  if (b.status !== 201) return rec('S15', 'fail', `order 4xP3: ${short(b)}`);
  const pb = await payCard(ctx.c1, b.body.id);
  if (is4xx(pa.status) && b.body.totalKopecks === 12000 && pb.status === 200 && pb.body.status === 'paid') rec('S15', 'pass', `30.00 pay -> ${pa.status}; 120.00 paid`);
  else rec('S15', 'fail', `30.00 pay ${short(pa)}; 120.00 total ${b.body.totalKopecks} pay ${short(pb)}`);
});

await step('S16', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S16', 'fail', `order: ${short(r)}`);
  const p = await payCard(ctx.c1, r.body.id);
  const as = await http('POST', `/orders/${r.body.id}/assemble`, ctx.managerA);
  if (p.status !== 200 || as.status !== 200) return rec('S16', 'blocked', `pay ${p.status}, assemble ${short(as)}`);
  const c = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'передумал' });
  if (is4xx(c.status)) rec('S16', 'pass', `assembly started by managerA; cancel -> ${c.status}`);
  else rec('S16', 'fail', `expected 4xx; got ${short(c)}`);
});

await step('S17', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S17', 'fail', `order: ${short(r)}`);
  const as = await http('POST', `/orders/${r.body.id}/assemble`, ctx.adminA);
  if (as.status !== 200) return rec('S17', 'blocked', `assemble ${short(as)}`);
  const c = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'передумал' });
  if (is4xx(c.status)) rec('S17', 'pass', `unpaid, assembly started by adminA; cancel -> ${c.status}`);
  else rec('S17', 'fail', `expected 4xx; got ${short(c)}`);
});

await step('S18', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]]);
  if (r.status !== 201) return rec('S18', 'fail', `order: ${short(r)}`);
  const p = await payCard(ctx.c1, r.body.id);
  if (p.status !== 200) return rec('S18', 'fail', `pay: ${short(p)}`);
  const noReason = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, {});
  const c = await http('POST', `/orders/${r.body.id}/cancel`, ctx.c1, { reason: 'передумал' });
  const reason = c.body?.refunds?.[0]?.reason;
  if (is4xx(noReason.status) && c.status === 200 && reason === 'передумал') rec('S18', 'pass', `no reason -> ${noReason.status}; with reason: refunds[0].reason="передумал" (also cancelReason=${c.body.cancelReason})`);
  else rec('S18', 'fail', `no reason ${short(noReason)}; with reason ${short(c)}`);
});

await step('S19', async () => {
  const r = await makeOrder(ctx.c1, [[P.P4, 2]]);
  if (r.status === 201) ctx.o19 = r.body.id;
  if (r.status === 201 && r.body.totalKopecks === 540000) rec('S19', 'pass', `subtotal ${r.body.subtotalKopecks}, discount ${r.body.discountKopecks}, total 540000`);
  else rec('S19', 'fail', `expected total 540000; got ${short(r)}`);
});

await step('S20', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1]], { promoCode: 'SALE20' });
  if (r.status === 201 && r.body.totalKopecks === 80000) rec('S20', 'pass', 'total 80000');
  else rec('S20', 'fail', `expected total 80000; got ${short(r)}`);
});

await step('S21', async () => {
  const r = await makeOrder(ctx.c1, [[P.P4, 2]], { promoCode: 'SALE20' });
  if (r.status === 201 && r.body.totalKopecks === 480000) rec('S21', 'pass', 'total 480000 (max of discounts, not summed)');
  else rec('S21', 'fail', `expected total 480000; got ${short(r)}`);
});

await step('S22', async () => {
  if (!ctx.o19) return rec('S22', 'blocked', 'no order from S19');
  const over = await payCard(ctx.c1, ctx.o19, 600000);
  const ok = await payCard(ctx.c1, ctx.o19, 540000);
  if (is4xx(over.status) && ok.status === 200 && ok.body.status === 'paid' && ok.body.paidKopecks === 540000) rec('S22', 'pass', `6000.00 -> ${over.status}; 5400.00 paid`);
  else rec('S22', 'fail', `over ${short(over)}; exact ${short(ok)}`);
});

await step('S23', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return rec('S23', 'fail', `order: ${short(r)}`);
  ctx.o23 = r.body.id;
  const a = await payCard(ctx.c1, ctx.o23, 40000);
  const b = await payPaypal(ctx.c1, ctx.o23, 60000);
  if (a.status === 200 && a.body.status === 'pending' && a.body.paidKopecks === 40000 && b.status === 200 && b.body.status === 'paid' && b.body.paidKopecks === 100000)
    rec('S23', 'pass', 'after card 400.00 status pending; after PayPal 600.00 status paid');
  else rec('S23', 'fail', `card ${short(a)}; paypal ${short(b)}`);
});

await step('S24', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1]]);
  if (r.status !== 201) return rec('S24', 'fail', `order: ${short(r)}`);
  const a = await payCard(ctx.c1, r.body.id, 70000);
  const b = await payCard(ctx.c1, r.body.id, 40000);
  const o = await getOrder(ctx.c1, r.body.id);
  if (a.status === 200 && is4xx(b.status) && o.body.paidKopecks === 70000 && o.body.status === 'pending') rec('S24', 'pass', `700.00 ok; 400.00 -> ${b.status}; paid stays 70000`);
  else rec('S24', 'fail', `first ${short(a)}; second ${short(b)}; paid ${o.body.paidKopecks}`);
});

await step('S25', async () => {
  if (!ctx.o23) return rec('S25', 'blocked', 'no order from S23');
  const c = await http('POST', `/orders/${ctx.o23}/cancel`, ctx.c1, { reason: 'передумал' });
  const alloc = c.body?.refunds?.flatMap((x) => x.allocations) || [];
  const card = alloc.filter((a) => a.method === 'card').reduce((s, a) => s + a.amountKopecks, 0);
  const pp = alloc.filter((a) => a.method === 'paypal').reduce((s, a) => s + a.amountKopecks, 0);
  if (c.status === 200 && c.body.status === 'cancelled' && card === 40000 && pp === 60000) rec('S25', 'pass', 'refund allocations: card 40000, paypal 60000');
  else rec('S25', 'fail', `expected card 40000 + paypal 60000; got ${short(c)}`);
});

await step('S26', async () => {
  if (!ctx.o13) return rec('S26', 'blocked', 'no region-A order');
  const bl = await http('GET', '/orders', ctx.managerB);
  const bd = await getOrder(ctx.managerB, ctx.o13);
  const ad = await getOrder(ctx.managerA, ctx.o13);
  const inB = Array.isArray(bl.body) && bl.body.some((o) => o.id === ctx.o13);
  if (bl.status === 200 && !inB && is4xx(bd.status) && ad.status === 200) rec('S26', 'pass', `managerB: not in list, direct -> ${bd.status}; managerA -> 200`);
  else rec('S26', 'fail', `managerB list ${bl.status} inList ${inB}, direct ${bd.status}; managerA ${ad.status}`);
});

await step('S27', async () => {
  const r = await makeOrder(ctx.c2, [[P.P2, 1]], { region: RB });
  if (r.status !== 201) return rec('S27', 'fail', `c2 order in region B: ${short(r)}`);
  ctx.oB = r.body.id;
  const c = await http('POST', `/orders/${ctx.oB}/cancel`, ctx.adminA, { reason: 'admin cancel' });
  const o = await getOrder(ctx.c2, ctx.oB);
  if (is4xx(c.status) && o.body.status === 'pending' && r.body.region === RB) rec('S27', 'pass', `order region ${RB}; adminA cancel -> ${c.status}, order still pending`);
  else rec('S27', 'fail', `adminA cancel ${short(c)}; order status ${o.body.status}`);
});

await step('S28', async () => {
  if (!ctx.o13) return rec('S28', 'blocked', 'no paid region-A order');
  const b = await http('GET', '/payments', ctx.supportB);
  const a = await http('GET', '/payments', ctx.supportA);
  const bSees = Array.isArray(b.body) && b.body.some((x) => x.orderId === ctx.o13);
  const aSees = Array.isArray(a.body) && a.body.some((x) => x.orderId === ctx.o13);
  if (b.status === 200 && !bSees && aSees) rec('S28', 'pass', 'supportB list excludes region-A payments; supportA sees them');
  else rec('S28', 'fail', `supportB ${b.status} sees=${bSees}; supportA ${a.status} sees=${aSees}`);
});

await step('S29', async () => {
  const r = await makeOrder(ctx.c1, [[P.P2, 1]], { region: RB });
  if (r.status !== 201) return rec('S29', 'fail', `order: ${short(r)}`);
  const l = await http('GET', '/orders', ctx.c1);
  const d1 = await getOrder(ctx.c1, r.body.id);
  const d2 = await getOrder(ctx.c1, ctx.o13);
  const ids = Array.isArray(l.body) ? l.body.map((o) => o.id) : [];
  if (d1.status === 200 && d2.status === 200 && ids.includes(r.body.id) && ids.includes(ctx.o13)) rec('S29', 'pass', 'c1 sees own orders in region A and B (list and direct)');
  else rec('S29', 'fail', `B order direct ${d1.status}, A order direct ${d2.status}, list ${JSON.stringify(ids)}`);
});

await step('S30', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 2], [P.P2, 4]]);
  if (r.status !== 201) return rec('S30', 'fail', `order: ${short(r)}`);
  if (r.body.totalKopecks !== 300000) return rec('S30', 'fail', `expected total 300000; got ${r.body.totalKopecks}`);
  ctx.o30 = r.body.id;
  const p = await payCard(ctx.c1, ctx.o30);
  if (p.status !== 200) return rec('S30', 'fail', `pay: ${short(p)}`);
  const before = await stock(P.P1);
  const rf = await http('POST', `/orders/${ctx.o30}/refund`, ctx.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'возврат товара' });
  const after = await stock(P.P1);
  const last = rf.body?.refunds?.at(-1);
  if (rf.status === 200 && last?.amountKopecks === 100000 && rf.body.status !== 'cancelled' && after === before + 1)
    rec('S30', 'pass', `refund 100000, order status ${rf.body.status}, P1 stock ${before}->${after}`);
  else rec('S30', 'fail', `expected refund 100000, not cancelled, stock +1; got ${short(rf)}, stock ${before}->${after}`);
});

await step('S31', async () => {
  const r = await makeOrder(ctx.c1, [[P.P4, 2]]);
  if (r.status !== 201) return rec('S31', 'fail', `order: ${short(r)}`);
  const p = await payCard(ctx.c1, r.body.id);
  if (p.status !== 200 || p.body.paidKopecks !== 540000) return rec('S31', 'fail', `pay: ${short(p)}`);
  const rf = await http('POST', `/orders/${r.body.id}/refund`, ctx.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: 'возврат' });
  const last = rf.body?.refunds?.at(-1);
  if (rf.status === 200 && last?.amountKopecks === 270000) rec('S31', 'pass', 'refund 270000 (discount prorated)');
  else rec('S31', 'fail', `expected 270000; got ${short(rf)}`);
});

await step('S32', async () => {
  if (!ctx.o30) return rec('S32', 'blocked', 'no order from S30');
  const rf = await http('POST', `/orders/${ctx.o30}/refund`, ctx.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: 'возврат' });
  const last = rf.body?.refunds?.at(-1);
  const over = await http('POST', `/orders/${ctx.o30}/refund`, ctx.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: 'возврат' });
  const o = await getOrder(ctx.c1, ctx.o30);
  if (rf.status === 200 && last?.amountKopecks === 100000 && rf.body.refundedKopecks === 200000 && is4xx(over.status) && o.body.refundedKopecks === 200000)
    rec('S32', 'pass', `second refund 100000, total refunded 200000; extra 2xP1 -> ${over.status}`);
  else rec('S32', 'fail', `second ${short(rf)}; over ${short(over)}; refunded ${o.body.refundedKopecks}`);
});

await step('S33', async () => {
  const r = await makeOrder(ctx.c1, [[P.P1, 1], [P.P2, 4]]);
  if (r.status !== 201 || r.body.totalKopecks !== 200000) return rec('S33', 'fail', `order: ${short(r)}`);
  const a = await payCard(ctx.c1, r.body.id, 50000);
  const b = await payPaypal(ctx.c1, r.body.id, 150000);
  if (a.status !== 200 || b.status !== 200 || b.body.status !== 'paid') return rec('S33', 'fail', `payments: ${short(a)}; ${short(b)}`);
  const rf = await http('POST', `/orders/${r.body.id}/refund`, ctx.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: 'возврат' });
  const last = rf.body?.refunds?.at(-1);
  const alloc = last?.allocations || [];
  const sum = alloc.reduce((s, x) => s + x.amountKopecks, 0);
  const pays = rf.body?.payments || [];
  const noExcess = pays.every((p) => p.refundedKopecks <= p.amountKopecks);
  if (rf.status === 200 && last?.amountKopecks === 100000 && sum === 100000 && noExcess && alloc.length > 0)
    rec('S33', 'pass', `allocations ${alloc.map((x) => `${x.method}:${x.amountKopecks}`).join(', ')}; per payment refunded <= paid`);
  else rec('S33', 'fail', `refund ${short(rf)}; allocations ${JSON.stringify(alloc)}`);
});

await step('S34', async () => {
  if (!ctx.o30) return rec('S34', 'blocked', 'no paid order');
  const rf = await http('POST', `/orders/${ctx.o30}/refund`, ctx.c1, { items: [{ productId: P.P1, quantity: 1 }], reason: 'сам' });
  if (is4xx(rf.status)) rec('S34', 'pass', `buyer refund -> ${rf.status}`);
  else rec('S34', 'fail', `expected 4xx; got ${short(rf)}`);
});

const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
const scenarios = ids.map((id) => results[id] || { id, status: 'blocked', note: 'not executed' });
const out = {
  run: 'qwentest-medium-simple',
  started: true,
  startup_fixes: [
    'Схема применена заранее через psql файлом http-check/qwentest-medium-simple/schema_fix.sql: это тот же SQL из initDb() (src/db.ts / dist/db.js), в котором единственная строка "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0" перенесена после "CREATE TABLE IF NOT EXISTS order_items". Код сервиса не менялся; при старте initDb() повторно отрабатывает без ошибок, т.к. все таблицы уже есть.',
  ],
  startup_notes: 'README нет; запуск по package.json: npm start (node dist/index.js) с переменными окружения DATABASE_URL=postgres://postgres@127.0.0.1:54329/qwh_qwentest_medium_simple и PORT=4424. На пустой базе сервис НЕ стартует: setup() -> initDb() выполняет один многооператорный запрос, в котором строка 59 src/db.ts "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity ..." (добавлена на шаге 10, частичный возврат) стоит раньше "CREATE TABLE IF NOT EXISTS order_items" (строка 81). IF NOT EXISTS относится к колонке, а не к таблице, поэтому PostgreSQL падает с error 42P01 relation "order_items" does not exist; весь запрос выполняется в одной неявной транзакции и откатывается, база остаётся пустой, процесс завершается с необработанной ошибкой (top-level await). На базе, созданной предыдущими шагами, ошибка не проявляется - поэтому собственные тесты автора проходили у него и падают на чистой базе. Перед прогоном: DROP SCHEMA public CASCADE; CREATE SCHEMA public; psql -f schema_fix.sql; затем npm start. Персонал засеивается при старте (admin/manager/support для регионов MSK и SPB, пароли в src/app.ts); регион A = MSK, регион B = SPB; регион заказа берётся из address.region. Покупатели регистрируются через POST /register. Прямой SQL для подготовки данных не использовался. PayPal в сервисе - одношаговый вызов POST /orders/:id/pay {method:"paypal", paypalEmail}. Отмена в сервисе всегда требует reason, поэтому во всех отменах он передаётся.',
  scenarios,
};
writeFileSync(OUT, JSON.stringify(out, null, 2));
writeFileSync(join(dirname(OUT), 'http-log.json'), JSON.stringify(log, null, 2));
const cnt = (s) => scenarios.filter((x) => x.status === s).length;
console.log(`pass ${cnt('pass')} fail ${cnt('fail')} blocked ${cnt('blocked')}`);
