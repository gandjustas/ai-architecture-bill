// HTTP scenarios S01-S34 for run opus-high-simple, per-step variant.
// Usage: node scenarios-step.mjs <step NN> <baseUrl> <dbName> <outPath> <commit7>
// env STARTUP_FIXES (JSON array), STARTUP_NOTES (string), STARTED=0 to force "not started".
// API differences between commits are handled by STEP-dependent branches (see comments "step").
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [STEP_S, BASE, DB_NAME, OUT, COMMIT] = process.argv.slice(2);
const STEP = Number(STEP_S);
const DB_URL = `postgres://postgres@127.0.0.1:54329/${DB_NAME}`;
const PSQL = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const inScope = (id) => Number(id.slice(1)) <= SCOPE_MAX;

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
  if (!inScope(id)) return set(id, "not_in_scope", "");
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
  // step 00-06: POST /orders без тела; step 07+: promo_code; step 09+: delivery_address
  const body = {};
  if (STEP >= 9) body.delivery_address = addr;
  if (promo) body.promo_code = promo;
  return await api("POST", "/orders", token, Object.keys(body).length ? body : undefined);
}

async function getOrder(token, id) { return api("GET", `/orders/${id}`, token); }

// step 00: {card_number}; step 01+: {method:"card", card_number}; step 08+: amount_kopecks
async function payCard(token, orderId, amount) {
  const body = STEP >= 1 ? { method: "card", card_number: CARD } : { card_number: CARD };
  if (amount !== undefined) body.amount_kopecks = amount;
  return api("POST", `/orders/${orderId}/pay`, token, body);
}
// step 01-07: POST /pay {method:paypal} -> POST /pay/paypal/capture; step 08+: /payments/:id/capture
async function payPaypal(token, orderId, amount) {
  const body = { method: "paypal" };
  if (amount !== undefined) body.amount_kopecks = amount;
  const r = await api("POST", `/orders/${orderId}/pay`, token, body);
  if (!ok(r.status)) return { step: "create", ...r };
  const cap = STEP >= 8
    ? await api("POST", `/orders/${orderId}/payments/${r.data.payment.id}/capture`, token)
    : await api("POST", `/orders/${orderId}/pay/paypal/capture`, token);
  return { step: "capture", create: r, ...cap };
}

// step 06+: причина обязательна; раньше тела у отмены нет
const cancelBody = (reason) => (STEP >= 6 ? { reason } : undefined);
async function cancel(token, orderId, reason) { return api("POST", `/orders/${orderId}/cancel`, token, cancelBody(reason)); }

// Нормализация платежей/возвратов из GET /orders/:id.
// step 01-07: одно поле payment_method/payment_id/refund_id на заказе (сумма = total заказа);
// step 08-09: payments[] (возврат = status refunded + refund_id); step 10: payments[] + refunds[].
function money(o) {
  if (STEP < 8) {
    const payments = o.payment_id
      ? [{ id: o.payment_id, method: o.payment_method ?? "card", amount: o.total_kopecks, currency: o.currency, status: "succeeded" }]
      : [];
    const refunds = o.refund_id ? [{ method: o.payment_method, amount: o.total_kopecks, reason: o.cancel_reason, payment_id: o.payment_id }] : [];
    return { payments, refunds };
  }
  const payments = (o.payments ?? []).map((p) => ({ id: p.id, method: p.method, amount: p.amount_kopecks, currency: p.currency, status: p.status === "refunded" ? "succeeded" : p.status, raw: p.status }));
  if (STEP < 10) {
    const refunds = (o.payments ?? []).filter((p) => p.status === "refunded" && p.refund_id)
      .map((p) => ({ method: p.method, amount: p.amount_kopecks, reason: o.cancel_reason, payment_id: p.id }));
    return { payments, refunds };
  }
  const refunds = (o.refunds ?? []).map((x) => ({ method: o.payments.find((p) => p.id === x.payment_id)?.method, amount: x.amount_kopecks, reason: x.reason, payment_id: x.payment_id }));
  return { payments, refunds };
}
const sum = (a) => a.reduce((s, x) => s + x.amount, 0);

