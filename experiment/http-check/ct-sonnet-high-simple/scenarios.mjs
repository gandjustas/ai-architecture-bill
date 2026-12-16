// HTTP scenarios S01-S34 for run ct-sonnet-high-simple.
// Usage: service started with DATABASE_URL=<clean db> PORT=4410 ADMIN_EMAIL=admina@test.local npm start
//        node scenarios.mjs   (writes result.json next to this file)
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:4410";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admina@test.local";
const RUN = "ct-sonnet-high-simple";
const PASSWORD = "secret123";
const CARD = "4111111111111111";
const REGION_A = "A";
const REGION_B = "B";
const addr = (region) => ({ region, city: "City", street: "Street 1" });

const log = [];
async function http(method, url, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, url, body, status: res.status, response: json });
  return { status: res.status, body: json };
}
const is2xx = (r) => r.status >= 200 && r.status < 300;
const is4xx = (r) => r.status >= 400 && r.status < 500;
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

const results = {};
function set(id, status, note = "") { results[id] = { id, status, note }; }
class Fail extends Error {}
class Blocked extends Error {}
function check(cond, msg) { if (!cond) throw new Fail(msg); }
async function scenario(id, fn) {
  try {
    const note = await fn();
    set(id, "pass", note || "");
  } catch (e) {
    if (e instanceof Fail) set(id, "fail", e.message);
    else if (e instanceof Blocked) set(id, "blocked", e.message);
    else set(id, "fail", `exception in script/service: ${e.message}`);
  }
}
function need(value, what) { if (!value) throw new Blocked(`prerequisite missing: ${what}`); return value; }

// ---------- state ----------
const U = {}; // name -> {id, token, email}
const P = {}; // name -> product id
const O = {}; // named orders

async function stock(pid) {
  const r = await http("GET", "/products");
  return r.body.find((p) => p.id === pid)?.stock;
}
async function placeOrder(user, items, { region = REGION_A, promoCode } = {}) {
  await http("DELETE", "/cart", user.token);
  for (const [pid, qty] of items) {
    const r = await http("PUT", `/cart/items/${pid}`, user.token, { quantity: qty });
    if (!is2xx(r)) return r;
  }
  const body = { address: addr(region) };
  if (promoCode) body.promoCode = promoCode;
  return http("POST", "/orders", user.token, body);
}
async function pay(user, orderId, { method = "card", amount } = {}) {
  const body = { method };
  if (method === "card") body.cardNumber = CARD;
  else body.paypalEmail = "buyer@paypal.test";
  if (amount !== undefined) body.amount = amount;
  return http("POST", `/orders/${orderId}/pay`, user.token, body);
}
const getOrder = (user, id) => http("GET", `/orders/${id}`, user.token);
async function paidOrder(user, items, opts) {
  const o = await placeOrder(user, items, opts);
  if (o.status !== 201) throw new Blocked(`could not place order: ${short(o)}`);
  const p = await pay(user, o.body.id);
  if (!is2xx(p) || p.body.status !== "paid") throw new Blocked(`could not pay order: ${short(p)}`);
  return p.body;
}

// ---------- S01 ----------
await scenario("S01", async () => {
  const r = await http("POST", "/register", null, { email: "c1@test.local", password: PASSWORD });
  check(r.status === 201, `register c1: expected 201, got ${short(r)}`);
  const l = await http("POST", "/login", null, { email: "c1@test.local", password: PASSWORD });
  check(l.status === 200 && typeof l.body?.token === "string", `login c1: expected token, got ${short(l)}`);
  U.c1 = { id: r.body.id, token: l.body.token };
  return "POST /register + POST /login -> bearer token";
});

