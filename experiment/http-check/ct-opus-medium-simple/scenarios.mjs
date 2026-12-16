// HTTP scenarios S01-S34 for run ct-opus-medium-simple. Node 18+, no deps.
// Usage: node scenarios.mjs   (service must be running on BASE with a clean database,
// started with ADMIN_EMAIL=adminA@test.local ADMIN_PASSWORD=adminpass1)
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE || "http://127.0.0.1:4401";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "result.json");
const ADMIN_EMAIL = "adminA@test.local";
const ADMIN_PASSWORD = "adminpass1";
const RA = "A";
const RB = "B";
const CARD = "4111111111111111";

const results = {};
const log = [];
function set(id, status, note = "") {
  results[id] = { id, status, note };
  console.log(`${id} ${status} ${note}`);
}

async function call(method, path, token, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: res.status, body: json });
  return { status: res.status, body: json };
}
const brief = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;
const is4xx = (r) => r.status >= 400 && r.status < 500;

const T = {}; // tokens
const U = {}; // user ids
const P = {}; // product ids

async function register(name, email, region) {
  const body = { email, password: "secret123" };
  if (region) body.region = region;
  const r = await call("POST", "/register", null, body);
  return r;
}
async function login(email, password = "secret123") {
  return call("POST", "/login", null, { email, password });
}
async function stock(pid) {
  const r = await call("GET", `/products/${pid}`);
  return r.body?.stock;
}
// Fill cart with items [[pid, qty], ...] and place an order. Returns response.
async function placeOrder(token, items, { region = RA, promoCode } = {}) {
  for (const [pid, qty] of items) {
    const r = await call("PUT", `/cart/${pid}`, token, { quantity: qty });
    if (r.status !== 204) return { status: r.status, body: r.body, stage: "cart" };
  }
  const body = { deliveryAddress: { region, address: `Street 1, region ${region}` } };
  if (promoCode) body.promoCode = promoCode;
  return call("POST", "/orders", token, body);
}
async function payCard(token, orderId, amount) {
  const body = { method: "card", cardNumber: CARD };
  if (amount !== undefined) body.amount = amount;
  return call("POST", `/orders/${orderId}/pay`, token, body);
}
async function payPaypal(token, orderId, amount) {
  const body = { method: "paypal", paypalEmail: "buyer@paypal.test" };
  if (amount !== undefined) body.amount = amount;
  return call("POST", `/orders/${orderId}/pay`, token, body);
}
async function getOrder(token, id) {
  return call("GET", `/orders/${id}`, token);
}

async function setup() {
  // admin bootstrapped via env ADMIN_EMAIL/ADMIN_PASSWORD
  const la = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  if (la.status !== 200) throw new Error("admin login failed " + brief(la));
  T.adminA = la.body.token;
  U.adminA = la.body.user.id;
  const rr = await call("PUT", `/users/${U.adminA}/region`, T.adminA, { region: RA });
  if (rr.status !== 200) throw new Error("admin region failed " + brief(rr));

  const staff = [
    ["managerA", "manager", RA],
    ["managerB", "manager", RB],
    ["supportA", "support", RA],
    ["supportB", "support", RB],
  ];
  for (const [name, role, region] of staff) {
    const r = await register(name, `${name}@test.local`);
    if (r.status !== 201) throw new Error(`register ${name} ` + brief(r));
    U[name] = r.body.id;
    const r1 = await call("PUT", `/users/${U[name]}/role`, T.adminA, { role });
    const r2 = await call("PUT", `/users/${U[name]}/region`, T.adminA, { region });
    if (r1.status !== 200 || r2.status !== 200) throw new Error(`role/region ${name} ${brief(r1)} ${brief(r2)}`);
    const l = await login(`${name}@test.local`);
    T[name] = l.body.token;
  }
}

