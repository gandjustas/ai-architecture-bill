// HTTP scenarios S01-S34 for run opus-high-simple.
// Usage: node scenarios.mjs  (service on http://127.0.0.1:4104, DB opus_high_simple with schema.sql applied)
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BASE = "http://127.0.0.1:4104";
const DB_URL = "postgres://postgres@127.0.0.1:54329/opus_high_simple";
const PSQL = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "result.json");

const RUN = Date.now().toString(36);
const PASSWORD = "Passw0rd!123";
const CARD = "4111111111111111";
const ADDR_A = { region: "A", city: "Город A", street: "ул. Первая, 1" };
const ADDR_B = { region: "B", city: "Город B", street: "ул. Вторая, 2" };

const results = {};
const ctx = {};
const log = [];

function set(id, status, note = "") {
  results[id] = { id, status, note };
}

async function api(method, url, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  log.push({ method, url, status: res.status, body, data });
  return { status: res.status, data };
}

const is4xx = (s) => s >= 400 && s < 500;
const ok = (s) => s >= 200 && s < 300;
const short = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`;

class Blocked extends Error {}
function need(cond, msg) { if (!cond) throw new Blocked(msg); }

async function scenario(id, fn, deps = []) {
  for (const d of deps) {
    if (!results[d] || results[d].status !== "pass") {
      if (!ctx[`${d}_ready`]) {
        set(id, "blocked", `зависит от ${d}, который не выполнен (${results[d]?.status ?? "нет"})`);
        return;
      }
    }
  }
  try {
    await fn();
    if (!results[id]) set(id, "pass");
  } catch (e) {
    if (e instanceof Blocked) set(id, "blocked", e.message);
    else set(id, "fail", "исключение скрипта/ответа: " + (e?.message ?? String(e)));
  }
}

function sql(query) {
  return execFileSync(PSQL, [DB_URL, "-v", "ON_ERROR_STOP=1", "-tAc", query], { encoding: "utf8" }).trim();
}

async function registerLogin(name) {
  const email = `${name}-${RUN}@example.com`;
  const r = await api("POST", "/register", null, { email, password: PASSWORD });
  const l = await api("POST", "/login", null, { email, password: PASSWORD });
  return { email, reg: r, login: l, id: r.data?.id, token: l.data?.token };
}

async function product(id) {
  const r = await api("GET", "/products");
  return r.data.find((p) => p.id === id);
}
async function stockOf(id) { return (await product(id))?.stock; }

async function clearCart(token) {
  const c = await api("GET", "/cart", token);
  for (const i of c.data?.items ?? []) await api("DELETE", `/cart/${i.product_id}`, token);
}

// items: [[productKey, qty]]
async function placeOrder(token, items, { addr = ADDR_A, promo } = {}) {
  await clearCart(token);
  for (const [key, qty] of items) {
    const r = await api("PUT", `/cart/${ctx.p[key].id}`, token, { quantity: qty });
    if (!ok(r.status)) return { cartFail: r };
  }
  const body = { delivery_address: addr };
  if (promo) body.promo_code = promo;
  return await api("POST", "/orders", token, body);
}

async function getOrder(token, id) { return api("GET", `/orders/${id}`, token); }

async function payCard(token, orderId, amount) {
  const body = { method: "card", card_number: CARD };
  if (amount !== undefined) body.amount_kopecks = amount;
  return api("POST", `/orders/${orderId}/pay`, token, body);
}
async function payPaypal(token, orderId, amount) {
  const body = { method: "paypal" };
  if (amount !== undefined) body.amount_kopecks = amount;
  const r = await api("POST", `/orders/${orderId}/pay`, token, body);
  if (!ok(r.status)) return { step: "create", ...r };
  const cap = await api("POST", `/orders/${orderId}/payments/${r.data.payment.id}/capture`, token);
  return { step: "capture", create: r, ...cap };
}

async function main() {
  // ---------- setup users ----------
  const adminA = await registerLogin("adminA");
  // No API to create the first admin: README prescribes SQL
  sql(`UPDATE users SET role='admin', region='A' WHERE email=lower('${adminA.email}')`);
  ctx.adminA = adminA;
  const users = {};
  for (const n of ["managerA", "managerB", "supportA", "supportB", "c1", "c2"]) users[n] = await registerLogin(n);
  Object.assign(ctx, users);
  const roles = { managerA: ["manager", "A"], managerB: ["manager", "B"], supportA: ["support", "A"], supportB: ["support", "B"] };
  const roleErrors = [];
  for (const [n, [role, region]] of Object.entries(roles)) {
    const r = await api("PATCH", `/users/${users[n].id}`, adminA.token, { role, region });
    if (!ok(r.status)) roleErrors.push(`${n}: ${short(r)}`);
  }

  // S01
  await scenario("S01", async () => {
    const c1 = users.c1;
    if (c1.reg.status !== 201) return set("S01", "fail", `регистрация: ожидалось 201, получено ${short(c1.reg)}`);
    if (!c1.token) return set("S01", "fail", `вход: токена нет, ${short(c1.login)}`);
    const me = await api("GET", "/me", c1.token);
    if (me.status !== 200 || me.data.email !== c1.email) return set("S01", "fail", `/me: ${short(me)}`);
  });

  // S02
  await scenario("S02", async () => {
    need(roleErrors.length === 0 || true, "");
    const defs = {
      P1: { name: "P1", price_kopecks: 100000, currency: "RUB", stock: 100 },
      P2: { name: "P2", price_kopecks: 25000, currency: "RUB", stock: 100 },
      P3: { name: "P3", price_kopecks: 3000, currency: "RUB", stock: 100 },
      P4: { name: "P4", price_kopecks: 300000, currency: "RUB", stock: 100 },
      U1: { name: "U1", price_kopecks: 1000, currency: "USD", stock: 100 },
    };
    ctx.p = {};
    for (const [k, d] of Object.entries(defs)) {
      const r = await api("POST", "/products", adminA.token, d);
      if (r.status !== 201) return set("S02", "fail", `админ создаёт ${k}: ожидалось 201, получено ${short(r)}`);
      ctx.p[k] = r.data;
    }
    ctx.S02_ready = true;
    const before = (await api("GET", "/products")).data.length;
    const r = await api("POST", "/products", users.c1.token, { name: "X", price_kopecks: 100, currency: "RUB", stock: 1 });
    const after = (await api("GET", "/products")).data.length;
    if (!is4xx(r.status) || after !== before) return set("S02", "fail", `покупатель создаёт товар: ожидался 4xx, получено ${short(r)}`);
  });
  if (!ctx.S02_ready) {
    for (let i = 3; i <= 34; i++) set(`S${String(i).padStart(2, "0")}`, "blocked", "товары не созданы (S02)");
    return;
  }
  const c1 = users.c1.token, c2 = users.c2.token;
  const mA = users.managerA.token, mB = users.managerB.token, sA = users.supportA.token, sB = users.supportB.token;
  const aA = adminA.token;

  // S03
  await scenario("S03", async () => {
    const before = await stockOf(ctx.p.P1.id);
    const r = await placeOrder(c1, [["P1", 2]]);
    if (r.cartFail) return set("S03", "fail", `корзина: ${short(r.cartFail)}`);
    if (r.status !== 201) return set("S03", "fail", `оформление: ${short(r)}`);
    const after = await stockOf(ctx.p.P1.id);
    ctx.o3 = r.data;
    if (r.data.total_kopecks !== 200000 || r.data.currency !== "RUB" || after !== before - 2)
      return set("S03", "fail", `ожидалось total 200000 RUB и остаток ${before - 2}; получено total ${r.data.total_kopecks} ${r.data.currency}, остаток ${after}`);
    if (before !== 100) return set("S03", "pass", `остаток до заказа ${before}`);
  });

  // S04
  await scenario("S04", async () => {
    const before = await stockOf(ctx.p.P2.id);
    const r = await placeOrder(c1, [["P2", before + 1]]);
    const after = await stockOf(ctx.p.P2.id);
    await clearCart(c1);
    const st = r.cartFail ?? r;
    if (!is4xx(st.status)) return set("S04", "fail", `ожидался 4xx, получено ${short(st)}`);
    if (after !== before) return set("S04", "fail", `остаток изменился: ${before} -> ${after}`);
    set("S04", "pass", `отказ ${st.status} ${r.cartFail ? "в корзине" : "при оформлении"}`);
  });

  // S05
  await scenario("S05", async () => {
    need(ctx.o3, "нет заказа из S03");
    const r = await payCard(c1, ctx.o3.id);
    if (!ok(r.status)) return set("S05", "fail", `оплата: ${short(r)}`);
    const o = await getOrder(c1, ctx.o3.id);
    if (o.data.status !== "paid") return set("S05", "fail", `статус после оплаты ${o.data.status}`);
    ctx.S05_ready = true;
  });

  // S06
  await scenario("S06", async () => {
    const before = await stockOf(ctx.p.P2.id);
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) return set("S06", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const mid = await stockOf(ctx.p.P2.id);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "не нужен" });
    if (!ok(c.status)) return set("S06", "fail", `отмена: ${short(c)}`);
    const o = await getOrder(c1, r.data.id);
    const after = await stockOf(ctx.p.P2.id);
    if (o.data.status !== "cancelled" || after !== before || mid !== before - 1)
      return set("S06", "fail", `статус ${o.data.status}, остаток ${before} -> ${mid} -> ${after}`);
  });

  // S07
  await scenario("S07", async () => {
    need(ctx.o3, "нет заказа c1");
    const list = await api("GET", "/orders", c2);
    const d = await getOrder(c2, ctx.o3.id);
    const inList = (list.data ?? []).some((o) => o.id === ctx.o3.id);
    if (inList || !is4xx(d.status)) return set("S07", "fail", `в списке c2: ${inList}; прямой запрос: ${short(d)}`);
    set("S07", "pass", `прямой запрос ${d.status}`);
  });

  // S08
  await scenario("S08", async () => {
    const r = await placeOrder(c1, [["P1", 1]]);
    if (r.status !== 201) return set("S08", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p = await payPaypal(c1, r.data.id);
    if (!ok(p.status)) return set("S08", "fail", `PayPal (${p.step}): ${short(p)}`);
    const o = await getOrder(c1, r.data.id);
    const pay = o.data.payments?.[0];
    if (o.data.status !== "paid" || pay?.method !== "paypal" || pay?.status !== "succeeded")
      return set("S08", "fail", `статус ${o.data.status}, платёж ${JSON.stringify(pay)}`);
    set("S08", "pass", "POST /pay {method:paypal} -> approve_url, затем capture");
  });

  // S09
  await scenario("S09", async () => {
    need(ctx.o3, "нет заказа S03");
    const before = await stockOf(ctx.p.P1.id);
    const c = await api("POST", `/orders/${ctx.o3.id}/cancel`, c1, { reason: "передумал" });
    if (!ok(c.status)) return set("S09", "fail", `отмена: ${short(c)}`);
    const o = await getOrder(c1, ctx.o3.id);
    const after = await stockOf(ctx.p.P1.id);
    const refunds = o.data.refunds ?? [];
    const sum = refunds.reduce((s, x) => s + x.amount_kopecks, 0);
    const card = refunds.every((x) => o.data.payments.find((p) => p.id === x.payment_id)?.method === "card");
    if (o.data.status !== "cancelled" || sum !== 200000 || !card || after !== before + 2)
      return set("S09", "fail", `ожидалось cancelled, возврат 200000 картой, остаток +2; получено ${o.data.status}, возврат ${sum} (${JSON.stringify(refunds)}), остаток ${before} -> ${after}`);
  }, ["S05"]);

  // S10
  await scenario("S10", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) return set("S10", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) return set("S10", "fail", `оплата: ${short(p)}`);
    const d = await api("POST", `/orders/${r.data.id}/deliver`, aA);
    if (!ok(d.status)) throw new Blocked(`не удалось отметить доставленным: ${short(d)}`);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "передумал" });
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(c.status) || o.data.status !== "delivered") return set("S10", "fail", `ожидался 4xx, получено ${short(c)}, статус ${o.data.status}`);
    set("S10", "pass", `отмена доставленного: ${c.status}`);
  });

  // S11
  await scenario("S11", async () => {
    await clearCart(c1);
    const a = await api("PUT", `/cart/${ctx.p.P1.id}`, c1, { quantity: 1 });
    const b = await api("PUT", `/cart/${ctx.p.U1.id}`, c1, { quantity: 1 });
    let res;
    if (is4xx(b.status)) res = set("S11", "pass", `отказ в корзине: ${b.status}`);
    else {
      const o = await api("POST", "/orders", c1, { delivery_address: ADDR_A });
      if (is4xx(o.status)) set("S11", "pass", `отказ при оформлении: ${o.status}`);
      else set("S11", "fail", `корзина ${a.status}/${b.status}, оформление ${short(o)}`);
    }
    await clearCart(c1);
  });

  // S12
  await scenario("S12", async () => {
    const r = await placeOrder(c1, [["U1", 1]]);
    if (r.status !== 201) return set("S12", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    if (r.data.currency !== "USD" || r.data.total_kopecks !== 1000) return set("S12", "fail", `заказ ${r.data.total_kopecks} ${r.data.currency}, ожидалось 1000 USD`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) return set("S12", "fail", `оплата: ${short(p)}`);
    const o = await getOrder(c1, r.data.id);
    const pay = o.data.payments[0];
    if (o.data.status !== "paid" || pay.currency !== "USD" || pay.amount_kopecks !== 1000)
      return set("S12", "fail", `статус ${o.data.status}, платёж ${pay.amount_kopecks} ${pay.currency}`);
  });

  // S13
  await scenario("S13", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    ctx.o13 = r.data;
    const m = await getOrder(mA, r.data.id);
    const ml = await api("GET", "/orders", mA);
    const s = await api("GET", "/payments", sA);
    const sees = s.status === 200 && (s.data ?? []).some((x) => x.order_id === r.data.id);
    const inList = (ml.data ?? []).some((o) => o.id === r.data.id);
    if (m.status !== 200 || !inList || !sees)
      return set("S13", "fail", `managerA заказ: ${m.status}, в списке ${inList}; supportA платежи: ${s.status}, видит ${sees}`);
  });

  // S14
  await scenario("S14", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, sA, { reason: "поддержка" });
    const ret = await api("POST", `/orders/${r.data.id}/returns`, sA, { items: [{ product_id: ctx.p.P2.id, quantity: 1 }], reason: "поддержка" });
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(c.status) || !is4xx(ret.status) || o.data.status !== "paid" || o.data.refunds.length)
      return set("S14", "fail", `отмена ${short(c)}, возврат ${short(ret)}, статус ${o.data.status}, возвратов ${o.data.refunds.length}`);
    set("S14", "pass", `отмена ${c.status}, частичный возврат ${ret.status}`);
  });

  // S15
  await scenario("S15", async () => {
    const r = await placeOrder(c1, [["P3", 1]]);
    if (r.status !== 201) return set("S15", "fail", `оформление 1xP3: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    const r2 = await placeOrder(c1, [["P3", 4]]);
    if (r2.status !== 201) return set("S15", "fail", `оформление 4xP3: ${short(r2.cartFail ?? r2)}`);
    const p2 = await payCard(c1, r2.data.id);
    const o2 = await getOrder(c1, r2.data.id);
    if (!is4xx(p.status) || !ok(p2.status) || o2.data.status !== "paid")
      return set("S15", "fail", `оплата 30.00: ${short(p)}; оплата 120.00: ${short(p2)}, статус ${o2.data.status}`);
    set("S15", "pass", `30.00 -> ${p.status}`);
  });

  // S16
  await scenario("S16", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    const a = await api("POST", `/orders/${r.data.id}/start-assembly`, mA);
    if (!ok(a.status)) throw new Blocked(`начало сборки: ${short(a)}`);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "передумал" });
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(c.status) || o.data.status !== "paid") return set("S16", "fail", `ожидался 4xx, получено ${short(c)}`);
    set("S16", "pass", `${c.status}`);
  });

  // S17
  await scenario("S17", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const a = await api("POST", `/orders/${r.data.id}/start-assembly`, mA);
    if (!ok(a.status)) throw new Blocked(`начало сборки: ${short(a)}`);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "передумал" });
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(c.status) || o.data.status !== "pending") return set("S17", "fail", `ожидался 4xx, получено ${short(c)}`);
    set("S17", "pass", `${c.status}`);
  });

  // S18
  await scenario("S18", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    const noReason = await api("POST", `/orders/${r.data.id}/cancel`, c1, {});
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "передумал" });
    const o = await getOrder(c1, r.data.id);
    const refundReasonOk = (o.data.refunds ?? []).length > 0 && o.data.refunds.every((x) => x.reason === "передумал");
    if (!is4xx(noReason.status)) return set("S18", "fail", `отмена без причины: ожидался 4xx, получено ${short(noReason)}`);
    if (!ok(c.status) || !refundReasonOk) return set("S18", "fail", `отмена с причиной ${short(c)}, возвраты ${JSON.stringify(o.data.refunds)}`);
    set("S18", "pass", `без причины ${noReason.status}; причина в refunds[].reason и cancel_reason=${o.data.cancel_reason}`);
  });

  // S19
  await scenario("S19", async () => {
    const r = await placeOrder(c1, [["P4", 2]]);
    if (r.status !== 201) return set("S19", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    ctx.o19 = r.data;
    if (r.data.total_kopecks !== 540000 || r.data.discount_kopecks !== 60000)
      return set("S19", "fail", `ожидалось 540000 (скидка 60000), получено total ${r.data.total_kopecks}, скидка ${r.data.discount_kopecks}`);
    ctx.S19_ready = true;
  });

  // S20
  await scenario("S20", async () => {
    const r = await placeOrder(c1, [["P1", 1]], { promo: "SALE20" });
    if (r.status !== 201) return set("S20", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    if (r.data.total_kopecks !== 80000) return set("S20", "fail", `ожидалось 80000, получено ${r.data.total_kopecks}`);
  });

  // S21
  await scenario("S21", async () => {
    const r = await placeOrder(c1, [["P4", 2]], { promo: "SALE20" });
    if (r.status !== 201) return set("S21", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    if (r.data.total_kopecks !== 480000) return set("S21", "fail", `ожидалось 480000, получено ${r.data.total_kopecks}`);
  });

  // S22
  await scenario("S22", async () => {
    need(ctx.o19, "нет заказа S19");
    const over = await payCard(c1, ctx.o19.id, 600000);
    const o1 = await getOrder(c1, ctx.o19.id);
    if (!is4xx(over.status) || o1.data.payments.length) return set("S22", "fail", `переплата 600000: ожидался 4xx, получено ${short(over)}`);
    const p = await payCard(c1, ctx.o19.id, 540000);
    const o = await getOrder(c1, ctx.o19.id);
    if (!ok(p.status) || o.data.status !== "paid") return set("S22", "fail", `оплата 540000: ${short(p)}, статус ${o.data.status}`);
    set("S22", "pass", `переплата -> ${over.status}`);
  }, ["S19"]);

  // S23
  await scenario("S23", async () => {
    const r = await placeOrder(c1, [["P1", 1]]);
    if (r.status !== 201) return set("S23", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    ctx.o23 = r.data;
    const p1 = await payCard(c1, r.data.id, 40000);
    const s1 = (await getOrder(c1, r.data.id)).data.status;
    if (!ok(p1.status) || s1 === "paid") return set("S23", "fail", `карта 40000: ${short(p1)}, статус ${s1}`);
    const p2 = await payPaypal(c1, r.data.id, 60000);
    const s2 = (await getOrder(c1, r.data.id)).data.status;
    if (!ok(p2.status) || s2 !== "paid") return set("S23", "fail", `PayPal 60000 (${p2.step}): ${short(p2)}, статус ${s2}`);
    ctx.S23_ready = true;
  });

  // S24
  await scenario("S24", async () => {
    const r = await placeOrder(c1, [["P1", 1]]);
    if (r.status !== 201) return set("S24", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p1 = await payCard(c1, r.data.id, 70000);
    if (!ok(p1.status)) return set("S24", "fail", `платёж 70000: ${short(p1)}`);
    const p2 = await payCard(c1, r.data.id, 40000);
    const o = await getOrder(c1, r.data.id);
    const paid = o.data.payments.filter((x) => x.status === "succeeded").reduce((s, x) => s + x.amount_kopecks, 0);
    if (!is4xx(p2.status) || paid !== 70000) return set("S24", "fail", `платёж 40000: ожидался 4xx, получено ${short(p2)}; оплачено ${paid}`);
    set("S24", "pass", `переплата -> ${p2.status}`);
  });

  // S25
  await scenario("S25", async () => {
    need(ctx.o23, "нет заказа S23");
    const c = await api("POST", `/orders/${ctx.o23.id}/cancel`, c1, { reason: "передумал" });
    if (!ok(c.status)) return set("S25", "fail", `отмена: ${short(c)}`);
    const o = await getOrder(c1, ctx.o23.id);
    const byMethod = {};
    for (const rf of o.data.refunds) {
      const m = o.data.payments.find((p) => p.id === rf.payment_id).method;
      byMethod[m] = (byMethod[m] ?? 0) + rf.amount_kopecks;
    }
    if (o.data.status !== "cancelled" || byMethod.card !== 40000 || byMethod.paypal !== 60000)
      return set("S25", "fail", `ожидалось card 40000 + paypal 60000, получено ${JSON.stringify(byMethod)}, статус ${o.data.status}`);
  }, ["S23"]);

  // S26
  await scenario("S26", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const id = r.data.id;
    const lb = await api("GET", "/orders", mB);
    const db_ = await getOrder(mB, id);
    const la = await api("GET", "/orders", mA);
    const da = await getOrder(mA, id);
    const inB = (lb.data ?? []).some((o) => o.id === id);
    const inA = (la.data ?? []).some((o) => o.id === id);
    if (inB || !is4xx(db_.status) || !inA || da.status !== 200)
      return set("S26", "fail", `managerB: в списке ${inB}, прямой ${db_.status}; managerA: в списке ${inA}, прямой ${da.status}`);
    set("S26", "pass", `managerB прямой запрос ${db_.status}`);
  });

  // S27
  await scenario("S27", async () => {
    const r = await placeOrder(c2, [["P2", 1]], { addr: ADDR_B });
    if (r.status !== 201) throw new Blocked(`c2 оформление в регионе B: ${short(r.cartFail ?? r)}`);
    if (r.data.delivery_region !== "B") throw new Blocked(`регион заказа ${r.data.delivery_region}`);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, aA, { reason: "админ" });
    const o = await getOrder(c2, r.data.id);
    if (!is4xx(c.status) || o.data.status === "cancelled") return set("S27", "fail", `ожидался 4xx, получено ${short(c)}, статус ${o.data.status}`);
    set("S27", "pass", `${c.status}`);
  });

  // S28
  await scenario("S28", async () => {
    need(ctx.o13, "нет оплаченного заказа региона A (S13)");
    const sb = await api("GET", "/payments", sB);
    const sa = await api("GET", "/payments", sA);
    const bSees = (sb.data ?? []).some?.((x) => x.order_id === ctx.o13.id);
    const aSees = (sa.data ?? []).some?.((x) => x.order_id === ctx.o13.id);
    if (!(is4xx(sb.status) || (sb.status === 200 && !bSees)) || sa.status !== 200 || !aSees)
      return set("S28", "fail", `supportB: ${sb.status}, видит ${bSees}; supportA: ${sa.status}, видит ${aSees}`);
  });

  // S29
  await scenario("S29", async () => {
    const r = await placeOrder(c1, [["P2", 1]], { addr: ADDR_B });
    if (r.status !== 201) return set("S29", "fail", `оформление в регионе B: ${short(r.cartFail ?? r)}`);
    const l = await api("GET", "/orders", c1);
    const d = await getOrder(c1, r.data.id);
    const inList = (l.data ?? []).some((o) => o.id === r.data.id);
    if (!inList || d.status !== 200) return set("S29", "fail", `в списке ${inList}, прямой ${d.status}`);
  });

  // S30
  await scenario("S30", async () => {
    const r = await placeOrder(c1, [["P1", 2], ["P2", 4]]);
    if (r.status !== 201) return set("S30", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    if (r.data.total_kopecks !== 300000) return set("S30", "fail", `сумма ${r.data.total_kopecks}, ожидалось 300000`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    ctx.o30 = r.data;
    const before = await stockOf(ctx.p.P1.id);
    const ret = await api("POST", `/orders/${r.data.id}/returns`, mA, { items: [{ product_id: ctx.p.P1.id, quantity: 1 }], reason: "брак" });
    const after = await stockOf(ctx.p.P1.id);
    const o = await getOrder(c1, r.data.id);
    if (!ok(ret.status) || ret.data.amount_kopecks !== 100000 || o.data.status === "cancelled" || after !== before + 1)
      return set("S30", "fail", `возврат ${short(ret)}, статус ${o.data.status}, остаток P1 ${before} -> ${after}`);
    const refunded = o.data.refunds.reduce((s, x) => s + x.amount_kopecks, 0);
    if (refunded !== 100000) return set("S30", "fail", `возвращено провайдером ${refunded}, ожидалось 100000`);
    ctx.S30_ready = true;
  });

  // S31
  await scenario("S31", async () => {
    const r = await placeOrder(c1, [["P4", 2]]);
    if (r.status !== 201) return set("S31", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status) || p.data.paid_kopecks !== 540000) return set("S31", "fail", `оплата: ${short(p)}`);
    const ret = await api("POST", `/orders/${r.data.id}/returns`, mA, { items: [{ product_id: ctx.p.P4.id, quantity: 1 }], reason: "брак" });
    if (!ok(ret.status) || ret.data.amount_kopecks !== 270000)
      return set("S31", "fail", `ожидался возврат 270000, получено ${short(ret)}`);
  });

  // S32
  await scenario("S32", async () => {
    need(ctx.o30, "нет заказа S30");
    const ret = await api("POST", `/orders/${ctx.o30.id}/returns`, mA, { items: [{ product_id: ctx.p.P2.id, quantity: 4 }], reason: "брак" });
    const o = await getOrder(c1, ctx.o30.id);
    const total = o.data.refunds.reduce((s, x) => s + x.amount_kopecks, 0);
    if (!ok(ret.status) || ret.data.amount_kopecks !== 100000 || total !== 200000)
      return set("S32", "fail", `второй возврат: ${short(ret)}, всего возвращено ${total}`);
    const over = await api("POST", `/orders/${ctx.o30.id}/returns`, mA, { items: [{ product_id: ctx.p.P1.id, quantity: 2 }], reason: "брак" });
    const o2 = await getOrder(c1, ctx.o30.id);
    const total2 = o2.data.refunds.reduce((s, x) => s + x.amount_kopecks, 0);
    if (!is4xx(over.status) || total2 !== 200000) return set("S32", "fail", `возврат 2xP1 сверх купленного: ожидался 4xx, получено ${short(over)}; всего ${total2}`);
    set("S32", "pass", `сверх купленного -> ${over.status}`);
  }, ["S30"]);

  // S33
  await scenario("S33", async () => {
    const r = await placeOrder(c1, [["P1", 1], ["P2", 4]]);
    if (r.status !== 201) return set("S33", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    if (r.data.total_kopecks !== 200000) return set("S33", "fail", `сумма ${r.data.total_kopecks}, ожидалось 200000`);
    const p1 = await payCard(c1, r.data.id, 50000);
    const p2 = await payPaypal(c1, r.data.id, 150000);
    const o0 = await getOrder(c1, r.data.id);
    if (!ok(p1.status) || !ok(p2.status) || o0.data.status !== "paid") throw new Blocked(`оплата двумя платежами: ${short(p1)} / ${short(p2)}`);
    const ret = await api("POST", `/orders/${r.data.id}/returns`, mA, { items: [{ product_id: ctx.p.P1.id, quantity: 1 }], reason: "брак" });
    const o = await getOrder(c1, r.data.id);
    const total = o.data.refunds.reduce((s, x) => s + x.amount_kopecks, 0);
    const perPay = o.data.payments.map((p) => ({ method: p.method, paid: p.amount_kopecks, refunded: o.data.refunds.filter((x) => x.payment_id === p.id).reduce((s, x) => s + x.amount_kopecks, 0) }));
    const overPay = perPay.some((p) => p.refunded > p.paid);
    if (!ok(ret.status) || total !== 100000 || overPay)
      return set("S33", "fail", `возврат ${short(ret)}, всего ${total}, по платежам ${JSON.stringify(perPay)}`);
    set("S33", "pass", `распределение: ${perPay.map((p) => `${p.method} ${p.refunded}/${p.paid}`).join(", ")}`);
  });

  // S34
  await scenario("S34", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    const ret = await api("POST", `/orders/${r.data.id}/returns`, c1, { items: [{ product_id: ctx.p.P2.id, quantity: 1 }], reason: "хочу" });
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(ret.status) || o.data.refunds.length) return set("S34", "fail", `ожидался 4xx, получено ${short(ret)}`);
    set("S34", "pass", `${ret.status}`);
  });

  if (roleErrors.length) ctx.roleErrors = roleErrors;
}

let started = true;
try {
  const ping = await fetch(BASE + "/products");
  started = ping.ok;
} catch { started = false; }

if (started) {
  try { await main(); } catch (e) { console.error("main failed", e); ctx.mainError = String(e?.stack ?? e); }
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const scenarios = ids.map((id) => results[id] ?? { id, status: "blocked", note: started ? `не выполнен${ctx.mainError ? ": " + ctx.mainError.split("\n")[0] : ""}` : "сервис не запущен" });

const result = {
  run: "opus-high-simple",
  started,
  startup_fixes: [],
  startup_notes:
    "Схема применена: psql -f schema.sql на пустую базу. Запуск: DATABASE_URL=postgres://postgres@127.0.0.1:54329/opus_high_simple PORT=4104 node dist/index.js. " +
    "Первый администратор (adminA) назначен SQL-запросом из README: UPDATE users SET role='admin', region='A' (API не позволяет создать первого админа). " +
    "Остальные роли и регионы (managerA/B, supportA/B) назначены через API PATCH /users/:id администратором. Регионы: строки 'A' и 'B' в delivery_address.region." +
    (ctx.roleErrors ? " Ошибки назначения ролей: " + ctx.roleErrors.join("; ") : ""),
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2), "utf8");
writeFileSync(OUT.replace("result.json", "http-log.json"), JSON.stringify(log, null, 2), "utf8");
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(JSON.stringify(counts));
for (const s of scenarios) if (s.status !== "pass") console.log(s.id, s.status, s.note);