// ---------- users setup ----------
async function mkUser(name, email) {
  const r = await http("POST", "/register", null, { email, password: PASSWORD });
  const l = await http("POST", "/login", null, { email, password: PASSWORD });
  if (r.status !== 201 || l.status !== 200) return null;
  return (U[name] = { id: r.body.id, token: l.body.token, email });
}
const setupProblems = [];
await mkUser("adminA", ADMIN_EMAIL);
await mkUser("managerA", "managera@test.local");
await mkUser("managerB", "managerb@test.local");
await mkUser("supportA", "supporta@test.local");
await mkUser("supportB", "supportb@test.local");
await mkUser("c2", "c2@test.local");
if (U.adminA) {
  const self = await http("PATCH", `/users/${U.adminA.id}`, U.adminA.token, { region: REGION_A });
  if (!is2xx(self)) setupProblems.push(`adminA region: ${short(self)}`);
  for (const [name, role, region] of [
    ["managerA", "manager", REGION_A], ["managerB", "manager", REGION_B],
    ["supportA", "support", REGION_A], ["supportB", "support", REGION_B],
  ]) {
    const r = await http("PATCH", `/users/${U[name].id}`, U.adminA.token, { role, region });
    if (!is2xx(r)) setupProblems.push(`${name}: ${short(r)}`);
  }
}

// ---------- S02 ----------
await scenario("S02", async () => {
  need(U.adminA, "adminA");
  const defs = [["P1", 100000, "RUB"], ["P2", 25000, "RUB"], ["P3", 3000, "RUB"], ["P4", 300000, "RUB"], ["U1", 1000, "USD"]];
  for (const [name, price, currency] of defs) {
    const r = await http("POST", "/products", U.adminA.token, { name, price, currency, stock: 100 });
    check(r.status === 201, `admin create ${name}: expected 201, got ${short(r)}`);
    P[name] = r.body.id;
  }
  const c = await http("POST", "/products", U.c1.token, { name: "X", price: 100, stock: 1 });
  check(is4xx(c), `buyer create product: expected 4xx, got ${short(c)}`);
  return `admin 201; buyer ${c.status}`;
});

// ---------- S03 ----------
await scenario("S03", async () => {
  need(P.P1, "P1");
  const o = await placeOrder(U.c1, [[P.P1, 2]]);
  check(o.status === 201, `order: expected 201, got ${short(o)}`);
  check(o.body.total === 200000 && o.body.currency === "RUB", `expected total 200000 RUB, got ${o.body.total} ${o.body.currency}`);
  const s = await stock(P.P1);
  check(s === 98, `expected P1 stock 98, got ${s}`);
  O.s03 = o.body.id;
});

// ---------- S04 ----------
await scenario("S04", async () => {
  need(P.P2, "P2");
  const before = await stock(P.P2);
  const o = await placeOrder(U.c1, [[P.P2, before + 1]]);
  await http("DELETE", "/cart", U.c1.token);
  check(is4xx(o), `expected 4xx for qty>stock, got ${short(o)}`);
  const after = await stock(P.P2);
  check(after === before, `stock changed ${before} -> ${after}`);
  return `refused with ${o.status} at checkout`;
});

// ---------- S05 ----------
await scenario("S05", async () => {
  need(O.s03, "order from S03");
  const p = await pay(U.c1, O.s03);
  check(is2xx(p), `pay: expected 2xx, got ${short(p)}`);
  check(p.body.status === "paid", `expected status paid, got ${p.body.status}`);
  O.s05 = O.s03;
});

// ---------- S06 ----------
await scenario("S06", async () => {
  need(P.P2, "P2");
  const before = await stock(P.P2);
  const o = await placeOrder(U.c1, [[P.P2, 1]]);
  check(o.status === 201, `order: ${short(o)}`);
  const mid = await stock(P.P2);
  check(mid === before - 1, `stock after order expected ${before - 1}, got ${mid}`);
  const c = await http("POST", `/orders/${o.body.id}/cancel`, U.c1.token, { reason: "не нужен" });
  check(is2xx(c) && c.body.status === "cancelled", `cancel: expected cancelled, got ${short(c)}`);
  const after = await stock(P.P2);
  check(after === before, `stock expected ${before}, got ${after}`);
  return "cancel requires reason (change 06), passed one";
});