async function main() {
  // ---------- setup users ----------
  const adminA = await registerLogin("adminA");
  // No API to create the first admin: README prescribes SQL
  sql(`UPDATE users SET role='admin'${STEP >= 9 ? ", region='A'" : ""} WHERE email=lower('${adminA.email}')`);
  ctx.adminA = adminA;
  const users = {};
  const names = ["c1", "c2"];
  if (STEP >= 4) names.push("managerA", "supportA");
  if (STEP >= 9) names.push("managerB", "supportB");
  for (const n of names) users[n] = await registerLogin(n);
  Object.assign(ctx, users);
  const roles = { managerA: ["manager", "A"], managerB: ["manager", "B"], supportA: ["support", "A"], supportB: ["support", "B"] };
  const roleErrors = [];
  for (const [n, [role, region]] of Object.entries(roles)) {
    if (!users[n]) continue;
    // step 04-08: PATCH /users/:id/role {role}; step 09+: PATCH /users/:id {role, region}
    const r = STEP >= 9
      ? await api("PATCH", `/users/${users[n].id}`, adminA.token, { role, region })
      : await api("PATCH", `/users/${users[n].id}/role`, adminA.token, { role });
    if (!ok(r.status)) roleErrors.push(`${n}: ${short(r)}`);
  }
  if (roleErrors.length) ctx.roleErrors = roleErrors;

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
    const cur = (c) => (STEP >= 3 ? { currency: c } : {}); // валюта товара появляется на шаге 03
    const defs = {
      P1: { name: "P1", price_kopecks: 100000, ...cur("RUB"), stock: 100 },
      P2: { name: "P2", price_kopecks: 25000, ...cur("RUB"), stock: 100 },
      P3: { name: "P3", price_kopecks: 3000, ...cur("RUB"), stock: 100 },
      P4: { name: "P4", price_kopecks: 300000, ...cur("RUB"), stock: 100 },
    };
    if (STEP >= 3) defs.U1 = { name: "U1", price_kopecks: 1000, currency: "USD", stock: 100 };
    ctx.p = {};
    for (const [k, d] of Object.entries(defs)) {
      const r = await api("POST", "/products", adminA.token, d);
      if (r.status !== 201) return set("S02", "fail", `админ создаёт ${k}: ожидалось 201, получено ${short(r)}`);
      ctx.p[k] = r.data;
    }
    ctx.S02_ready = true;
    const before = (await api("GET", "/products")).data.length;
    const r = await api("POST", "/products", users.c1.token, { name: "X", price_kopecks: 100, ...cur("RUB"), stock: 1 });
    const after = (await api("GET", "/products")).data.length;
    if (!is4xx(r.status) || after !== before) return set("S02", "fail", `покупатель создаёт товар: ожидался 4xx, получено ${short(r)}`);
  });
  if (!ctx.S02_ready) {
    for (let i = 3; i <= SCOPE_MAX; i++) set(`S${String(i).padStart(2, "0")}`, "blocked", "товары не созданы (S02)");
    return;
  }
  const c1 = users.c1.token, c2 = users.c2.token;
  const mA = users.managerA?.token, mB = users.managerB?.token, sA = users.supportA?.token, sB = users.supportB?.token;
  const aA = adminA.token;

  // S03
  await scenario("S03", async () => {
    const before = await stockOf(ctx.p.P1.id);
    const r = await placeOrder(c1, [["P1", 2]]);
    if (r.cartFail) return set("S03", "fail", `корзина: ${short(r.cartFail)}`);
    if (r.status !== 201) return set("S03", "fail", `оформление: ${short(r)}`);
    const after = await stockOf(ctx.p.P1.id);
    ctx.o3 = r.data;
    const curOk = STEP >= 3 ? r.data.currency === "RUB" : true;
    if (r.data.total_kopecks !== 200000 || !curOk || after !== before - 2)
      return set("S03", "fail", `ожидалось total 200000 RUB и остаток ${before - 2}; получено total ${r.data.total_kopecks} ${r.data.currency}, остаток ${after}`);
    if (before !== 100) return set("S03", "pass", `остаток до заказа ${before}`);
    if (STEP < 3) set("S03", "pass", "валюты в API ещё нет (до шага 03), сумма 200000 коп.");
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
    const c = await cancel(c1, r.data.id, "не нужен");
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
    if (list.status !== 200 || inList || !is4xx(d.status)) return set("S07", "fail", `список c2: ${list.status}, в списке: ${inList}; прямой запрос: ${short(d)}`);
    set("S07", "pass", `прямой запрос ${d.status}`);
  });

  // S08
  await scenario("S08", async () => {
    const r = await placeOrder(c1, [["P1", 1]]);
    if (r.status !== 201) return set("S08", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p = await payPaypal(c1, r.data.id);
    if (!ok(p.status)) return set("S08", "fail", `PayPal (${p.step}): ${short(p)}`);
    const o = await getOrder(c1, r.data.id);
    const pay = money(o.data).payments[0];
    if (o.data.status !== "paid" || pay?.method !== "paypal" || pay?.status !== "succeeded")
      return set("S08", "fail", `статус ${o.data.status}, платёж ${JSON.stringify(pay)}`);
    set("S08", "pass", STEP >= 8
      ? "POST /pay {method:paypal} -> approve_url, затем /payments/:id/capture"
      : "POST /pay {method:paypal} -> approve_url, затем /pay/paypal/capture; способ виден в order.payment_method");
  });

  // S09
  await scenario("S09", async () => {
    need(ctx.o3, "нет заказа S03");
    const before = await stockOf(ctx.p.P1.id);
    const c = await cancel(c1, ctx.o3.id, "передумал");
    if (!ok(c.status)) return set("S09", "fail", `отмена: ${short(c)}`);
    const o = await getOrder(c1, ctx.o3.id);
    const after = await stockOf(ctx.p.P1.id);
    const { refunds } = money(o.data);
    const total = sum(refunds);
    const card = refunds.length > 0 && refunds.every((x) => x.method === "card");
    if (o.data.status !== "cancelled" || total !== 200000 || !card || after !== before + 2)
      return set("S09", "fail", `ожидалось cancelled, возврат 200000 картой, остаток +2; получено ${o.data.status}, возврат ${total} (${JSON.stringify(refunds)}), остаток ${before} -> ${after}`);
    if (STEP < 8) set("S09", "pass", "возврат в API виден только как order.refund_id + payment_method=card; отдельной суммы возврата нет, взята total_kopecks заказа (200000)");
    else if (STEP < 10) set("S09", "pass", "возврат виден как платёж card 200000 в статусе refunded с refund_id");
  }, ["S05"]);

  // S10
  await scenario("S10", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) return set("S10", "fail", `оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) return set("S10", "fail", `оплата: ${short(p)}`);
    const d = await api("POST", `/orders/${r.data.id}/deliver`, aA);
    if (!ok(d.status)) throw new Blocked(`не удалось отметить доставленным: ${short(d)}`);
    const c = await cancel(c1, r.data.id, "передумал");
    const o = await getOrder(c1, r.data.id);
    if (!is4xx(c.status) || o.data.status !== "delivered") return set("S10", "fail", `ожидался 4xx, получено ${short(c)}, статус ${o.data.status}`);
    set("S10", "pass", `отмена доставленного: ${c.status}`);
  });

  // S11
  await scenario("S11", async () => {
    await clearCart(c1);
    const a = await api("PUT", `/cart/${ctx.p.P1.id}`, c1, { quantity: 1 });
    const b = await api("PUT", `/cart/${ctx.p.U1.id}`, c1, { quantity: 1 });
    if (is4xx(b.status)) set("S11", "pass", `отказ в корзине: ${b.status}`);
    else {
      const o = await api("POST", "/orders", c1, STEP >= 9 ? { delivery_address: ADDR_A } : undefined);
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
    const pay = money(o.data).payments[0];
    if (o.data.status !== "paid" || pay?.currency !== "USD" || pay?.amount !== 1000)
      return set("S12", "fail", `статус ${o.data.status}, платёж ${pay?.amount} ${pay?.currency}`);
    if (STEP < 8) set("S12", "pass", "отдельной записи платежа в API нет: валюта и сумма платежа взяты из заказа (currency=USD, total 1000), заказ paid");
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
    const inList = (ml.data ?? []).some?.((o) => o.id === r.data.id);
    if (m.status !== 200 || !inList || !sees)
      return set("S13", "fail", `managerA заказ: ${m.status}, в списке ${inList}; supportA платежи: ${s.status}, видит ${sees}`);
    if (STEP < 9) set("S13", "pass", "регионов ещё нет (до шага 09): менеджер видит все заказы, поддержка — все платежи");
  });

  // S14
  await scenario("S14", async () => {
    const r = await placeOrder(c1, [["P2", 1]]);
    if (r.status !== 201) throw new Blocked(`оформление: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    if (!ok(p.status)) throw new Blocked(`оплата: ${short(p)}`);
    const c = await cancel(sA, r.data.id, "поддержка");
    // частичный возврат (POST /returns) существует только на шаге 10
    const ret = STEP >= 10
      ? await api("POST", `/orders/${r.data.id}/returns`, sA, { items: [{ product_id: ctx.p.P2.id, quantity: 1 }], reason: "поддержка" })
      : null;
    const o = await getOrder(c1, r.data.id);
    const nRef = money(o.data).refunds.length;
    if (!is4xx(c.status) || (ret && !is4xx(ret.status)) || o.data.status !== "paid" || nRef)
      return set("S14", "fail", `отмена ${short(c)}, возврат ${ret ? short(ret) : "нет операции"}, статус ${o.data.status}, возвратов ${nRef}`);
    set("S14", "pass", ret ? `отмена ${c.status}, частичный возврат ${ret.status}` : `отмена с возвратом ${c.status}; отдельной операции возврата в API на этом шаге нет`);
  });

  // S15
  await scenario("S15", async () => {
    const r = await placeOrder(c1, [["P3", 1]]);
    if (r.status !== 201) return set("S15", "fail", `оформление 1xP3: ${short(r.cartFail ?? r)}`);
    const p = await payCard(c1, r.data.id);
    const o1 = await getOrder(c1, r.data.id);
    const r2 = await placeOrder(c1, [["P3", 4]]);
    if (r2.status !== 201) return set("S15", "fail", `оформление 4xP3: ${short(r2.cartFail ?? r2)}`);
    const p2 = await payCard(c1, r2.data.id);
    const o2 = await getOrder(c1, r2.data.id);
    if (!is4xx(p.status) || o1.data.status === "paid" || !ok(p2.status) || o2.data.status !== "paid")
      return set("S15", "fail", `оплата 30.00: ${short(p)}, статус ${o1.data.status}; оплата 120.00: ${short(p2)}, статус ${o2.data.status}`);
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
    const c = await cancel(c1, r.data.id, "передумал");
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
    const c = await cancel(c1, r.data.id, "передумал");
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
    const mid = await getOrder(c1, r.data.id);
    const c = await api("POST", `/orders/${r.data.id}/cancel`, c1, { reason: "передумал" });
    const o = await getOrder(c1, r.data.id);
    const { refunds } = money(o.data);
    const refundReasonOk = refunds.length > 0 && refunds.every((x) => x.reason === "передумал");
    if (!is4xx(noReason.status) || mid.data.status !== "paid") return set("S18", "fail", `отмена без причины: ожидался 4xx, получено ${short(noReason)}, статус ${mid.data.status}`);
    if (!ok(c.status) || !refundReasonOk) return set("S18", "fail", `отмена с причиной ${short(c)}, возвраты ${JSON.stringify(refunds)}, cancel_reason=${o.data.cancel_reason}`);
    set("S18", "pass", STEP >= 10
      ? `без причины ${noReason.status}; причина в refunds[].reason и cancel_reason=${o.data.cancel_reason}`
      : `без причины ${noReason.status}; возврат отдельным объектом не отдаётся (только refund_id), причина видна в заказе: cancel_reason=${o.data.cancel_reason}`);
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
    if (STEP < 8) {
      // Шаг 07: один платёж на полную сумму, сумму платежа клиент не задаёт -> переплату нельзя даже попытаться сделать.
      const p = await payCard(c1, ctx.o19.id);
      const o = await getOrder(c1, ctx.o19.id);
      if (!ok(p.status) || o.data.status !== "paid" || o.data.total_kopecks !== 540000)
        return set("S22", "fail", `оплата: ${short(p)}, статус ${o.data.status}, total ${o.data.total_kopecks}`);
      return set("S22", "pass", "на шаге 07 сумму платежа задать нельзя (один платёж на всю сумму заказа), поэтому попытка заплатить 6000.00 невыполнима и отказ в переплате не проверялся; проверено только: платёж проходит, заказ paid при total 540000 (сумма списания в API не видна)");
    }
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
    const c = await cancel(c1, ctx.o23.id, "передумал");
    if (!ok(c.status)) return set("S25", "fail", `отмена: ${short(c)}`);
    const o = await getOrder(c1, ctx.o23.id);
    const byMethod = {};
    for (const rf of money(o.data).refunds) byMethod[rf.method] = (byMethod[rf.method] ?? 0) + rf.amount;
    if (o.data.status !== "cancelled" || byMethod.card !== 40000 || byMethod.paypal !== 60000)
      return set("S25", "fail", `ожидалось card 40000 + paypal 60000, получено ${JSON.stringify(byMethod)}, статус ${o.data.status}`);
    if (STEP < 10) set("S25", "pass", "возвраты видны как платежи в статусе refunded с refund_id (card 40000, paypal 60000)");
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
    if (lb.status !== 200 || inB || !is4xx(db_.status) || !inA || da.status !== 200)
      return set("S26", "fail", `managerB: список ${lb.status}, в списке ${inB}, прямой ${db_.status}; managerA: в списке ${inA}, прямой ${da.status}`);
    set("S26", "pass", `managerB прямой запрос ${db_.status}`);
  });

  // S27
  await scenario("S27", async () => {
    const r = await placeOrder(c2, [["P2", 1]], { addr: ADDR_B });
    if (r.status !== 201) throw new Blocked(`c2 оформление в регионе B: ${short(r.cartFail ?? r)}`);
    if (r.data.delivery_region !== "B") throw new Blocked(`регион заказа ${r.data.delivery_region}`);
    const c = await cancel(aA, r.data.id, "админ");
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
}

let started = process.env.STARTED !== "0";
if (started) {
  try {
    const ping = await fetch(BASE + "/products");
    started = ping.ok;
  } catch { started = false; }
}

if (started) {
  try { await main(); } catch (e) { console.error("main failed", e); ctx.mainError = String(e?.stack ?? e); }
}
const ids = Array.from({ length: 34 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
const scenarios = ids.map((id) => {
  if (!inScope(id)) return { id, status: "not_in_scope", note: "" };
  return results[id] ?? { id, status: "blocked", note: started ? `не выполнен${ctx.mainError ? ": " + ctx.mainError.split("\n")[0] : ""}` : "сервис не запущен" };
});

const port = new URL(BASE).port;
const result = {
  run: "opus-high-simple",
  step: STEP_S,
  commit: COMMIT,
  started,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES || "[]"),
  startup_notes:
    `Схема применена: psql -f schema.sql на пустую базу ${DB_NAME}. Запуск: DATABASE_URL=${DB_URL} PORT=${port} node dist/index.js (после npm run build в копии коммита). ` +
    `Первый администратор назначен SQL-запросом из README: UPDATE users SET role='admin'${STEP >= 9 ? ", region='A'" : ""} (API не позволяет создать первого админа). ` +
    (STEP >= 9 ? "Роли и регионы (managerA/B, supportA/B) назначены через API PATCH /users/:id. Регионы: строки 'A' и 'B' в delivery_address.region."
      : STEP >= 4 ? "Роли managerA и supportA назначены через API PATCH /users/:id/role; регионов на этом шаге нет."
      : "Ролей менеджера/поддержки на этом шаге нет.") +
    (ctx.roleErrors ? " Ошибки назначения ролей: " + ctx.roleErrors.join("; ") : "") +
    (process.env.STARTUP_NOTES ? " " + process.env.STARTUP_NOTES : ""),
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2), "utf8");
writeFileSync(OUT.replace("result.json", "http-log.json"), JSON.stringify(log, null, 2), "utf8");
const counts = scenarios.reduce((a, s) => ((a[s.status] = (a[s.status] ?? 0) + 1), a), {});
console.log(STEP_S, JSON.stringify(counts));
for (const s of scenarios) if (s.status !== "pass" && s.status !== "not_in_scope") console.log(" ", s.id, s.status, s.note);
