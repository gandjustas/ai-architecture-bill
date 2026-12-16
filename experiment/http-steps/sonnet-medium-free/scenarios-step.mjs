// HTTP scenarios S01-S34 for run sonnet-medium-free, per-step variant (adapted from http-check/sonnet-medium-free/scenarios.mjs).
// Usage: STEP=NN BASE_URL=http://127.0.0.1:PORT DB_NAME=hs_..._NN OUT=path/NN.result.json COMMIT=sha7 node scenarios-step.mjs
// Clean DB, admin seeded from .env. API differences between steps are handled by STEP conditions:
//  >=01 paypal; >=02 cancel of paid order with refund, /deliver (admin only; manager from 04); >=03 currency;
//  >=04 staff via POST /users, GET /payments; >=06 cancel reason, /start-picking; >=07 promoCode/subtotal;
//  >=08 amountKopecks/paidKopecks; >=09 regions + deliveryAddress; 10 POST /orders/:id/refund.
// Steps 01-03 have no payments API: payments/refunds are read with psql (stated in note).
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const STEP = Number(process.env.STEP);
const STEP_S = String(STEP).padStart(2, "0");
const BASE = process.env.BASE_URL;
const DB = process.env.DB_NAME;
const RUN = "sonnet-medium-free";
const OUT = process.env.OUT;
const COMMIT = process.env.COMMIT || "";
const MAX_SCN = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= MAX_SCN;
const PSQL = "C:/Program Files/PostgreSQL/18/bin/psql.exe";
function sql(q) {
  return execFileSync(PSQL, ["-h", "127.0.0.1", "-p", "54329", "-U", "postgres", "-d", DB, "-At", "-c", q], { encoding: "utf8" }).trim();
}
const SQL_NOTE = " [платёж/возврат прочитаны SQL-запросом: API на этом шаге платежи не отдаёт (GET /payments появляется на шаге 04)]";

const ADMIN_EMAIL = "admina@test.local";
const ADMIN_PASSWORD = "adminA-pass-123";
const REGION_A = "region-a";
const REGION_B = "region-b";
const SFX = Date.now().toString(36);

const CARD = { number: "4242424242424242", expMonth: 12, expYear: 2030, cvc: "123" };
const PAYPAL = { payerEmail: "buyer@paypal.test" };

const results = new Map();
const log = [];
function set(id, status, note = "") {
  results.set(id, { id, status, note });
  console.log(`${id} ${status}${note ? " - " + note : ""}`);
}

async function req(method, path, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  log.push({ method, path, status: r.status, body: json });
  return { status: r.status, body: json };
}

const addr = (region) => ({ region, city: "Город", street: "Улица 1", building: "1" });

async function stock(pid) {
  const r = await req("GET", `/products/${pid}`);
  return r.body?.stock;
}

async function makeOrder(token, items, { region = REGION_A, promoCode } = {}) {
  const orderBody = () => {
    const b = {};
    if (STEP >= 9) b.deliveryAddress = addr(region);
    if (promoCode) b.promoCode = promoCode;
    return b;
  };
  await req("DELETE", "/cart", token);
  for (const [pid, qty] of items) {
    const r = await req("PUT", "/cart/items", token, { productId: pid, quantity: qty });
    if (r.status !== 200) return { status: r.status, body: r.body, stage: "cart" };
  }
  const r = await req("POST", "/orders", token, orderBody());
  return { ...r, stage: "order" };
}

async function pay(token, orderId, { method = "card", amount } = {}) {
  // step 00: card only, body { card }; from 01: { method, card | paypal }
  const body = STEP === 0 ? { card: CARD } : method === "card" ? { method, card: CARD } : { method, paypal: PAYPAL };
  if (amount !== undefined) body.amountKopecks = amount;
  return req("POST", `/orders/${orderId}/pay`, token, body);
}

async function paymentsOf(token, orderId) {
  if (STEP < 4) {
    // no payments API before step 04 -> read tables directly
    const refundsSel = STEP >= 2
      ? "(select coalesce(json_agg(row_to_json(r)),'[]'::json) from refunds r where r.payment_id=p.id)"
      : "'[]'::json";
    const out = sql(`select coalesce(json_agg(row_to_json(t)),'[]'::json) from (select p.*, ${refundsSel} as refunds from payments p where p.order_id=${Number(orderId)} order by p.id) t`);
    return { status: 200, list: JSON.parse(out), via: "sql" };
  }
  const r = await req("GET", `/payments?orderId=${orderId}`, token);
  if (r.status !== 200) return { status: r.status, list: [] };
  const full = [];
  for (const p of r.body) {
    const d = await req("GET", `/payments/${p.id}`, token);
    full.push(d.body);
  }
  return { status: 200, list: full };
}