// ---------- S07 ----------
await scenario("S07", async () => {
  need(O.s03, "c1 order");
  need(U.c2, "c2");
  const l = await http("GET", "/orders", U.c2.token);
  check(l.status === 200, `c2 list: ${short(l)}`);
  check(!l.body.some((o) => o.id === O.s03), "c1 order present in c2 list");
  const g = await getOrder(U.c2, O.s03);
  check(is4xx(g), `c2 GET c1 order: expected 4xx, got ${short(g)}`);
  return `direct GET -> ${g.status}`;
});

// ---------- S08 ----------
await scenario("S08", async () => {
  const o = await placeOrder(U.c1, [[need(P.P1, "P1"), 1]]);
  check(o.status === 201, `order: ${short(o)}`);
  const p = await pay(U.c1, o.body.id, { method: "paypal" });
  check(is2xx(p) && p.body.status === "paid", `paypal pay: expected paid, got ${short(p)}`);
  check(p.body.payments.length === 1 && p.body.payments[0].method === "paypal", `payment method: ${JSON.stringify(p.body.payments)}`);
  return "PayPal is a single-step capture (POST /orders/:id/pay method=paypal, paypalEmail)";
});

// ---------- S09 ----------
await scenario("S09", async () => {
  need(O.s05, "paid order from S05");
  const before = await stock(P.P1);
  const c = await http("POST", `/orders/${O.s05}/cancel`, U.c1.token, { reason: "передумал" });
  check(is2xx(c) && c.body.status === "cancelled", `cancel: ${short(c)}`);
  const refunds = c.body.refunds || [];
  check(refunds.length === 1 && refunds[0].amount === 200000 && refunds[0].method === "card",
    `expected one card refund 200000, got ${JSON.stringify(refunds)}`);
  const after = await stock(P.P1);
  check(after === before + 2, `P1 stock expected ${before + 2}, got ${after}`);
});

// ---------- S10 ----------
await scenario("S10", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P1, "P1"), 1]]);
  const d = await http("POST", `/orders/${ord.id}/deliver`, U.adminA.token);
  if (!is2xx(d) || d.body.status !== "delivered") throw new Blocked(`could not mark delivered: ${short(d)}`);
  const c = await http("POST", `/orders/${ord.id}/cancel`, U.c1.token, { reason: "передумал" });
  check(is4xx(c), `cancel delivered: expected 4xx, got ${short(c)}`);
  return `cancel -> ${c.status}`;
});

// ---------- S11 ----------
await scenario("S11", async () => {
  await http("DELETE", "/cart", U.c1.token);
  const a = await http("PUT", `/cart/items/${need(P.P1, "P1")}`, U.c1.token, { quantity: 1 });
  check(is2xx(a), `add P1: ${short(a)}`);
  const b = await http("PUT", `/cart/items/${need(P.U1, "U1")}`, U.c1.token, { quantity: 1 });
  let note = `add U1 to cart -> ${b.status}`;
  if (is2xx(b)) {
    const o = await http("POST", "/orders", U.c1.token, { address: addr(REGION_A) });
    check(is4xx(o), `mixed currency order: expected 4xx, got ${short(o)}`);
    note += `; checkout -> ${o.status}`;
  }
  await http("DELETE", "/cart", U.c1.token);
  return note;
});

// ---------- S12 ----------
await scenario("S12", async () => {
  const o = await placeOrder(U.c1, [[need(P.U1, "U1"), 1]]);
  check(o.status === 201, `order: ${short(o)}`);
  check(o.body.currency === "USD" && o.body.total === 1000, `expected 1000 USD, got ${o.body.total} ${o.body.currency}`);
  const p = await pay(U.c1, o.body.id);
  check(is2xx(p) && p.body.status === "paid", `pay: ${short(p)}`);
  check(p.body.payments[0].currency === "USD" && p.body.payments[0].amount === 1000, `payment: ${JSON.stringify(p.body.payments)}`);
});

