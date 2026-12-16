// HTTP scenarios S01-S34 for run sonnet-medium-simple, per-step variant (steps 00..10).
// Based on http-check/sonnet-medium-simple/scenarios.mjs; calls are adapted to the API of each commit.
// Usage: STEP=NN BASE_URL=http://127.0.0.1:<port> DB_NAME=<db> OUT=<NN.result.json> COMMIT=<sha7> [STARTED=0 STARTUP_NOTES=..] node scenarios-step.mjs
// The service must run on a clean DB with ADMIN_EMAIL=adminA@test.local.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const STEP = process.env.STEP;
const S = Number(STEP);
const BASE = process.env.BASE_URL;
const DB_NAME = process.env.DB_NAME;
const OUT = process.env.OUT;
const COMMIT = process.env.COMMIT || "";
const STARTED = process.env.STARTED !== "0";
if (!STEP || !BASE || !OUT) throw new Error("STEP, BASE_URL, OUT are required");
// last scenario number in scope for each step
const SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][S];
const inScope = (id) => Number(id.slice(1)) <= SCOPE;
const ADMIN_EMAIL = "adminA@test.local";
const PASS = "secret123";
const RA = "A";
const RB = "B";
const ADDR_A = { region: RA, line: "Street A, 1" };
const ADDR_B = { region: RB, line: "Street B, 2" };
const CARD = "4111111111111111";
const PAYPAL = "buyer@paypal.test";

const results = new Map();
const log = [];
function set(id, status, note = "") {
  results.set(id, { id, status, note });
  console.log(`${id} ${status}${note ? " - " + note : ""}`);
}

async function req(method, path, token, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, body, status: r.status, resp: json });
  return { status: r.status, body: json };
}
const is4xx = (s) => s >= 400 && s < 500;
const fmt = (r) => `${r.status} ${JSON.stringify(r.body)}`.slice(0, 300);

// ---------- helpers bound to the API ----------
const T = {};
async function register(email, region) {
  return req("POST", "/register", null, { email, password: PASS, ...(region && S >= 9 ? { region } : {}) });
}
async function login(email) {
  const r = await req("POST", "/login", null, { email, password: PASS });
  return r.body?.token;
}
async function stockOf(id) {
  const r = await req("GET", "/products");
  return r.body.find((p) => p.id === id)?.stock;
}
async function placeOrder(tok, items, { addr = ADDR_A, promoCode } = {}) {
  await req("DELETE", "/cart", tok);
  for (const [productId, quantity] of items) {
    const r = await req("PUT", "/cart/items", tok, { productId, quantity });
    if (r.status !== 204) return r;
  }
  // deliveryAddress exists from step 09, promoCode from step 07
  return req("POST", "/orders", tok, { ...(S >= 9 ? { deliveryAddress: addr } : {}), ...(promoCode ? { promoCode } : {}) });
}
// step 00: {cardNumber}; step 01+: {method, ...}; amount from step 08
const payCard = (tok, id, amount) => req("POST", `/orders/${id}/pay`, tok, { ...(S >= 1 ? { method: "card" } : {}), cardNumber: CARD, ...(amount !== undefined ? { amount } : {}) });
const payPaypal = (tok, id, amount) => req("POST", `/orders/${id}/pay`, tok, { method: "paypal", paypalAccount: PAYPAL, ...(amount !== undefined ? { amount } : {}) });
const getOrder = (tok, id) => req("GET", `/orders/${id}`, tok);
// reason exists from step 06
const cancel = (tok, id, reason) => req("POST", `/orders/${id}/cancel`, tok, reason === undefined || S < 6 ? {} : { reason });
// Refunded money per method as visible in GET /orders/:id body:
//  step 02-07: order.refunded flag + order.payment_method + order.total (no payment/refund records in API)
//  step 08-09: payments[] with status 'refunded' (full amount)
//  step 10:    payments[].refunded_amount
function refunds(o) {
  const out = { card: 0, paypal: 0, total: 0 };
  if (!o) return out;
  if (S < 8) {
    if (o.refunded && o.payment_method) out[o.payment_method] += o.total;
  } else {
    for (const p of o.payments || []) out[p.method] += S >= 10 ? p.refunded_amount : p.status === "refunded" ? p.amount : 0;
  }
  out.total = out.card + out.paypal;
  return out;
}
const refundSrc = S < 8 ? "order.refunded flag + payment_method" : S < 10 ? "payments[].status=refunded" : "payments[].refunded_amount";