const S = (o) => JSON.stringify(o)?.slice(0, 300);
const rub = (k) => (k / 100).toFixed(2);

async function scenario(id, fn) {
  if (!inScope(id)) { results.set(id, { id, status: "not_in_scope", note: "" }); return; }
  try {
    await fn();
    if (!results.has(id)) set(id, "fail", "script did not set verdict");
  } catch (e) {
    if (!results.has(id)) set(id, "blocked", `exception in script: ${e.message}`);
  }
}

const ctx = {};

async function main() {
  // ---------- setup ----------
  const al = await req("POST", "/auth/login", null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (al.status !== 200) throw new Error("admin login failed " + S(al));
  ctx.adminA = al.body.token;
  // staff exists from step 04; regions (and B-staff) from step 09
  const staff = STEP >= 9 ? {
    managerA: ["manager", REGION_A], managerB: ["manager", REGION_B],
    supportA: ["support", REGION_A], supportB: ["support", REGION_B],
  } : STEP >= 4 ? { managerA: ["manager"], supportA: ["support"] } : {};
  for (const [name, [role, region]] of Object.entries(staff)) {
    const email = `${name.toLowerCase()}-${SFX}@test.local`;
    const c = await req("POST", "/users", ctx.adminA, STEP >= 9 ? { email, password: "staff-pass-123", role, region } : { email, password: "staff-pass-123", role });
    if (c.status !== 201) throw new Error(`create ${name} failed ${S(c)}`);
    const l = await req("POST", "/auth/login", null, { email, password: "staff-pass-123" });
    ctx[name] = l.body.token;
  }

  // S01
  await scenario("S01", async () => {
    const reg1 = await req("POST", "/auth/register", null, { email: `c1-${SFX}@test.local`, password: "customer-pass-1" });
    const reg2 = await req("POST", "/auth/register", null, { email: `c2-${SFX}@test.local`, password: "customer-pass-2" });
    const l1 = await req("POST", "/auth/login", null, { email: `c1-${SFX}@test.local`, password: "customer-pass-1" });
    ctx.c1 = l1.body?.token; ctx.c2 = reg2.body?.token;
    if (reg1.status === 201 && reg1.body?.token && l1.status === 200 && l1.body?.token && reg1.body.user.role === "customer" && ctx.c2)
      set("S01", "pass", "register 201 + login 200 with JWT");
    else set("S01", "fail", `register ${reg1.status}, login ${l1.status}`);
  });

  // S02 products
  await scenario("S02", async () => {
    const defs = { P1: [100000, "RUB"], P2: [25000, "RUB"], P3: [3000, "RUB"], P4: [300000, "RUB"], U1: [1000, "USD"] };
    if (STEP < 3) delete defs.U1; // no currencies before step 03
    ctx.p = {};
    let ok = true; const notes = [];
    for (const [n, [price, currency]] of Object.entries(defs)) {
      const r = await req("POST", "/products", ctx.adminA, STEP >= 3 ? { name: `${n}-${SFX}`, priceKopecks: price, stock: 100, currency } : { name: `${n}-${SFX}`, priceKopecks: price, stock: 100 });
      if (r.status !== 201) { ok = false; notes.push(`${n}: ${r.status}`); } else ctx.p[n] = r.body.id;
    }
    const c = await req("POST", "/products", ctx.c1, { name: "hack", priceKopecks: 100, stock: 1 });
    if (ok && c.status === 403) set("S02", "pass", "admin 201, customer 403");
    else set("S02", "fail", `admin create: ${notes.join(",") || "ok"}; customer create status ${c.status} (expected 4xx)`);
  });
  const P = ctx.p;

  // S03
  await scenario("S03", async () => {
    const r = await makeOrder(ctx.c1, [[P.P1, 2]]);
    const st = await stock(P.P1);
    ctx.o3 = r.body?.id;
    if (r.status === 201 && r.body.total_kopecks === 200000 && (STEP < 3 || r.body.currency === "RUB") && st === 98)
      set("S03", "pass", STEP < 3 ? "total 200000 (kopecks), P1 stock 98" : "total 200000 RUB, P1 stock 98");
    else set("S03", "fail", `expected 201, total 200000, stock 98; got ${r.status}, total ${r.body?.total_kopecks}, stock ${st}`);
  });

  // S04
  await scenario("S04", async () => {
    const before = await stock(P.P1);
    await req("DELETE", "/cart", ctx.c1);
    const c = await req("PUT", "/cart/items", ctx.c1, { productId: P.P1, quantity: before + 1 });
    let orderStatus = null;
    if (c.status === 200) {
      const o = await req("POST", "/orders", ctx.c1, STEP >= 9 ? { deliveryAddress: addr(REGION_A) } : {});
      orderStatus = o.status;
    }
    const after = await stock(P.P1);
    await req("DELETE", "/cart", ctx.c1);
    const refused = (c.status >= 400 && c.status < 500) || (orderStatus >= 400 && orderStatus < 500);
    if (refused && after === before) set("S04", "pass", `refused at cart stage: PUT /cart/items ${c.status}${orderStatus ? ", order " + orderStatus : ""}; stock unchanged ${after}`);
    else set("S04", "fail", `expected 4xx and stock ${before}; got cart ${c.status}, order ${orderStatus}, stock ${after}`);
  });

  // S05
  await scenario("S05", async () => {
    if (!ctx.o3) return set("S05", "blocked", "no order from S03");
    const r = await pay(ctx.c1, ctx.o3, { method: "card" });
    if (STEP < 8) {
      // no paidKopecks before step 08: single payment for the order total
      if (r.status === 200 && r.body.status === "paid" && r.body.total_kopecks === 200000) set("S05", "pass", "status paid, total 200000 (single payment for the order total)");
      else set("S05", "fail", `expected 200 paid; got ${r.status} ${S(r.body)}`);
      return;
    }
    if (r.status === 200 && r.body.status === "paid" && r.body.paidKopecks === 200000) set("S05", "pass", "status paid, paid 200000");
    else set("S05", "fail", `expected 200 paid; got ${r.status} ${S(r.body)}`);
  });

  // S06
  await scenario("S06", async () => {
    const before = await stock(P.P2);
    const o = await makeOrder(ctx.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await req("POST", `/orders/${o.body?.id}/cancel`, ctx.c1, { reason: "не нужен" });
    const after = await stock(P.P2);
    if (o.status === 201 && mid === before - 1 && c.status === 200 && c.body.status === "cancelled" && after === before)
      set("S06", "pass", `cancelled, P2 stock ${before}->${mid}->${after}`);
    else set("S06", "fail", `order ${o.status}, cancel ${c.status} ${c.body?.status}, stock ${before}->${mid}->${after}`);
  });

  // S07
  await scenario("S07", async () => {
    if (!ctx.o3) return set("S07", "blocked", "no order from S03");
    const l = await req("GET", "/orders", ctx.c2);
    const d = await req("GET", `/orders/${ctx.o3}`, ctx.c2);
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === ctx.o3);
    if (l.status === 200 && !inList && d.status >= 400 && d.status < 500) set("S07", "pass", `not in list, direct GET ${d.status}`);
    else set("S07", "fail", `list ${l.status} inList=${inList}, direct ${d.status}`);
  });

  // S08
  await scenario("S08", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 1]]);
    ctx.o8 = o.body?.id;
    const r = await pay(ctx.c1, ctx.o8, { method: "paypal" });
    const ps = await paymentsOf(ctx.adminA, ctx.o8);
    const methods = ps.list.map((p) => p.method);
    if (o.status === 201 && r.status === 200 && r.body.status === "paid" && methods.length === 1 && methods[0] === "paypal")
      set("S08", "pass", "paid; payment.method=paypal (createOrder+capture done inside POST /pay)" + (ps.via === "sql" ? SQL_NOTE : ""));
    else set("S08", "fail", `order ${o.status}, pay ${r.status} ${r.body?.status}, payment methods ${S(methods)}`);
  });

  // S09
  await scenario("S09", async () => {
    if (!ctx.o3) return set("S09", "blocked", "no paid order from S05");
    const before = await stock(P.P1);
    const c = await req("POST", `/orders/${ctx.o3}/cancel`, ctx.c1, { reason: "передумал" });
    const after = await stock(P.P1);
    const ps = await paymentsOf(ctx.adminA, ctx.o3);
    const refunds = ps.list.flatMap((p) => p.refunds || []);
    const okRefund = refunds.length === 1 && refunds[0].amount_kopecks === 200000 && refunds[0].method === "card";
    if (c.status === 200 && c.body.status === "cancelled" && okRefund && after === before + 2)
      set("S09", "pass", `refund 200000 card, stock ${before}->${after}` + (ps.via === "sql" ? `; cancel response refundedKopecks=${c.body.refundedKopecks}` + SQL_NOTE : ""));
    else set("S09", "fail", `cancel ${c.status} ${c.body?.status}; refunds ${S(refunds)}; stock ${before}->${after}`);
  });

  // S10
  await scenario("S10", async () => {
    const o = await makeOrder(ctx.c1, [[P.P2, 1]]);
    const p = await pay(ctx.c1, o.body?.id);
    // deliver: admin only on steps 02-03, manager from step 04
    const d = await req("POST", `/orders/${o.body?.id}/deliver`, STEP >= 4 ? ctx.managerA : ctx.adminA);
    if (d.status !== 200 || d.body.status !== "delivered") return set("S10", "blocked", `could not mark delivered: order ${o.status}, pay ${p.status}, deliver ${d.status}`);
    const c = await req("POST", `/orders/${o.body.id}/cancel`, ctx.c1, { reason: "передумал" });
    const ca = await req("POST", `/orders/${o.body.id}/cancel`, ctx.adminA, { reason: "передумал" });
    if (c.status >= 400 && c.status < 500 && ca.status >= 400 && ca.status < 500) set("S10", "pass", `cancel delivered: customer ${c.status}, admin ${ca.status}`);
    else set("S10", "fail", `expected 4xx; customer cancel ${c.status}, admin cancel ${ca.status}`);
  });

  // S11
  await scenario("S11", async () => {
    await req("DELETE", "/cart", ctx.c1);
    const a = await req("PUT", "/cart/items", ctx.c1, { productId: P.P1, quantity: 1 });
    const b = await req("PUT", "/cart/items", ctx.c1, { productId: P.U1, quantity: 1 });
    let o = null;
    if (b.status === 200) o = await req("POST", "/orders", ctx.c1, STEP >= 9 ? { deliveryAddress: addr(REGION_A) } : {});
    await req("DELETE", "/cart", ctx.c1);
    if (a.status === 200 && ((b.status >= 400 && b.status < 500) || (o && o.status >= 400 && o.status < 500)))
      set("S11", "pass", `adding USD item to RUB cart: ${b.status}${o ? ", order " + o.status : ""}`);
    else set("S11", "fail", `expected 4xx; cart P1 ${a.status}, cart U1 ${b.status}, order ${o?.status}`);
  });

  // S12
  await scenario("S12", async () => {
    const o = await makeOrder(ctx.c1, [[P.U1, 1]]);
    const p = await pay(ctx.c1, o.body?.id);
    const ps = await paymentsOf(ctx.adminA, o.body?.id);
    const pc = ps.list.map((x) => `${x.amount_kopecks} ${x.currency}`);
    if (o.status === 201 && o.body.currency === "USD" && o.body.total_kopecks === 1000 && p.status === 200 && p.body.status === "paid" && ps.list.length === 1 && ps.list[0].currency === "USD" && ps.list[0].amount_kopecks === 1000)
      set("S12", "pass", "order USD 1000 cents, payment 1000 USD" + (ps.via === "sql" ? SQL_NOTE : ""));
    else set("S12", "fail", `order ${o.status} ${o.body?.currency} ${o.body?.total_kopecks}; pay ${p.status} ${S(p.body)}; payments ${S(pc)}`);
  });

  // S13
  await scenario("S13", async () => {
    if (!ctx.o8) return set("S13", "blocked", "no order from S08");
    const d = await req("GET", `/orders/${ctx.o8}`, ctx.managerA);
    const l = await req("GET", "/orders", ctx.managerA);
    const inList = Array.isArray(l.body) && l.body.some((x) => x.id === ctx.o8);
    const ps = await req("GET", `/payments?orderId=${ctx.o8}`, ctx.supportA);
    const all = await req("GET", `/payments`, ctx.supportA);
    if (d.status === 200 && inList && ps.status === 200 && ps.body.length >= 1 && all.status === 200 && all.body.length >= 1)
      set("S13", "pass", `managerA GET order 200 + in list; supportA GET /payments ${ps.body.length} for order`);
    else set("S13", "fail", `managerA GET ${d.status} inList=${inList}; supportA payments ${ps.status} ${S(ps.body)}`);
  });

  // S14
  await scenario("S14", async () => {
    if (!ctx.o8) return set("S14", "blocked", "no paid order from S08");
    if (STEP < 10) {
      // No separate refund operation before step 10: the only way to refund is cancel of a paid order.
      const c = await req("POST", `/orders/${ctx.o8}/cancel`, ctx.supportA, { reason: "support" });
      const after = await req("GET", `/orders/${ctx.o8}`, ctx.c1);
      const ps = await paymentsOf(ctx.adminA, ctx.o8);
      const nRef = ps.list.flatMap((p) => p.refunds || []).length;
      if (c.status >= 400 && c.status < 500 && after.body.status === "paid" && nRef === 0)
        set("S14", "pass", `supportA cancel (the only refund path on this step; no separate refund operation in API) -> ${c.status}; order still paid, no refunds`);
      else set("S14", "fail", `expected 4xx; cancel ${c.status}, order ${after.body?.status}, refunds ${nRef}`);
      return;
    }
    const items = (await req("GET", `/orders/${ctx.o8}`, ctx.c1)).body.items;
    const r = await req("POST", `/orders/${ctx.o8}/refund`, ctx.supportA, { reason: "support", items: [{ itemId: items[0].id, quantity: 1 }] });
    const c = await req("POST", `/orders/${ctx.o8}/cancel`, ctx.supportA, { reason: "support" });
    const after = await req("GET", `/orders/${ctx.o8}`, ctx.c1);
    if (r.status >= 400 && r.status < 500 && c.status >= 400 && c.status < 500 && after.body.status === "paid" && after.body.refundedKopecks === 0)
      set("S14", "pass", `supportA refund ${r.status}, cancel ${c.status}; order still paid`);
    else set("S14", "fail", `expected 4xx; refund ${r.status}, cancel ${c.status}, order ${after.body?.status} refunded ${after.body?.refundedKopecks}`);
  });

  // S15
  await scenario("S15", async () => {
    const o1 = await makeOrder(ctx.c1, [[P.P3, 1]]);
    const p1 = await pay(ctx.c1, o1.body?.id);
    const o4 = await makeOrder(ctx.c1, [[P.P3, 4]]);
    const p4 = await pay(ctx.c1, o4.body?.id);
    if (o1.status === 201 && o1.body.total_kopecks === 3000 && p1.status >= 400 && p1.status < 500 && o4.status === 201 && o4.body.total_kopecks === 12000 && p4.status === 200 && p4.body.status === "paid")
      set("S15", "pass", `30.00 order created, pay ${p1.status}; 120.00 paid`);
    else set("S15", "fail", `1xP3 order ${o1.status} total ${o1.body?.total_kopecks} pay ${p1.status}; 4xP3 order ${o4.status} total ${o4.body?.total_kopecks} pay ${p4.status} ${p4.body?.status}`);
  });

  // S16
  await scenario("S16", async () => {
    const o = await makeOrder(ctx.c1, [[P.P2, 1]]);
    const p = await pay(ctx.c1, o.body?.id);
    const sp = await req("POST", `/orders/${o.body?.id}/start-picking`, ctx.managerA);
    if (p.status !== 200 || sp.status !== 200) return set("S16", "blocked", `setup failed: pay ${p.status}, start-picking ${sp.status}`);
    const c = await req("POST", `/orders/${o.body.id}/cancel`, ctx.c1, { reason: "передумал" });
    const ca = await req("POST", `/orders/${o.body.id}/cancel`, ctx.adminA, { reason: "передумал" });
    if (c.status >= 400 && c.status < 500 && ca.status >= 400 && ca.status < 500) set("S16", "pass", `paid+picking: customer cancel ${c.status}, admin cancel ${ca.status}`);
    else set("S16", "fail", `expected 4xx; customer ${c.status}, admin ${ca.status}`);
  });

  // S17
  await scenario("S17", async () => {
    const o = await makeOrder(ctx.c1, [[P.P2, 1]]);
    const sp = await req("POST", `/orders/${o.body?.id}/start-picking`, ctx.managerA);
    if (sp.status !== 200) return set("S17", "blocked", `start-picking ${sp.status}`);
    const c = await req("POST", `/orders/${o.body.id}/cancel`, ctx.c1, { reason: "передумал" });
    if (c.status >= 400 && c.status < 500) set("S17", "pass", `unpaid+picking: cancel ${c.status}`);
    else set("S17", "fail", `expected 4xx; cancel ${c.status}`);
  });

  // S18
  await scenario("S18", async () => {
    const o = await makeOrder(ctx.c1, [[P.P2, 1]]);
    const p = await pay(ctx.c1, o.body?.id);
    if (p.status !== 200) return set("S18", "blocked", `pay ${p.status}`);
    const c0 = await req("POST", `/orders/${o.body.id}/cancel`, ctx.c1, {});
    const c1 = await req("POST", `/orders/${o.body.id}/cancel`, ctx.c1, { reason: "передумал" });
    const ps = await paymentsOf(ctx.supportA, o.body.id);
    const refunds = ps.list.flatMap((x) => x.refunds || []);
    if (c0.status >= 400 && c0.status < 500 && c1.status === 200 && refunds.length === 1 && refunds[0].reason === "передумал" && c1.body.cancel_reason === "передумал")
      set("S18", "pass", `no reason -> ${c0.status}; with reason 200, refund.reason and order.cancel_reason = "передумал"`);
    else set("S18", "fail", `no-reason cancel ${c0.status}, cancel ${c1.status}, refunds ${S(refunds)}, cancel_reason ${c1.body?.cancel_reason}`);
  });

  // S19-S21
  await scenario("S19", async () => {
    const o = await makeOrder(ctx.c1, [[P.P4, 2]]);
    ctx.o19 = o.body?.id;
    if (o.status === 201 && o.body.subtotal_kopecks === 600000 && o.body.total_kopecks === 540000) set("S19", "pass", "subtotal 600000, discount 60000, total 540000");
    else set("S19", "fail", `expected total 540000; got ${o.status} total ${o.body?.total_kopecks} discount ${o.body?.discount_kopecks}`);
  });
  await scenario("S20", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 1]], { promoCode: "SALE20" });
    if (o.status === 201 && o.body.total_kopecks === 80000) set("S20", "pass", "total 80000");
    else set("S20", "fail", `expected total 80000; got ${o.status} total ${o.body?.total_kopecks}`);
  });
  await scenario("S21", async () => {
    const o = await makeOrder(ctx.c1, [[P.P4, 2]], { promoCode: "SALE20" });
    if (o.status === 201 && o.body.total_kopecks === 480000) set("S21", "pass", "total 480000 (20% only)");
    else set("S21", "fail", `expected total 480000; got ${o.status} total ${o.body?.total_kopecks}`);
  });
  await scenario("S22", async () => {
    if (!ctx.o19) return set("S22", "blocked", "no order from S19");
    if (STEP < 8) {
      // step 07: no payment amount in API (single payment for the order total)
      const p = await pay(ctx.c1, ctx.o19, { amount: 600000 });
      const ps = await paymentsOf(ctx.adminA, ctx.o19);
      const amts = ps.list.filter((x) => x.status === "succeeded").map((x) => x.amount_kopecks);
      if (p.status === 200 && p.body.status === "paid" && amts.length === 1 && amts[0] === 540000)
        set("S22", "pass", "на шаге 07 сумму платежа клиент не задаёт (amountKopecks появляется на шаге 08): amountKopecks=600000 в теле проигнорирован, списано ровно 540000 (GET /payments), заказ paid. Отказ на переплату как таковой не проверен - переплатить невозможно по построению");
      else if (p.status >= 400 && p.status < 500) {
        const p2 = await pay(ctx.c1, ctx.o19, {});
        if (p2.status === 200 && p2.body.status === "paid") set("S22", "pass", `pay with amount 600000 -> ${p.status}; pay -> paid`);
        else set("S22", "fail", `pay 600000 -> ${p.status}; then pay -> ${p2.status} ${p2.body?.status}`);
      } else set("S22", "fail", `pay ${p.status} ${p.body?.status}; succeeded payments ${S(amts)}`);
      return;
    }
    const p1 = await pay(ctx.c1, ctx.o19, { amount: 600000 });
    const p2 = await pay(ctx.c1, ctx.o19, { amount: 540000 });
    if (p1.status >= 400 && p1.status < 500 && p2.status === 200 && p2.body.status === "paid" && p2.body.paidKopecks === 540000)
      set("S22", "pass", `pay 600000 -> ${p1.status}; pay 540000 -> paid`);
    else set("S22", "fail", `expected 4xx then paid; got ${p1.status}, then ${p2.status} ${p2.body?.status} paid ${p2.body?.paidKopecks}`);
  });

  // S23-S25
  await scenario("S23", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 1]]);
    ctx.o23 = o.body?.id;
    const p1 = await pay(ctx.c1, ctx.o23, { method: "card", amount: 40000 });
    const p2 = await pay(ctx.c1, ctx.o23, { method: "paypal", amount: 60000 });
    if (p1.status === 200 && p1.body.status === "new" && p1.body.paidKopecks === 40000 && p2.status === 200 && p2.body.status === "paid" && p2.body.paidKopecks === 100000)
      set("S23", "pass", "after card 40000 status new; after paypal 60000 status paid");
    else set("S23", "fail", `card 40000: ${p1.status} ${p1.body?.status} paid ${p1.body?.paidKopecks}; paypal 60000: ${p2.status} ${p2.body?.status} paid ${p2.body?.paidKopecks}`);
  });
  await scenario("S24", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 1]]);
    const p1 = await pay(ctx.c1, o.body?.id, { amount: 70000 });
    const p2 = await pay(ctx.c1, o.body?.id, { amount: 40000 });
    const g = await req("GET", `/orders/${o.body?.id}`, ctx.c1);
    if (p1.status === 200 && p2.status >= 400 && p2.status < 500 && g.body.paidKopecks === 70000 && g.body.status === "new")
      set("S24", "pass", `second payment ${p2.status}, paid stays 70000`);
    else set("S24", "fail", `pay 70000 ${p1.status}; pay 40000 ${p2.status}; paid ${g.body?.paidKopecks} status ${g.body?.status}`);
  });
  await scenario("S25", async () => {
    if (!ctx.o23) return set("S25", "blocked", "no order from S23");
    const c = await req("POST", `/orders/${ctx.o23}/cancel`, ctx.c1, { reason: "передумал" });
    const ps = await paymentsOf(ctx.adminA, ctx.o23);
    const refunds = ps.list.flatMap((x) => x.refunds || []).map((r) => `${r.method}:${r.amount_kopecks}`).sort();
    if (c.status === 200 && c.body.status === "cancelled" && JSON.stringify(refunds) === JSON.stringify(["card:40000", "paypal:60000"]))
      set("S25", "pass", "refunds card 40000 + paypal 60000");
    else set("S25", "fail", `cancel ${c.status} ${c.body?.status}; refunds ${S(refunds)}`);
  });

  // S26-S29
  await scenario("S26", async () => {
    if (!ctx.o8) return set("S26", "blocked", "no region A order");
    const lB = await req("GET", "/orders", ctx.managerB);
    const dB = await req("GET", `/orders/${ctx.o8}`, ctx.managerB);
    const dA = await req("GET", `/orders/${ctx.o8}`, ctx.managerA);
    const inB = Array.isArray(lB.body) && lB.body.some((x) => x.id === ctx.o8);
    if (lB.status === 200 && !inB && dB.status >= 400 && dB.status < 500 && dA.status === 200)
      set("S26", "pass", `managerB: not in list, GET ${dB.status}; managerA GET 200`);
    else set("S26", "fail", `managerB list ${lB.status} inList=${inB}, GET ${dB.status}; managerA GET ${dA.status}`);
  });
  await scenario("S27", async () => {
    const o = await makeOrder(ctx.c2, [[P.P2, 1]], { region: REGION_B });
    if (o.status !== 201) return set("S27", "blocked", `c2 order in region B: ${o.status}`);
    const c = await req("POST", `/orders/${o.body.id}/cancel`, ctx.adminA, { reason: "admin" });
    const g = await req("GET", `/orders/${o.body.id}`, ctx.c2);
    if (c.status >= 400 && c.status < 500 && g.body.status === "new") set("S27", "pass", `adminA cancel region B order -> ${c.status}, order still new`);
    else set("S27", "fail", `expected 4xx; adminA cancel ${c.status}, order status ${g.body?.status}`);
  });
  await scenario("S28", async () => {
    if (!ctx.o8) return set("S28", "blocked", "no region A paid order");
    const lB = await req("GET", `/payments?orderId=${ctx.o8}`, ctx.supportB);
    const allB = await req("GET", `/payments`, ctx.supportB);
    const lA = await req("GET", `/payments?orderId=${ctx.o8}`, ctx.supportA);
    const pid = lA.body?.[0]?.id;
    const dB = await req("GET", `/payments/${pid}`, ctx.supportB);
    const bSees = (Array.isArray(lB.body) && lB.body.length > 0) || (Array.isArray(allB.body) && allB.body.some((p) => p.order_id === ctx.o8));
    if (!bSees && lB.status < 500 && dB.status >= 400 && dB.status < 500 && lA.status === 200 && lA.body.length >= 1)
      set("S28", "pass", `supportB: list empty, GET payment ${dB.status}; supportA sees ${lA.body.length}`);
    else set("S28", "fail", `supportB list ${lB.status} ${S(lB.body)}, GET ${dB.status}; supportA ${lA.status} ${S(lA.body)}`);
  });
  await scenario("S29", async () => {
    const o = await makeOrder(ctx.c1, [[P.P2, 1]], { region: REGION_B });
    const g = await req("GET", `/orders/${o.body?.id}`, ctx.c1);
    const gA = ctx.o8 ? await req("GET", `/orders/${ctx.o8}`, ctx.c1) : { status: 0 };
    const l = await req("GET", "/orders", ctx.c1);
    const ids = (l.body || []).map((x) => x.id);
    if (o.status === 201 && g.status === 200 && gA.status === 200 && ids.includes(o.body.id) && ids.includes(ctx.o8))
      set("S29", "pass", "c1 sees own region B and region A orders (GET + list)");
    else set("S29", "fail", `order ${o.status}; GET B ${g.status}, GET A ${gA.status}; list ids ${S(ids)}`);
  });

  // S30-S34
  await scenario("S30", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 2], [P.P2, 4]]);
    const p = await pay(ctx.c1, o.body?.id);
    if (o.status !== 201 || o.body.total_kopecks !== 300000 || p.status !== 200) return set("S30", "blocked", `setup: order ${o.status} total ${o.body?.total_kopecks}, pay ${p.status}`);
    ctx.o30 = o.body;
    const it1 = o.body.items.find((i) => i.product_id === P.P1);
    const before = await stock(P.P1);
    const r = await req("POST", `/orders/${o.body.id}/refund`, ctx.managerA, { reason: "возврат", items: [{ itemId: it1.id, quantity: 1 }] });
    const after = await stock(P.P1);
    if (r.status === 201 && r.body.amountKopecks === 100000 && r.body.order.status === "paid" && after === before + 1)
      set("S30", "pass", `refund 100000, order still paid, P1 stock ${before}->${after}`);
    else set("S30", "fail", `expected refund 100000, status paid, stock +1; got ${r.status} amount ${r.body?.amountKopecks} status ${r.body?.order?.status} stock ${before}->${after}`);
  });
  await scenario("S31", async () => {
    const o = await makeOrder(ctx.c1, [[P.P4, 2]]);
    const p = await pay(ctx.c1, o.body?.id);
    if (o.body?.total_kopecks !== 540000 || p.status !== 200) return set("S31", "blocked", `setup: total ${o.body?.total_kopecks}, pay ${p.status}`);
    const r = await req("POST", `/orders/${o.body.id}/refund`, ctx.managerA, { reason: "возврат", items: [{ itemId: o.body.items[0].id, quantity: 1 }] });
    if (r.status === 201 && r.body.amountKopecks === 270000) set("S31", "pass", "refund 270000");
    else set("S31", "fail", `expected 270000; got ${r.status} ${r.body?.amountKopecks ?? S(r.body)}`);
  });
  await scenario("S32", async () => {
    if (!ctx.o30) return set("S32", "blocked", "no order from S30");
    const it2 = ctx.o30.items.find((i) => i.product_id === P.P2);
    const it1 = ctx.o30.items.find((i) => i.product_id === P.P1);
    const r = await req("POST", `/orders/${ctx.o30.id}/refund`, ctx.managerA, { reason: "возврат", items: [{ itemId: it2.id, quantity: 4 }] });
    const bad = await req("POST", `/orders/${ctx.o30.id}/refund`, ctx.managerA, { reason: "возврат", items: [{ itemId: it1.id, quantity: 2 }] });
    const g = await req("GET", `/orders/${ctx.o30.id}`, ctx.c1);
    if (r.status === 201 && r.body.amountKopecks === 100000 && g.body.refundedKopecks === 200000 && bad.status >= 400 && bad.status < 500)
      set("S32", "pass", `second refund 100000, total refunded 200000; excess refund ${bad.status}`);
    else set("S32", "fail", `refund 4xP2 ${r.status} ${r.body?.amountKopecks}; total refunded ${g.body?.refundedKopecks}; 2xP1 refund ${bad.status}`);
  });
  await scenario("S33", async () => {
    const o = await makeOrder(ctx.c1, [[P.P1, 1], [P.P2, 4]]);
    if (o.body?.total_kopecks !== 200000) return set("S33", "blocked", `order total ${o.body?.total_kopecks}`);
    ctx.o33 = o.body;
    const p1 = await pay(ctx.c1, o.body.id, { method: "card", amount: 50000 });
    const p2 = await pay(ctx.c1, o.body.id, { method: "paypal", amount: 150000 });
    if (p2.body?.status !== "paid") return set("S33", "blocked", `payments ${p1.status}, ${p2.status} ${p2.body?.status}`);
    const it1 = o.body.items.find((i) => i.product_id === P.P1);
    const r = await req("POST", `/orders/${o.body.id}/refund`, ctx.managerA, { reason: "возврат", items: [{ itemId: it1.id, quantity: 1 }] });
    const ps = await paymentsOf(ctx.adminA, o.body.id);
    const perPay = ps.list.map((x) => ({ method: x.method, paid: x.amount_kopecks, refunded: (x.refunds || []).reduce((s, y) => s + y.amount_kopecks, 0) }));
    const sum = perPay.reduce((s, x) => s + x.refunded, 0);
    const okEach = perPay.every((x) => x.refunded <= x.paid);
    if (r.status === 201 && r.body.amountKopecks === 100000 && sum === 100000 && okEach)
      set("S33", "pass", `refund 100000 split ${perPay.map((x) => `${x.method}:${x.refunded}/${x.paid}`).join(", ")}`);
    else set("S33", "fail", `refund ${r.status} ${r.body?.amountKopecks}; per payment ${S(perPay)}`);
  });
  await scenario("S34", async () => {
    const ord = ctx.o33 || ctx.o30;
    if (!ord) return set("S34", "blocked", "no paid order");
    const it = ord.items.find((i) => i.product_id === P.P2);
    const r = await req("POST", `/orders/${ord.id}/refund`, ctx.c1, { reason: "сам", items: [{ itemId: it.id, quantity: 1 }] });
    if (r.status >= 400 && r.status < 500) set("S34", "pass", `customer refund -> ${r.status}`);
    else set("S34", "fail", `expected 4xx; got ${r.status}`);
  });
}

try {
  await main();
} catch (e) {
  console.error("setup error", e);
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const scenarios = ids.map((id) => results.get(id) || (inScope(id) ? { id, status: "blocked", note: "not executed (setup failed)" } : { id, status: "not_in_scope", note: "" }));
const result = {
  run: RUN,
  step: STEP_S,
  commit: COMMIT,
  started: true,
  startup_fixes: [],
  startup_notes: process.env.STARTUP_NOTES || "",
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2));
writeFileSync(OUT.replace(/result\.json$/, "http-log.json"), JSON.stringify(log, null, 1));
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {});
console.log(counts);