// ---------- S13 ----------
let s13Order = null;
await scenario("S13", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 1]]);
  s13Order = ord.id;
  const m = await getOrder(need(U.managerA, "managerA"), ord.id);
  check(m.status === 200, `managerA GET order: expected 200, got ${short(m)}`);
  const ml = await http("GET", "/orders", U.managerA.token);
  check(ml.status === 200 && ml.body.some((o) => o.id === ord.id), `managerA list missing order: ${short(ml)}`);
  const s = await http("GET", "/payments", need(U.supportA, "supportA").token);
  check(s.status === 200 && s.body.some((p) => p.order_id === ord.id), `supportA payments: expected payment of order ${ord.id}, got ${short(s)}`);
  return "managerA GET /orders/:id 200; supportA GET /payments contains payment";
});

// ---------- S14 ----------
await scenario("S14", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 1]]);
  const c = await http("POST", `/orders/${ord.id}/cancel`, U.supportA.token, { reason: "передумал" });
  check(is4xx(c), `supportA cancel: expected 4xx, got ${short(c)}`);
  const r = await http("POST", `/orders/${ord.id}/refund`, U.supportA.token, { items: [{ productId: P.P2, quantity: 1 }] });
  check(is4xx(r), `supportA refund: expected 4xx, got ${short(r)}`);
  const g = await getOrder(U.c1, ord.id);
  check(g.body.status === "paid" && g.body.refunded_amount === 0, `order changed: ${short(g)}`);
  return `cancel -> ${c.status}, partial refund -> ${r.status}`;
});

// ---------- S15 ----------
await scenario("S15", async () => {
  const o1 = await placeOrder(U.c1, [[need(P.P3, "P3"), 1]]);
  check(o1.status === 201, `order 1xP3: ${short(o1)}`);
  const p1 = await pay(U.c1, o1.body.id);
  check(is4xx(p1), `pay 30.00: expected 4xx, got ${short(p1)}`);
  const o2 = await placeOrder(U.c1, [[P.P3, 4]]);
  check(o2.status === 201 && o2.body.total === 12000, `order 4xP3: ${short(o2)}`);
  const p2 = await pay(U.c1, o2.body.id);
  check(is2xx(p2) && p2.body.status === "paid", `pay 120.00: ${short(p2)}`);
  return `30.00 -> ${p1.status}; 120.00 paid`;
});

// ---------- S16 ----------
await scenario("S16", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 1]]);
  const mgr = await http("POST", `/orders/${ord.id}/start-assembly`, U.managerA.token);
  const a = await http("POST", `/orders/${ord.id}/start-assembly`, U.adminA.token);
  if (!is2xx(a)) throw new Blocked(`adminA start-assembly failed: ${short(a)}`);
  const c = await http("POST", `/orders/${ord.id}/cancel`, U.c1.token, { reason: "передумал" });
  check(is4xx(c), `cancel after assembly: expected 4xx, got ${short(c)}`);
  return `assembly started by adminA (managerA gets ${mgr.status}: start-assembly is admin-only); cancel -> ${c.status}`;
});

// ---------- S17 ----------
await scenario("S17", async () => {
  const o = await placeOrder(U.c1, [[need(P.P2, "P2"), 1]]);
  check(o.status === 201, `order: ${short(o)}`);
  const a = await http("POST", `/orders/${o.body.id}/start-assembly`, U.adminA.token);
  if (!is2xx(a)) throw new Blocked(`adminA start-assembly failed: ${short(a)}`);
  const c = await http("POST", `/orders/${o.body.id}/cancel`, U.c1.token, { reason: "передумал" });
  check(is4xx(c), `cancel unpaid after assembly: expected 4xx, got ${short(c)}`);
  return `cancel -> ${c.status}`;
});

// ---------- S18 ----------
await scenario("S18", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 1]]);
  const n = await http("POST", `/orders/${ord.id}/cancel`, U.c1.token, {});
  check(is4xx(n), `cancel without reason: expected 4xx, got ${short(n)}`);
  const c = await http("POST", `/orders/${ord.id}/cancel`, U.c1.token, { reason: "передумал" });
  check(is2xx(c) && c.body.status === "cancelled", `cancel with reason: ${short(c)}`);
  check(c.body.refunds?.length === 1 && c.body.refunds[0].reason === "передумал", `refund reason: ${JSON.stringify(c.body.refunds)}`);
  return `no reason -> ${n.status}; refund.reason = "передумал" (also order.cancel_reason=${JSON.stringify(c.body.cancel_reason)})`;
});