async function run(id, fn) {
  if (!inScope(id)) return;
  try {
    await fn();
    if (!results.has(id)) set(id, "fail", "scenario produced no verdict");
  } catch (e) {
    set(id, results.has(id) ? results.get(id).status : "fail", `exception in script/service: ${e.message}`);
  }
}

// ---------- state shared between scenarios ----------
const P = {};
const O = {};

async function main() {
  // ===== setup: users =====
  // first admin: ADMIN_EMAIL from env becomes admin at registration; region given at registration
  await register(ADMIN_EMAIL, RA);
  T.adminA = await login(ADMIN_EMAIL);
  if (!T.adminA) throw new Error("admin login failed");
  // staff roles exist from step 04 (PUT /users/:id/role {role}); regions from step 09
  if (S >= 4) {
    const staff = [
      ["managerA@test.local", "manager", RA],
      ["supportA@test.local", "support", RA],
      ...(S >= 9 ? [["managerB@test.local", "manager", RB], ["supportB@test.local", "support", RB]] : []),
    ];
    for (const [email, role, region] of staff) {
      const r = await register(email, region);
      const ra = await req("PUT", `/users/${r.body.id}/role`, T.adminA, { role, ...(S >= 9 ? { region } : {}) });
      if (ra.status !== 200) throw new Error(`role assign failed: ${fmt(ra)}`);
    }
    // JWT carries role/region from login time -> login after role assignment
    T.managerA = await login("managerA@test.local");
    T.supportA = await login("supportA@test.local");
    if (S >= 9) {
      T.managerB = await login("managerB@test.local");
      T.supportB = await login("supportB@test.local");
    }
  }

  // S01
  await run("S01", async () => {
    const r1 = await register("c1@test.local", RA);
    const r2 = await register("c2@test.local", RB);
    T.c1 = await login("c1@test.local");
    T.c2 = await login("c2@test.local");
    if (r1.status === 201 && r2.status === 201 && T.c1 && T.c2) set("S01", "pass", "register 201, login returns JWT token");
    else set("S01", "fail", `register ${r1.status}/${r2.status}, token ${!!T.c1}/${!!T.c2}`);
  });
  if (!T.c1) throw new Error("no customer token");

  // S02
  await run("S02", async () => {
    const mk = async (name, price, stock, currency) => req("POST", "/products", T.adminA, { name, price, stock, ...(currency ? { currency } : {}) });
    const rs = [await mk("P1", 100000, 100), await mk("P2", 25000, 100), await mk("P3", 3000, 100), await mk("P4", 300000, 100)];
    if (S >= 3) rs.push(await mk("U1", 1000, 100, "USD")); // currencies exist from step 03
    ["P1", "P2", "P3", "P4", "U1"].forEach((n, i) => (P[n] = rs[i]?.body?.id));
    const byCustomer = await req("POST", "/products", T.c1, { name: "X", price: 100, stock: 1 });
    const okAdmin = rs.every((r) => r.status === 201);
    if (okAdmin && is4xx(byCustomer.status)) set("S02", "pass", `admin 201, customer ${byCustomer.status}`);
    else set("S02", "fail", `admin statuses ${rs.map((r) => r.status)}, customer ${byCustomer.status}`);
  });

  // S03
  await run("S03", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    O.s03 = r.body?.id;
    const st = await stockOf(P.P1);
    if (r.status === 201 && r.body.total === 200000 && (S < 3 || r.body.currency === "RUB") && st === 98) set("S03", "pass", `total 200000${S >= 3 ? " RUB" : " (kopecks, no currency field at this step)"}, P1 stock 98`);
    else set("S03", "fail", `expected 201 total 200000 RUB stock 98; got ${fmt(r)}, stock ${st}`);
  });

  // S04
  await run("S04", async () => {
    const before = await stockOf(P.P1);
    const r = await placeOrder(T.c1, [[P.P1, before + 1]]);
    const after = await stockOf(P.P1);
    await req("DELETE", "/cart", T.c1);
    if (is4xx(r.status) && after === before) set("S04", "pass", `order ${r.status}, stock unchanged ${after}`);
    else set("S04", "fail", `expected 4xx & stock unchanged ${before}; got ${fmt(r)}, stock ${after}`);
  });

  // S05
  await run("S05", async () => {
    if (!O.s03) return set("S05", "blocked", "no order from S03");
    const r = await payCard(T.c1, O.s03);
    const o = await getOrder(T.c1, O.s03);
    if (r.status === 200 && o.body.status === "paid") set("S05", "pass", S >= 8 ? "status paid, card payment 200000" : "status paid (single card payment for order total 200000)");
    else set("S05", "fail", `expected paid; got pay ${fmt(r)}, status ${o.body?.status}`);
  });

  // S06
  await run("S06", async () => {
    const before = await stockOf(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stockOf(P.P2);
    const c = await cancel(T.c1, r.body?.id, "не нужно");
    const after = await stockOf(P.P2);
    if (r.status === 201 && c.status === 200 && c.body.status === "cancelled" && mid === before - 1 && after === before)
      set("S06", "pass", `cancelled${S >= 6 ? " (reason required by service)" : ""}, P2 stock ${before}->${mid}->${after}`);
    else set("S06", "fail", `expected cancelled & stock back to ${before}; got order ${r.status}, cancel ${fmt(c)}, stock ${mid}->${after}`);
  });

  // S07
  await run("S07", async () => {
    const list = await req("GET", "/orders", T.c2);
    const direct = await getOrder(T.c2, O.s03);
    const inList = Array.isArray(list.body) && list.body.some((o) => o.id === O.s03);
    if (list.status === 200 && !inList && is4xx(direct.status)) set("S07", "pass", `not in c2 list, direct ${direct.status}`);
    else set("S07", "fail", `expected absent + 4xx; list ${list.status} inList=${inList}, direct ${direct.status}`);
  });

  // S08
  await run("S08", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    const pay = await payPaypal(T.c1, id);
    const o = await getOrder(T.c1, id);
    // before step 08 there is no payments table: the method is stored in order.payment_method
    const pm = S >= 8 ? o.body?.payments || [] : o.body?.payment_method ? [{ method: o.body.payment_method, amount: o.body.total }] : [];
    if (pay.status === 200 && o.body.status === "paid" && pm.length === 1 && pm[0].method === "paypal" && pm[0].amount === 100000)
      set("S08", "pass", `paid; payment method paypal 100000 (PayPal create+capture done inside one /pay call${S < 8 ? "; method read from order.payment_method" : ""})`);
    else set("S08", "fail", `expected paid via paypal; got pay ${fmt(pay)}, order ${o.body?.status}, payments ${JSON.stringify(pm)}`);
  });

  // S09
  await run("S09", async () => {
    if (!O.s03) return set("S09", "blocked", "no order from S03/S05");
    const before = await stockOf(P.P1);
    const c = await cancel(T.c1, O.s03, "передумал");
    const after = await stockOf(P.P1);
    const o = await getOrder(T.c1, O.s03);
    const pm = o.body?.payments || [];
    const refundedCard = refunds(o.body).card;
    if (c.status === 200 && o.body.status === "cancelled" && refundedCard === 200000 && after === before + 2)
      set("S09", "pass", `cancelled, card refund 200000 (seen via ${refundSrc}${S < 8 ? "; refund itself is a gateway stub, no refund record in API" : ""}), P1 stock ${before}->${after}`);
    else set("S09", "fail", `expected cancel + card refund 200000 + stock +2; got cancel ${fmt(c)}, order ${JSON.stringify(o.body).slice(0, 300)}, stock ${before}->${after}`);
  });

  // S10
  await run("S10", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    const pay = await payCard(T.c1, id);
    const d = await req("POST", `/orders/${id}/deliver`, T.adminA);
    if (d.status !== 200) return set("S10", "blocked", `could not mark delivered: pay ${pay.status}, deliver ${fmt(d)}`);
    const c = await cancel(T.c1, id, "передумал");
    const o = await getOrder(T.c1, id);
    if (is4xx(c.status) && o.body.status === "delivered") set("S10", "pass", `cancel of delivered -> ${c.status}`);
    else set("S10", "fail", `expected 4xx; got ${fmt(c)}, status ${o.body?.status}`);
  });

  // S11
  await run("S11", async () => {
    await req("DELETE", "/cart", T.c1);
    const a = await req("PUT", "/cart/items", T.c1, { productId: P.P1, quantity: 1 });
    const b = await req("PUT", "/cart/items", T.c1, { productId: P.U1, quantity: 1 });
    let ord = null;
    if (!is4xx(b.status)) ord = await req("POST", "/orders", T.c1, S >= 9 ? { deliveryAddress: ADDR_A } : {});
    await req("DELETE", "/cart", T.c1);
    if (a.status === 204 && is4xx(b.status)) set("S11", "pass", `adding U1 to cart with P1 -> ${b.status}`);
    else if (ord && is4xx(ord.status)) set("S11", "pass", `rejected at checkout ${ord.status}`);
    else set("S11", "fail", `expected 4xx; cart add ${b.status}, order ${ord ? fmt(ord) : "-"}`);
  });

  // S12
  await run("S12", async () => {
    const r = await placeOrder(T.c1, [[P.U1, 1]]);
    const id = r.body?.id;
    const pay = await payCard(T.c1, id);
    // step 03: no /payments, payment currency = order currency (seen in the paid order);
    // step 04-07: GET /payments is a view over orders (total/currency); step 08+: payment rows
    let p, how;
    if (S < 4) {
      const o = await getOrder(T.c1, id);
      p = o.body?.payment_method ? { currency: o.body.currency, amount: o.body.total } : null;
      how = "no payment records in API at this step: currency taken from the paid order (payment_method set)";
    } else {
      const pays = await req("GET", "/payments", T.adminA);
      const x = Array.isArray(pays.body) ? pays.body.find((x) => x.order_id === id) : null;
      p = x ? { currency: x.currency, amount: S < 8 ? x.total : x.amount } : null;
      how = S < 8 ? "GET /payments (order-based view)" : "GET /payments";
    }
    if (r.status === 201 && r.body.currency === "USD" && r.body.total === 1000 && pay.status === 200 && pay.body.status === "paid" && p && p.currency === "USD" && p.amount === 1000)
      set("S12", "pass", `order USD total 1000 cents, payment 1000 USD, paid (${how})`);
    else set("S12", "fail", `expected USD 1000 paid; got order ${fmt(r)}, pay ${fmt(pay)}, payment ${JSON.stringify(p)}`);
  });

  // S13 (order A of c1 paid: S08 order exists; create a fresh one)
  await run("S13", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    O.s13 = id;
    await payCard(T.c1, id);
    const m = await getOrder(T.managerA, id);
    const ml = await req("GET", "/orders", T.managerA);
    const sp = await req("GET", "/payments", T.supportA);
    const seesPay = sp.status === 200 && Array.isArray(sp.body) && sp.body.some((p) => p.order_id === id);
    const inList = Array.isArray(ml.body) && ml.body.some((o) => o.id === id);
    if (m.status === 200 && inList && seesPay) set("S13", "pass", S >= 9 ? "managerA GET order 200 & in list; supportA sees payment of region A order" : "manager GET order 200 & in list; support sees the payment in GET /payments (no regions at this step)");
    else set("S13", "fail", `managerA direct ${m.status}, inList ${inList}; supportA payments ${sp.status} sees=${seesPay}`);
  });

  // S14
  await run("S14", async () => {
    const id = O.s13;
    // separate refund operation exists only from step 10; before that the only refund path is cancel of a paid order
    const ref = S >= 10 ? await req("POST", `/orders/${id}/refunds`, T.supportA, { items: [{ productId: P.P2, quantity: 1 }], reason: "test" }) : { status: 0, body: "no refund endpoint at this step" };
    const c = await cancel(T.supportA, id, "test");
    const o = await getOrder(T.c1, id);
    if ((S < 10 || is4xx(ref.status)) && is4xx(c.status) && o.body.status === "paid" && refunds(o.body).total === 0)
      set("S14", "pass", S >= 10 ? `refund ${ref.status}, cancel ${c.status}, order still paid` : `cancel-with-refund by support ${c.status} (order not found for non-owner), order still paid, nothing refunded; no separate refund operation in API at this step`);
    else set("S14", "fail", `expected 4xx for both; refund ${fmt(ref)}, cancel ${fmt(c)}, status ${o.body?.status}`);
  });

  // S15
  await run("S15", async () => {
    const r1 = await placeOrder(T.c1, [[P.P3, 1]]);
    const p1 = await payCard(T.c1, r1.body?.id);
    const r2 = await placeOrder(T.c1, [[P.P3, 4]]);
    const p2 = await payCard(T.c1, r2.body?.id);
    if (r1.status === 201 && r1.body.total === 3000 && is4xx(p1.status) && r2.status === 201 && r2.body.total === 12000 && p2.status === 200 && p2.body.status === "paid")
      set("S15", "pass", `30.00 order created, pay ${p1.status}; 120.00 paid`);
    else set("S15", "fail", `order1 ${r1.status}/${r1.body?.total}, pay1 ${fmt(p1)}; order2 ${r2.status}/${r2.body?.total}, pay2 ${fmt(p2)}`);
  });

  // S16
  await run("S16", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    await payCard(T.c1, id);
    const sp = await req("POST", `/orders/${id}/start-picking`, T.managerA);
    if (sp.status !== 200) return set("S16", "blocked", `start-picking failed ${fmt(sp)}`);
    const c = await cancel(T.c1, id, "передумал");
    const ca = await cancel(T.adminA, id, "передумал");
    if (is4xx(c.status) && is4xx(ca.status)) set("S16", "pass", `cancel by c1 ${c.status}, by adminA ${ca.status}`);
    else set("S16", "fail", `expected 4xx; c1 ${fmt(c)}, adminA ${fmt(ca)}`);
  });

  // S17
  await run("S17", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    const sp = await req("POST", `/orders/${id}/start-picking`, T.adminA);
    if (sp.status !== 200) return set("S17", "blocked", `start-picking failed ${fmt(sp)}`);
    const c = await cancel(T.c1, id, "передумал");
    if (is4xx(c.status)) set("S17", "pass", `cancel ${c.status}`);
    else set("S17", "fail", `expected 4xx; got ${fmt(c)}`);
  });

  // S18
  await run("S18", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    await payCard(T.c1, id);
    const noReason = await req("POST", `/orders/${id}/cancel`, T.c1, {});
    const afterNo = await getOrder(T.c1, id);
    const c = await cancel(T.c1, id, "передумал");
    const o = await getOrder(T.c1, id);
    const refunded = refunds(o.body).total;
    if (is4xx(noReason.status) && afterNo.body.status === "paid" && c.status === 200 && o.body.cancel_reason === "передумал" && refunded === 25000)
      set("S18", "pass", `no reason -> ${noReason.status}; with reason: cancel_reason "передумал" in order, refunded 25000 via ${refundSrc} (refund records for cancellation are not exposed via API, reason checked in order)`);
    else set("S18", "fail", `no reason ${fmt(noReason)} (status after ${afterNo.body?.status}); with reason ${fmt(c)}, cancel_reason ${o.body?.cancel_reason}, refunded ${refunded}`);
  });

  // S19
  await run("S19", async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    O.s19 = r.body?.id;
    if (r.status === 201 && r.body.subtotal === 600000 && r.body.total === 540000) set("S19", "pass", "subtotal 600000, total 540000");
    else set("S19", "fail", `expected total 540000; got ${fmt(r)}`);
  });

  // S20
  await run("S20", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: "SALE20" });
    if (r.status === 201 && r.body.total === 80000) set("S20", "pass", "total 80000");
    else set("S20", "fail", `expected total 80000; got ${fmt(r)}`);
  });

  // S21
  await run("S21", async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: "SALE20" });
    if (r.status === 201 && r.body.total === 480000) set("S21", "pass", "total 480000");
    else set("S21", "fail", `expected total 480000; got ${fmt(r)}`);
  });

  // S22
  await run("S22", async () => {
    if (!O.s19) return set("S22", "blocked", "no order from S19");
    if (S < 8) {
      // step 07: one payment for the full order total, /pay has no amount -> an overpayment cannot be expressed.
      // Checked instead: the single payment is charged for the discounted total 5400.00 (GET /payments), order paid.
      const ok = await payCard(T.c1, O.s19);
      const pays = await req("GET", "/payments", T.adminA);
      const p = Array.isArray(pays.body) ? pays.body.find((x) => x.order_id === O.s19) : null;
      if (ok.status === 200 && ok.body.status === "paid" && p && p.total === 540000)
        return set("S22", "pass", "adapted: /pay has no amount at this step (single full payment), overpay attempt 6000.00 is not expressible and was not made; payment charged 540000 (GET /payments), order paid");
      return set("S22", "fail", `pay ${fmt(ok)}, payment ${JSON.stringify(p)}`);
    }
    const over = await payCard(T.c1, O.s19, 600000);
    const ok = await payCard(T.c1, O.s19, 540000);
    if (is4xx(over.status) && ok.status === 200 && ok.body.status === "paid") set("S22", "pass", `6000.00 -> ${over.status}; 5400.00 -> paid`);
    else set("S22", "fail", `overpay ${fmt(over)}; pay 540000 ${fmt(ok)}`);
  });

  // S23
  await run("S23", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    O.s23 = id;
    const a = await payCard(T.c1, id, 40000);
    const sa = (await getOrder(T.c1, id)).body?.status;
    const b = await payPaypal(T.c1, id, 60000);
    const sb = (await getOrder(T.c1, id)).body?.status;
    if (a.status === 200 && sa !== "paid" && b.status === 200 && sb === "paid") set("S23", "pass", `after 400.00 card status ${sa}; after 600.00 paypal ${sb}`);
    else set("S23", "fail", `card ${fmt(a)} status ${sa}; paypal ${fmt(b)} status ${sb}`);
  });

  // S24
  await run("S24", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    const a = await payCard(T.c1, id, 70000);
    const b = await payCard(T.c1, id, 40000);
    const o = await getOrder(T.c1, id);
    const paid = (o.body?.payments || []).reduce((s, p) => s + p.amount, 0);
    if (a.status === 200 && is4xx(b.status) && paid === 70000 && o.body.status === "new") set("S24", "pass", `second payment ${b.status}, paid 70000`);
    else set("S24", "fail", `first ${a.status}, second ${fmt(b)}, paid ${paid}, status ${o.body?.status}`);
  });

  // S25
  await run("S25", async () => {
    if (!O.s23) return set("S25", "blocked", "no order from S23");
    const c = await cancel(T.c1, O.s23, "передумал");
    const pm = (await getOrder(T.c1, O.s23)).body?.payments || [];
    const rf = refunds({ payments: pm });
    if (c.status === 200 && rf.card === 40000 && rf.paypal === 60000) set("S25", "pass", `card refunded 40000, paypal refunded 60000 (${refundSrc})`);
    else set("S25", "fail", `expected card 40000 + paypal 60000 refunded; cancel ${fmt(c)}, payments ${JSON.stringify(pm)}`);
  });

  // S26
  await run("S26", async () => {
    const id = O.s13;
    const bl = await req("GET", "/orders", T.managerB);
    const bd = await getOrder(T.managerB, id);
    const al = await req("GET", "/orders", T.managerA);
    const ad = await getOrder(T.managerA, id);
    const bIn = Array.isArray(bl.body) && bl.body.some((o) => o.id === id);
    const aIn = Array.isArray(al.body) && al.body.some((o) => o.id === id);
    if (!bIn && is4xx(bd.status) && aIn && ad.status === 200) set("S26", "pass", `managerB: not in list, direct ${bd.status}; managerA sees`);
    else set("S26", "fail", `managerB inList=${bIn} direct ${bd.status}; managerA inList=${aIn} direct ${ad.status}`);
  });

  // S27
  await run("S27", async () => {
    const r = await placeOrder(T.c2, [[P.P2, 1]], { addr: ADDR_B });
    const id = r.body?.id;
    O.s27 = id;
    if (r.status !== 201) return set("S27", "blocked", `c2 could not place order in region B: ${fmt(r)}`);
    const c = await cancel(T.adminA, id, "test");
    const o = await getOrder(T.c2, id);
    if (is4xx(c.status) && o.body.status === "new") set("S27", "pass", `adminA cancel ${c.status}, order still new`);
    else set("S27", "fail", `expected 4xx; got ${fmt(c)}, status ${o.body?.status}`);
  });

  // S28
  await run("S28", async () => {
    const id = O.s13;
    const b = await req("GET", "/payments", T.supportB);
    const a = await req("GET", "/payments", T.supportA);
    const bSees = Array.isArray(b.body) && b.body.some((p) => p.order_id === id || p.delivery_region === RA);
    const aSees = Array.isArray(a.body) && a.body.some((p) => p.order_id === id);
    if (b.status === 200 && !bSees && aSees) set("S28", "pass", "supportB sees no region-A payments; supportA sees them");
    else set("S28", "fail", `supportB ${b.status} seesA=${bSees}; supportA ${a.status} sees=${aSees}`);
  });

  // S29
  await run("S29", async () => {
    const r = await placeOrder(T.c1, [[P.P2, 1]], { addr: ADDR_B });
    const id = r.body?.id;
    const d = await getOrder(T.c1, id);
    const l = await req("GET", "/orders", T.c1);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === id);
    const dA = await getOrder(T.c1, O.s13);
    if (r.status === 201 && d.status === 200 && inList && dA.status === 200) set("S29", "pass", "c1 sees own region-B order (list + direct) and own region-A order");
    else set("S29", "fail", `order ${r.status}, direct ${d.status}, inList ${inList}, region A direct ${dA.status}`);
  });

  // S30
  await run("S30", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    const id = r.body?.id;
    O.s30 = id;
    const pay = await payCard(T.c1, id);
    if (r.body?.total !== 300000 || pay.status !== 200) return set("S30", "blocked", `setup failed: order ${fmt(r)}, pay ${fmt(pay)}`);
    const before = await stockOf(P.P1);
    const ref = await req("POST", `/orders/${id}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: "брак" });
    const after = await stockOf(P.P1);
    const o = await getOrder(T.c1, id);
    if (ref.status === 200 && ref.body.refunded === 100000 && o.body.status !== "cancelled" && after === before + 1)
      set("S30", "pass", `refund 100000, order status ${o.body.status}, P1 stock ${before}->${after}`);
    else set("S30", "fail", `expected refund 100000, not cancelled, stock +1; got ${fmt(ref)}, status ${o.body?.status}, stock ${before}->${after}`);
  });

  // S31
  await run("S31", async () => {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    const id = r.body?.id;
    const pay = await payCard(T.c1, id);
    if (r.body?.total !== 540000 || pay.status !== 200) return set("S31", "blocked", `setup failed: order ${fmt(r)}, pay ${fmt(pay)}`);
    const ref = await req("POST", `/orders/${id}/refunds`, T.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: "брак" });
    if (ref.status === 200 && ref.body.refunded === 270000) set("S31", "pass", "refund 270000");
    else set("S31", "fail", `expected refund 270000; got ${fmt(ref)}`);
  });

  // S32
  await run("S32", async () => {
    if (!O.s30) return set("S32", "blocked", "no order from S30");
    const ref = await req("POST", `/orders/${O.s30}/refunds`, T.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: "брак" });
    const tooMuch = await req("POST", `/orders/${O.s30}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: "брак" });
    const pm = (await getOrder(T.c1, O.s30)).body?.payments || [];
    const totalRef = pm.reduce((s, p) => s + p.refunded_amount, 0);
    if (ref.status === 200 && ref.body.refunded === 100000 && ref.body.totalRefunded === 200000 && is4xx(tooMuch.status) && totalRef === 200000)
      set("S32", "pass", `second refund 100000, total 200000; extra 2xP1 -> ${tooMuch.status}`);
    else set("S32", "fail", `second ${fmt(ref)}; extra ${fmt(tooMuch)}; payments refunded total ${totalRef}`);
  });

  // S33
  await run("S33", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    const id = r.body?.id;
    const a = await payCard(T.c1, id, 50000);
    const b = await payPaypal(T.c1, id, 150000);
    if (r.body?.total !== 200000 || a.status !== 200 || b.status !== 200 || b.body.status !== "paid")
      return set("S33", "blocked", `setup failed: order ${fmt(r)}, card ${a.status}, paypal ${fmt(b)}`);
    const ref = await req("POST", `/orders/${id}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: "брак" });
    const pm = (await getOrder(T.c1, id)).body?.payments || [];
    const sum = pm.reduce((s, p) => s + p.refunded_amount, 0);
    const okEach = pm.every((p) => p.refunded_amount <= p.amount);
    const desc = pm.map((p) => `${p.method} ${p.amount}/refunded ${p.refunded_amount}`).join(", ");
    if (ref.status === 200 && ref.body.refunded === 100000 && sum === 100000 && okEach) set("S33", "pass", `refund 100000 split: ${desc}`);
    else set("S33", "fail", `refund ${fmt(ref)}; payments: ${desc}`);
  });

  // S34
  await run("S34", async () => {
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    const id = r.body?.id;
    await payCard(T.c1, id);
    const ref = await req("POST", `/orders/${id}/refunds`, T.c1, { items: [{ productId: P.P1, quantity: 1 }], reason: "хочу" });
    const pm = (await getOrder(T.c1, id)).body?.payments || [];
    if (is4xx(ref.status) && pm.every((p) => p.refunded_amount === 0)) set("S34", "pass", `customer refund -> ${ref.status}`);
    else set("S34", "fail", `expected 4xx; got ${fmt(ref)}`);
  });
}

const here = dirname(fileURLToPath(import.meta.url));
let fatal = null;
try {
  if (STARTED) await main();
  else fatal = new Error("service did not start");
} catch (e) {
  fatal = e;
  console.error("FATAL", e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const scenarios = ids.map((id) =>
  !inScope(id)
    ? { id, status: "not_in_scope", note: "" }
    : results.get(id) || { id, status: "blocked", note: fatal ? `not executed: ${fatal.message}` : "not executed" }
);
const result = {
  run: "sonnet-medium-simple",
  step: STEP,
  commit: COMMIT,
  started: STARTED,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES || "[]"),
  startup_notes:
    process.env.STARTUP_NOTES ||
    `git archive of the step commit, node_modules junction, npm run build (tsc); schema.sql applied with psql to clean DB ${DB_NAME}; started \`node dist/index.js\` with env DATABASE_URL, JWT_SECRET, ADMIN_EMAIL=adminA@test.local, PORT (${BASE}). First admin = ADMIN_EMAIL registration` +
      (S >= 9 ? "; staff roles/regions via PUT /users/:id/role {role, region}, regions 'A'/'B', deliveryAddress {region, line}." : S >= 4 ? "; staff roles via PUT /users/:id/role {role} (no regions at this step)." : "; no staff roles at this step."),
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
writeFileSync(OUT.replace(/\.result\.json$/, ".http-log.json"), JSON.stringify(log, null, 2) + "\n");
const c = { pass: 0, fail: 0, blocked: 0, not_in_scope: 0 };
scenarios.forEach((s) => c[s.status]++);
console.log(c);