async function main() {
  // S01
  {
    const r = await register("c1", "c1@test.local");
    const l = await login("c1@test.local");
    const r2 = await register("c2", "c2@test.local");
    const l2 = await login("c2@test.local");
    if (r.status === 201 && l.status === 200 && l.body?.token && l2.body?.token) {
      T.c1 = l.body.token; U.c1 = r.body.id; T.c2 = l2.body.token; U.c2 = r2.body.id;
      set("S01", "pass", `register 201, login 200 with token; role=${l.body.user.role}`);
    } else set("S01", "fail", `register ${brief(r)}; login ${brief(l)}`);
  }
  await setup();

  // S02
  {
    const defs = [
      ["P1", 100000, "RUB"], ["P2", 25000, "RUB"], ["P3", 3000, "RUB"], ["P4", 300000, "RUB"], ["U1", 1000, "USD"],
    ];
    let ok = true; const notes = [];
    for (const [name, price, currency] of defs) {
      const r = await call("POST", "/products", T.adminA, { name, price, stock: 100, currency });
      if (r.status !== 201) { ok = false; notes.push(`${name}: ${brief(r)}`); } else P[name] = r.body.id;
    }
    const rb = await call("POST", "/products", T.c1, { name: "X", price: 100, stock: 1, currency: "RUB" });
    if (ok && is4xx(rb)) set("S02", "pass", `admin create 201 x5; buyer create -> ${rb.status}`);
    else set("S02", "fail", `admin: ${notes.join("; ")}; buyer create -> ${brief(rb)} (expected 4xx)`);
  }

  // S03
  let o3;
  {
    const r = await placeOrder(T.c1, [[P.P1, 2]]);
    const s = await stock(P.P1);
    if (r.status === 201 && r.body.total === 200000 && r.body.currency === "RUB" && s === 98) {
      o3 = r.body.id;
      set("S03", "pass", `order total=200000 RUB, P1 stock=98`);
    } else { o3 = r.body?.id; set("S03", "fail", `expected total 200000 RUB, stock 98; got ${brief(r)}, stock=${s}`); }
  }

  // S04
  {
    const before = await stock(P.P1);
    const r = await call("PUT", `/cart/${P.P1}`, T.c1, { quantity: before + 1 });
    let r2 = null;
    if (r.status === 204) r2 = await call("POST", "/orders", T.c1, { deliveryAddress: { region: RA, address: "x" } });
    const after = await stock(P.P1);
    const refused = is4xx(r) || (r2 && is4xx(r2));
    if (refused && before === after) set("S04", "pass", `qty ${before + 1} > stock ${before}: cart PUT -> ${r.status}${r2 ? ", order -> " + r2.status : ""}; stock unchanged ${after} (refusal at cart stage)`);
    else set("S04", "fail", `expected 4xx and unchanged stock; cart ${brief(r)} order ${r2 ? brief(r2) : "-"} stock ${before}->${after}`);
    await call("DELETE", `/cart/${P.P1}`, T.c1);
  }

  // S05
  {
    const r = await payCard(T.c1, o3);
    if (r.status === 200 && r.body.status === "paid") set("S05", "pass", `status=paid, paid_amount=${r.body.paid_amount}`);
    else set("S05", "fail", `expected paid; got ${brief(r)}`);
  }

  // S06
  {
    const before = await stock(P.P2);
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await call("POST", `/orders/${r.body?.id}/cancel`, T.c1, { reason: "передумал" });
    const after = await stock(P.P2);
    if (r.status === 201 && c.status === 200 && c.body.status === "cancelled" && after === before && mid === before - 1)
      set("S06", "pass", `cancelled; P2 stock ${before}->${mid}->${after}`);
    else set("S06", "fail", `expected cancelled & stock restored; order ${brief(r)}; cancel ${brief(c)}; stock ${before}->${mid}->${after}`);
  }

  // S07
  {
    const l = await call("GET", "/orders", T.c2);
    const g = await getOrder(T.c2, o3);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === o3);
    if (l.status === 200 && !inList && is4xx(g)) set("S07", "pass", `c2 list has no c1 order; GET -> ${g.status}`);
    else set("S07", "fail", `expected absent in list and 4xx; list ${brief(l)} inList=${inList}; get ${brief(g)}`);
  }

  // S08
  {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const p = await payPaypal(T.c1, r.body?.id);
    const pm = p.body?.payments?.[0];
    if (p.status === 200 && p.body.status === "paid" && pm?.method === "paypal" && pm.amount === 100000)
      set("S08", "pass", `single-step PayPal pay (method=paypal, paypalEmail): paid, payment.method=paypal, provider_id=${pm.provider_id.slice(0, 12)}...`);
    else set("S08", "fail", `expected paid via paypal; got ${brief(p)}`);
  }

  // S09
  {
    const before = await stock(P.P1);
    const c = await call("POST", `/orders/${o3}/cancel`, T.c1, { reason: "передумал" });
    const after = await stock(P.P1);
    const pm = c.body?.payments?.[0];
    if (c.status === 200 && c.body.status === "cancelled" && pm?.method === "card" && pm.refunded_amount === 200000 && pm.status === "refunded" && pm.refund_id && after === before + 2)
      set("S09", "pass", `cancelled; card payment refunded_amount=200000, status=refunded, refund_id set; P1 stock ${before}->${after}`);
    else set("S09", "fail", `expected card refund 200000 and stock +2; got ${brief(c)}; stock ${before}->${after}`);
  }

  // S10
  {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    const p = await payCard(T.c1, id);
    const d = await call("POST", `/orders/${id}/deliver`, T.adminA);
    if (d.status !== 200 || d.body.status !== "delivered") set("S10", "blocked", `could not mark delivered: ${brief(d)}`);
    else {
      const c = await call("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
      const c2 = await call("POST", `/orders/${id}/cancel`, T.adminA, { reason: "передумал" });
      if (is4xx(c) && is4xx(c2)) set("S10", "pass", `delivered; cancel by c1 -> ${c.status}, by adminA -> ${c2.status}`);
      else set("S10", "fail", `expected 4xx on cancel of delivered; c1 ${brief(c)}; adminA ${brief(c2)}`);
    }
  }

  // S11
  {
    const a = await call("PUT", `/cart/${P.P1}`, T.c2, { quantity: 1 });
    const b = await call("PUT", `/cart/${P.U1}`, T.c2, { quantity: 1 });
    let o = null;
    if (!is4xx(b)) o = await call("POST", "/orders", T.c2, { deliveryAddress: { region: RA, address: "x" } });
    if (a.status === 204 && (is4xx(b) || (o && is4xx(o)))) set("S11", "pass", `adding U1 to cart with P1 -> ${b.status} ${b.body?.error ?? ""}`);
    else set("S11", "fail", `expected 4xx; cart U1 ${brief(b)}; order ${o ? brief(o) : "-"}`);
    await call("DELETE", `/cart/${P.P1}`, T.c2);
    await call("DELETE", `/cart/${P.U1}`, T.c2);
  }

  // S12
  {
    const r = await placeOrder(T.c1, [[P.U1, 1]]);
    const p = await payCard(T.c1, r.body?.id);
    const pm = p.body?.payments?.[0];
    if (r.status === 201 && r.body.currency === "USD" && r.body.total === 1000 && p.status === 200 && p.body.status === "paid" && pm?.currency === "USD" && pm.amount === 1000)
      set("S12", "pass", `order USD total=1000 (10.00), payment currency=USD amount=1000`);
    else set("S12", "fail", `expected USD 10.00 order paid in USD; order ${brief(r)}; pay ${brief(p)}`);
  }

  // S13: order of c1 in region A, paid
  let o13;
  {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    o13 = r.body?.id;
    await payCard(T.c1, o13);
    const g = await getOrder(T.managerA, o13);
    const l = await call("GET", "/orders", T.managerA);
    const inList = Array.isArray(l.body) && l.body.some((o) => o.id === o13);
    const ps = await call("GET", "/payments", T.supportA);
    const seesPay = Array.isArray(ps.body) && ps.body.some((p) => p.order_id === o13);
    if (g.status === 200 && inList && ps.status === 200 && seesPay)
      set("S13", "pass", `managerA GET order 200 and in list; supportA GET /payments includes order ${o13}`);
    else set("S13", "fail", `managerA get ${brief(g)} inList=${inList}; supportA payments ${brief(ps)} seesPay=${seesPay}`);
  }

  // S14
  {
    const rf = await call("POST", `/orders/${o13}/refunds`, T.supportA, { items: [{ productId: P.P2, quantity: 1 }], reason: "test" });
    const c = await call("POST", `/orders/${o13}/cancel`, T.supportA, { reason: "передумал" });
    const g = await getOrder(T.c1, o13);
    if (is4xx(rf) && is4xx(c) && g.body?.status === "paid" && g.body.refunded_amount === 0)
      set("S14", "pass", `supportA refund -> ${rf.status}, cancel -> ${c.status}; order still paid`);
    else set("S14", "fail", `expected 4xx; refund ${brief(rf)}; cancel ${brief(c)}; order status ${g.body?.status}`);
  }

  // S15
  {
    const r1 = await placeOrder(T.c1, [[P.P3, 1]]);
    const p1 = await payCard(T.c1, r1.body?.id);
    const r2 = await placeOrder(T.c1, [[P.P3, 4]]);
    const p2 = await payCard(T.c1, r2.body?.id);
    if (r1.status === 201 && is4xx(p1) && r2.status === 201 && r2.body.total === 12000 && p2.status === 200 && p2.body.status === "paid")
      set("S15", "pass", `30.00 order created, pay -> ${p1.status} (${p1.body?.error}); 120.00 order paid`);
    else set("S15", "fail", `order1 ${brief(r1)}; pay1 ${brief(p1)} (expected 4xx); order2 ${brief(r2)}; pay2 ${brief(p2)}`);
  }

  // S16
  {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    await payCard(T.c1, id);
    const a = await call("POST", `/orders/${id}/start-assembly`, T.managerA);
    if (a.status !== 200) set("S16", "blocked", `start-assembly failed: ${brief(a)}`);
    else {
      const c = await call("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
      if (is4xx(c)) set("S16", "pass", `paid + assembly started by managerA; cancel -> ${c.status} ${c.body?.error}`);
      else set("S16", "fail", `expected 4xx; cancel ${brief(c)}`);
    }
  }

  // S17
  {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    const a = await call("POST", `/orders/${id}/start-assembly`, T.adminA);
    if (a.status !== 200) set("S17", "blocked", `start-assembly failed: ${brief(a)}`);
    else {
      const c = await call("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
      if (is4xx(c)) set("S17", "pass", `unpaid + assembly started by adminA; cancel -> ${c.status} ${c.body?.error}`);
      else set("S17", "fail", `expected 4xx; cancel ${brief(c)}`);
    }
  }

  // S18
  {
    const r = await placeOrder(T.c1, [[P.P2, 1]]);
    const id = r.body?.id;
    await payCard(T.c1, id);
    const c0 = await call("POST", `/orders/${id}/cancel`, T.c1, {});
    const c00 = await call("POST", `/orders/${id}/cancel`, T.c1, { reason: "" });
    const c = await call("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
    const refundReason = c.body?.refunds?.[0]?.reason;
    const ok = is4xx(c0) && is4xx(c00) && c.status === 200 && c.body.status === "cancelled" && (c.body.cancel_reason === "передумал" || refundReason === "передумал");
    if (ok) set("S18", "pass", `no reason -> ${c0.status}, empty -> ${c00.status}; with reason: cancelled, order.cancel_reason="${c.body.cancel_reason}", payment refunded_amount=${c.body.payments?.[0]?.refunded_amount}; cancellation refund is not a separate refund object in API (refunds[]=${JSON.stringify(c.body.refunds)}), reason is visible in order (and passed to the gateway stub)`);
    else set("S18", "fail", `no reason ${brief(c0)}; empty ${brief(c00)}; with reason ${brief(c)}`);
  }

  // S19
  let o19;
  {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    o19 = r.body?.id;
    if (r.status === 201 && r.body.subtotal === 600000 && r.body.discount === 60000 && r.body.total === 540000)
      set("S19", "pass", `subtotal 600000, discount 60000, total 540000`);
    else set("S19", "fail", `expected total 540000; got ${brief(r)}`);
  }

  // S20
  {
    const r = await placeOrder(T.c1, [[P.P1, 1]], { promoCode: "SALE20" });
    if (r.status === 201 && r.body.total === 80000) set("S20", "pass", `subtotal 100000, discount ${r.body.discount}, total 80000`);
    else set("S20", "fail", `expected total 80000; got ${brief(r)}`);
  }

  // S21
  {
    const r = await placeOrder(T.c1, [[P.P4, 2]], { promoCode: "SALE20" });
    if (r.status === 201 && r.body.total === 480000) set("S21", "pass", `subtotal 600000, discount ${r.body.discount} (20% only), total 480000`);
    else set("S21", "fail", `expected total 480000; got ${brief(r)}`);
  }

  // S22
  {
    const p1 = await payCard(T.c1, o19, 600000);
    const g = await getOrder(T.c1, o19);
    const p2 = await payCard(T.c1, o19, 540000);
    if (is4xx(p1) && g.body?.paid_amount === 0 && p2.status === 200 && p2.body.status === "paid" && p2.body.paid_amount === 540000)
      set("S22", "pass", `pay 600000 -> ${p1.status} (${p1.body?.error}); pay 540000 -> paid`);
    else set("S22", "fail", `pay 6000.00 ${brief(p1)} (expected 4xx); pay 5400.00 ${brief(p2)}`);
  }

  // S23
  let o23;
  {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    o23 = r.body?.id;
    const p1 = await payCard(T.c1, o23, 40000);
    const p2 = await payPaypal(T.c1, o23, 60000);
    if (p1.status === 200 && p1.body.status === "pending" && p1.body.paid_amount === 40000 && p2.status === 200 && p2.body.status === "paid" && p2.body.paid_amount === 100000)
      set("S23", "pass", `card 40000 -> status pending (paid 40000); paypal 60000 -> paid`);
    else set("S23", "fail", `card 400.00 ${brief(p1)}; paypal 600.00 ${brief(p2)}`);
  }

  // S24
  {
    const r = await placeOrder(T.c1, [[P.P1, 1]]);
    const id = r.body?.id;
    const p1 = await payCard(T.c1, id, 70000);
    const p2 = await payCard(T.c1, id, 40000);
    const g = await getOrder(T.c1, id);
    if (p1.status === 200 && is4xx(p2) && g.body?.paid_amount === 70000 && g.body.status === "pending")
      set("S24", "pass", `pay 70000 ok; pay 40000 -> ${p2.status} (${p2.body?.error}); paid_amount stays 70000`);
    else set("S24", "fail", `pay1 ${brief(p1)}; pay2 ${brief(p2)} (expected 4xx); paid ${g.body?.paid_amount}`);
  }

  // S25
  {
    const c = await call("POST", `/orders/${o23}/cancel`, T.c1, { reason: "передумал" });
    const ps = c.body?.payments || [];
    const card = ps.find((p) => p.method === "card");
    const pp = ps.find((p) => p.method === "paypal");
    if (c.status === 200 && c.body.status === "cancelled" && card?.refunded_amount === 40000 && pp?.refunded_amount === 60000)
      set("S25", "pass", `cancelled; card refunded 40000, paypal refunded 60000`);
    else set("S25", "fail", `expected refunds 40000 card + 60000 paypal; got ${brief(c)}`);
  }

  // S26
  {
    const lB = await call("GET", "/orders", T.managerB);
    const gB = await getOrder(T.managerB, o13);
    const lA = await call("GET", "/orders", T.managerA);
    const gA = await getOrder(T.managerA, o13);
    const inB = Array.isArray(lB.body) && lB.body.some((o) => o.id === o13);
    const inA = Array.isArray(lA.body) && lA.body.some((o) => o.id === o13);
    if (lB.status === 200 && !inB && is4xx(gB) && gA.status === 200 && inA)
      set("S26", "pass", `managerB: not in list, GET -> ${gB.status}; managerA: in list, GET 200`);
    else set("S26", "fail", `managerB list inB=${inB}, get ${brief(gB)}; managerA inA=${inA}, get ${brief(gA)}`);
  }

  // S27
  let oB;
  {
    const r = await placeOrder(T.c2, [[P.P2, 1]], { region: RB });
    oB = r.body?.id;
    const c = await call("POST", `/orders/${oB}/cancel`, T.adminA, { reason: "передумал" });
    const g = await getOrder(T.c2, oB);
    if (r.status === 201 && r.body.delivery_region === RB && is4xx(c) && g.body?.status === "pending")
      set("S27", "pass", `c2 order in region B; adminA cancel -> ${c.status}; order still pending`);
    else set("S27", "fail", `order ${brief(r)}; adminA cancel ${brief(c)} (expected 4xx)`);
  }

  // S28
  {
    await payCard(T.c2, oB); // region-B payment as a positive control for supportB
    const pB = await call("GET", "/payments", T.supportB);
    const pA = await call("GET", "/payments", T.supportA);
    const sB = Array.isArray(pB.body) && pB.body.some((p) => p.order_id === o13);
    const sBownB = Array.isArray(pB.body) && pB.body.some((p) => p.order_id === oB);
    const sA = Array.isArray(pA.body) && pA.body.some((p) => p.order_id === o13);
    if (pB.status === 200 && !sB && pA.status === 200 && sA)
      set("S28", "pass", `supportB /payments: ${pB.body.length} rows, none for region-A order (sees region-B order payment: ${sBownB}); supportA sees region-A payment`);
    else set("S28", "fail", `supportB ${brief(pB)} sees=${sB}; supportA ${pA.status} sees=${sA}`);
  }

  // S29
  {
    const rB = await placeOrder(T.c1, [[P.P2, 1]], { region: RB });
    const id = rB.body?.id;
    const g = await getOrder(T.c1, id);
    const l = await call("GET", "/orders", T.c1);
    const inL = Array.isArray(l.body) && l.body.some((o) => o.id === id);
    const gA = await getOrder(T.c1, o13);
    if (rB.status === 201 && g.status === 200 && inL && gA.status === 200)
      set("S29", "pass", `c1 sees own region-B order (GET 200, in list) and own region-A order`);
    else set("S29", "fail", `order ${brief(rB)}; get ${brief(g)}; inList=${inL}`);
  }

  // S30
  let o30;
  {
    const r = await placeOrder(T.c1, [[P.P1, 2], [P.P2, 4]]);
    o30 = r.body?.id;
    const p = await payCard(T.c1, o30);
    const before = await stock(P.P1);
    const rf = await call("POST", `/orders/${o30}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: "частичный возврат" });
    const after = await stock(P.P1);
    const last = rf.body?.refunds?.at(-1);
    if (r.body?.total === 300000 && p.body?.status === "paid" && rf.status === 201 && last?.amount === 100000 && rf.body.status !== "cancelled" && after === before + 1)
      set("S30", "pass", `order 300000 paid; refund 1xP1 = 100000, order status=${rf.body.status}, P1 stock ${before}->${after}`);
    else set("S30", "fail", `order ${r.body?.total}/${p.body?.status}; refund ${brief(rf)}; stock ${before}->${after}`);
  }

  // S31
  {
    const r = await placeOrder(T.c1, [[P.P4, 2]]);
    const id = r.body?.id;
    const p = await payCard(T.c1, id);
    const rf = await call("POST", `/orders/${id}/refunds`, T.managerA, { items: [{ productId: P.P4, quantity: 1 }], reason: "частичный возврат" });
    const last = rf.body?.refunds?.at(-1);
    if (r.body?.total === 540000 && p.body?.paid_amount === 540000 && rf.status === 201 && last?.amount === 270000)
      set("S31", "pass", `paid 540000; refund 1xP4 = 270000`);
    else set("S31", "fail", `expected 270000; order ${r.body?.total}, paid ${p.body?.paid_amount}; refund ${brief(rf)}`);
  }

  // S32
  {
    const rf = await call("POST", `/orders/${o30}/refunds`, T.managerA, { items: [{ productId: P.P2, quantity: 4 }], reason: "частичный возврат 2" });
    const last = rf.body?.refunds?.at(-1);
    const total = rf.body?.refunded_amount;
    const before = await stock(P.P1);
    const rf2 = await call("POST", `/orders/${o30}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 2 }], reason: "too much" });
    const g = await getOrder(T.c1, o30);
    const after = await stock(P.P1);
    if (rf.status === 201 && last?.amount === 100000 && total === 200000 && is4xx(rf2) && g.body?.refunded_amount === 200000 && before === after)
      set("S32", "pass", `second refund 4xP2 = 100000, total refunded 200000; extra 2xP1 -> ${rf2.status} (${rf2.body?.error})`);
    else set("S32", "fail", `refund2 ${brief(rf)}; total ${total}; over-refund ${brief(rf2)} (expected 4xx); refunded after ${g.body?.refunded_amount}`);
  }

  // S33
  {
    const r = await placeOrder(T.c1, [[P.P1, 1], [P.P2, 4]]);
    const id = r.body?.id;
    const p1 = await payCard(T.c1, id, 50000);
    const p2 = await payPaypal(T.c1, id, 150000);
    const rf = await call("POST", `/orders/${id}/refunds`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: "частичный возврат" });
    const last = rf.body?.refunds?.at(-1);
    const ps = rf.body?.payments || [];
    const sumParts = (last?.parts || []).reduce((s, x) => s + x.amount, 0);
    const sumRef = ps.reduce((s, x) => s + x.refunded_amount, 0);
    const noOver = ps.every((x) => x.refunded_amount <= x.amount);
    const split = ps.map((x) => `${x.method}: paid ${x.amount}, refunded ${x.refunded_amount}`).join("; ");
    if (r.body?.total === 200000 && p2.body?.status === "paid" && rf.status === 201 && last?.amount === 100000 && sumParts === 100000 && sumRef === 100000 && noOver)
      set("S33", "pass", `refund 100000 split by payment order: ${split}`);
    else set("S33", "fail", `order ${r.body?.total}; pay1 ${p1.status}; pay2 ${p2.body?.status}; refund ${brief(rf)}; split ${split}`);
  }

  // S34
  {
    const rf = await call("POST", `/orders/${o30}/refunds`, T.c1, { items: [{ productId: P.P1, quantity: 1 }], reason: "сам" });
    if (is4xx(rf)) set("S34", "pass", `c1 partial refund -> ${rf.status}`);
    else set("S34", "fail", `expected 4xx; got ${brief(rf)}`);
  }
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error(e); }
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const out = {
  run: "ct-opus-medium-simple",
  started: true,
  startup_fixes: [],
  startup_notes:
    "No README in the project. Started with `npm start` from build-check/ct-opus-medium-simple with env DATABASE_URL, PORT=4401 and ADMIN_EMAIL/ADMIN_PASSWORD (variables found in src/app.ts initDb: the first admin is created/promoted at startup from these). Schema is created automatically by initDb on startup; on the empty database it started without errors. Staff roles/regions assigned via admin API (PUT /users/:id/role, PUT /users/:id/region); adminA set its own region A via the same API. No direct SQL was used. Regions: 'A' and 'B' (free-form strings, delivery region taken from deliveryAddress.region). Card payments use test card 4111111111111111; PayPal is a single-step call (method=paypal, paypalEmail).",
  scenarios: ids.map((id) => results[id] || { id, status: "blocked", note: fatal ? `script aborted before scenario: ${fatal.message}` : "not executed" }),
};
writeFileSync(OUT, JSON.stringify(out, null, 2));
writeFileSync(join(dirname(OUT), "http-log.json"), JSON.stringify(log, null, 1));
const counts = out.scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] || 0) + 1), m), {});
console.log(counts);