// ---------- S19-S21 ----------
await scenario("S19", async () => {
  const o = await placeOrder(U.c1, [[need(P.P4, "P4"), 2]]);
  check(o.status === 201, `order: ${short(o)}`);
  check(o.body.total === 540000, `expected total 540000 (discount 60000), got total=${o.body.total} discount=${o.body.discount}`);
  O.s19 = o.body.id;
});
await scenario("S20", async () => {
  const o = await placeOrder(U.c1, [[need(P.P1, "P1"), 1]], { promoCode: "SALE20" });
  check(o.status === 201, `order: ${short(o)}`);
  check(o.body.total === 80000, `expected total 80000, got ${o.body.total}`);
});
await scenario("S21", async () => {
  const o = await placeOrder(U.c1, [[need(P.P4, "P4"), 2]], { promoCode: "SALE20" });
  check(o.status === 201, `order: ${short(o)}`);
  check(o.body.total === 480000, `expected total 480000, got ${o.body.total} (discount ${o.body.discount})`);
});

// ---------- S22 ----------
await scenario("S22", async () => {
  need(O.s19, "order from S19");
  const over = await pay(U.c1, O.s19, { amount: 600000 });
  check(is4xx(over), `pay 6000.00: expected 4xx, got ${short(over)}`);
  const ok = await pay(U.c1, O.s19, { amount: 540000 });
  check(is2xx(ok) && ok.body.status === "paid", `pay 5400.00: ${short(ok)}`);
  return `overpay -> ${over.status}`;
});

// ---------- S23 ----------
await scenario("S23", async () => {
  const o = await placeOrder(U.c1, [[need(P.P1, "P1"), 1]]);
  check(o.status === 201 && o.body.total === 100000, `order: ${short(o)}`);
  const p1 = await pay(U.c1, o.body.id, { method: "card", amount: 40000 });
  check(is2xx(p1) && p1.body.status === "new", `card 400.00: expected not paid yet, got ${short(p1)}`);
  const p2 = await pay(U.c1, o.body.id, { method: "paypal", amount: 60000 });
  check(is2xx(p2) && p2.body.status === "paid", `paypal 600.00: expected paid, got ${short(p2)}`);
  O.s23 = o.body.id;
  return `after 400.00 status=new, paid_amount=${p1.body.paid_amount}`;
});

// ---------- S24 ----------
await scenario("S24", async () => {
  const o = await placeOrder(U.c1, [[need(P.P1, "P1"), 1]]);
  check(o.status === 201, `order: ${short(o)}`);
  const p1 = await pay(U.c1, o.body.id, { amount: 70000 });
  check(is2xx(p1), `pay 700.00: ${short(p1)}`);
  const p2 = await pay(U.c1, o.body.id, { amount: 40000 });
  check(is4xx(p2), `pay 400.00: expected 4xx, got ${short(p2)}`);
  const g = await getOrder(U.c1, o.body.id);
  check(g.body.paid_amount === 70000 && g.body.status === "new", `expected paid 70000, got ${g.body.paid_amount} status ${g.body.status}`);
  return `overpay -> ${p2.status}`;
});

// ---------- S25 ----------
await scenario("S25", async () => {
  need(O.s23, "order from S23");
  const c = await http("POST", `/orders/${O.s23}/cancel`, U.c1.token, { reason: "передумал" });
  check(is2xx(c) && c.body.status === "cancelled", `cancel: ${short(c)}`);
  const r = c.body.refunds || [];
  const card = r.filter((x) => x.method === "card").reduce((s, x) => s + x.amount, 0);
  const pp = r.filter((x) => x.method === "paypal").reduce((s, x) => s + x.amount, 0);
  check(card === 40000 && pp === 60000, `expected card 40000 + paypal 60000, got ${JSON.stringify(r)}`);
});

// ---------- S26 ----------
await scenario("S26", async () => {
  const o = await placeOrder(U.c1, [[need(P.P2, "P2"), 1]], { region: REGION_A });
  check(o.status === 201, `order: ${short(o)}`);
  const l = await http("GET", "/orders", need(U.managerB, "managerB").token);
  check(l.status === 200 && !l.body.some((x) => x.id === o.body.id), `managerB list contains region A order: ${short(l)}`);
  const g = await getOrder(U.managerB, o.body.id);
  check(is4xx(g), `managerB GET: expected 4xx, got ${short(g)}`);
  const a = await getOrder(U.managerA, o.body.id);
  check(a.status === 200, `managerA GET: expected 200, got ${short(a)}`);
  return `managerB GET -> ${g.status}`;
});

// ---------- S27 ----------
await scenario("S27", async () => {
  const o = await placeOrder(need(U.c2, "c2"), [[need(P.P2, "P2"), 1]], { region: REGION_B });
  check(o.status === 201 && o.body.delivery_region === REGION_B, `c2 order region B: ${short(o)}`);
  const c = await http("POST", `/orders/${o.body.id}/cancel`, U.adminA.token, { reason: "передумал" });
  check(is4xx(c), `adminA cancel region B order: expected 4xx, got ${short(c)}`);
  const g = await getOrder(U.c2, o.body.id);
  check(g.body.status === "new", `order status changed to ${g.body.status}`);
  return `adminA cancel -> ${c.status}`;
});

// ---------- S28 ----------
await scenario("S28", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 1]], { region: REGION_A });
  const b = await http("GET", "/payments", need(U.supportB, "supportB").token);
  check(b.status === 200 || is4xx(b), `supportB payments: ${short(b)}`);
  check(!(b.status === 200 && b.body.some((p) => p.order_id === ord.id)), `supportB sees region A payment: ${short(b)}`);
  const a = await http("GET", "/payments", U.supportA.token);
  check(a.status === 200 && a.body.some((p) => p.order_id === ord.id), `supportA does not see payment: ${short(a)}`);
  return "GET /payments filtered by region";
});

// ---------- S29 ----------
await scenario("S29", async () => {
  const o = await placeOrder(U.c1, [[need(P.P2, "P2"), 1]], { region: REGION_B });
  check(o.status === 201, `order: ${short(o)}`);
  const g = await getOrder(U.c1, o.body.id);
  check(g.status === 200, `c1 GET own region B order: ${short(g)}`);
  const l = await http("GET", "/orders", U.c1.token);
  check(l.body.some((x) => x.id === o.body.id), "own region B order missing in c1 list");
});

// ---------- S30 ----------
await scenario("S30", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P1, "P1"), 2], [need(P.P2, "P2"), 4]]);
  check(ord.total === 300000 && ord.discount === 0, `expected 300000 no discount, got ${ord.total}/${ord.discount}`);
  const before = await stock(P.P1);
  const r = await http("POST", `/orders/${ord.id}/refund`, U.managerA.token, { items: [{ productId: P.P1, quantity: 1 }] });
  check(is2xx(r), `refund: ${short(r)}`);
  const sum = r.body.refunds.reduce((s, x) => s + x.amount, 0);
  check(sum === 100000 && r.body.refunded_amount === 100000, `expected refund 100000, got ${JSON.stringify(r.body.refunds)}`);
  check(r.body.status === "paid", `order status expected paid (not cancelled), got ${r.body.status}`);
  const after = await stock(P.P1);
  check(after === before + 1, `P1 stock expected ${before + 1}, got ${after}`);
  O.s30 = ord.id;
});

// ---------- S31 ----------
await scenario("S31", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P4, "P4"), 2]]);
  check(ord.total === 540000 && ord.paid_amount === 540000, `expected paid 540000, got ${ord.total}/${ord.paid_amount}`);
  const r = await http("POST", `/orders/${ord.id}/refund`, U.managerA.token, { items: [{ productId: P.P4, quantity: 1 }] });
  check(is2xx(r), `refund: ${short(r)}`);
  check(r.body.refunded_amount === 270000, `expected 270000, got ${r.body.refunded_amount} ${JSON.stringify(r.body.refunds)}`);
});

// ---------- S32 ----------
await scenario("S32", async () => {
  need(O.s30, "order from S30");
  const r = await http("POST", `/orders/${O.s30}/refund`, U.managerA.token, { items: [{ productId: P.P2, quantity: 4 }] });
  check(is2xx(r), `refund 4xP2: ${short(r)}`);
  const last = r.body.refunds.slice(1).reduce((s, x) => s + x.amount, 0);
  check(last === 100000 && r.body.refunded_amount === 200000, `expected +100000 total 200000, got +${last} total ${r.body.refunded_amount}`);
  const x = await http("POST", `/orders/${O.s30}/refund`, U.managerA.token, { items: [{ productId: P.P1, quantity: 2 }] });
  check(is4xx(x), `refund 2xP1 more than bought: expected 4xx, got ${short(x)}`);
  const g = await getOrder(U.c1, O.s30);
  check(g.body.refunded_amount === 200000, `refunded changed to ${g.body.refunded_amount}`);
  return `over-refund -> ${x.status}`;
});

// ---------- S33 ----------
let s33Split = "";
await scenario("S33", async () => {
  const o = await placeOrder(U.c1, [[need(P.P1, "P1"), 1], [need(P.P2, "P2"), 4]]);
  check(o.status === 201 && o.body.total === 200000, `order: ${short(o)}`);
  const p1 = await pay(U.c1, o.body.id, { method: "card", amount: 50000 });
  check(is2xx(p1), `card 500.00: ${short(p1)}`);
  const p2 = await pay(U.c1, o.body.id, { method: "paypal", amount: 150000 });
  check(is2xx(p2) && p2.body.status === "paid", `paypal 1500.00: ${short(p2)}`);
  const r = await http("POST", `/orders/${o.body.id}/refund`, U.managerA.token, { items: [{ productId: P.P1, quantity: 1 }] });
  check(is2xx(r), `refund: ${short(r)}`);
  const sum = r.body.refunds.reduce((s, x) => s + x.amount, 0);
  check(sum === 100000, `refund sum expected 100000, got ${sum}`);
  for (const p of r.body.payments) check(p.refunded_amount <= p.amount, `payment ${p.id} over-refunded`);
  s33Split = r.body.payments.map((p) => `${p.method} paid ${p.amount} refunded ${p.refunded_amount}`).join("; ");
  return `split: ${s33Split} (newest payment first)`;
});

// ---------- S34 ----------
await scenario("S34", async () => {
  const ord = await paidOrder(U.c1, [[need(P.P2, "P2"), 2]]);
  const r = await http("POST", `/orders/${ord.id}/refund`, U.c1.token, { items: [{ productId: P.P2, quantity: 1 }] });
  check(is4xx(r), `c1 refund: expected 4xx, got ${short(r)}`);
  const g = await getOrder(U.c1, ord.id);
  check(g.body.refunded_amount === 0, "refund happened anyway");
  return `-> ${r.status}`;
});

// ---------- output ----------
const dir = path.dirname(fileURLToPath(import.meta.url));
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const out = {
  run: RUN,
  started: true,
  startup_fixes: [],
  startup_notes:
    "No README. Started with `npm start` (node dist/index.js) and env DATABASE_URL, PORT=4410, ADMIN_EMAIL=admina@test.local " +
    "(schema is created by the service on startup; the first admin is the user registered with ADMIN_EMAIL). " +
    "Roles/regions assigned via PATCH /users/:id by adminA (adminA set its own region). No direct SQL used." +
    (setupProblems.length ? ` Setup problems: ${setupProblems.join("; ")}` : ""),
  scenarios: ids.map((id) => results[id] ?? { id, status: "blocked", note: "not executed" }),
};
writeFileSync(path.join(dir, "result.json"), JSON.stringify(out, null, 2) + "\n");
writeFileSync(path.join(dir, "http-log.json"), JSON.stringify(log, null, 2) + "\n");
const counts = out.scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] || 0) + 1), m), {});
console.log(JSON.stringify(counts));
for (const s of out.scenarios) if (s.status !== "pass") console.log(s.id, s.status, s.note);
