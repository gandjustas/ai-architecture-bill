// HTTP-сценарии S01-S34 для прогона sonnet-high-simple.
// Запуск: node scenarios.mjs (сервис должен работать на чистой базе, админ создан из ADMIN_* при старте).
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE_URL || "http://127.0.0.1:4110";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin-a@test.local";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin-a-pass";
const REGION_A = process.env.ADMIN_REGION || "RegionA";
const REGION_B = "RegionB";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "result.json");

const results = new Map();
const log = [];
function record(id, status, note = "") {
  results.set(id, { id, status, note });
  console.log(`${id} ${status}${note ? " - " + note : ""}`);
}

async function api(method, path, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  log.push({ method, path, status: res.status, body, data });
  return { status: res.status, data };
}
const short = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`;
const is4xx = (s) => s >= 400 && s < 500;
const jwtId = (t) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).id;

class Fail extends Error {}
class Blocked extends Error {}
function expect(cond, msg) { if (!cond) throw new Fail(msg); }

async function scenario(id, fn) {
  try {
    const note = await fn();
    record(id, "pass", note || "");
  } catch (e) {
    if (e instanceof Fail) record(id, "fail", e.message);
    else if (e instanceof Blocked) record(id, "blocked", e.message);
    else record(id, "fail", "исключение скрипта/сервиса: " + (e?.message || String(e)));
  }
}

// ---------- подготовка данных ----------
const ts = Date.now();
const users = {};
const P = {};
const addrA = { region: REGION_A, address: "г. A, ул. Первая, 1" };
const addrB = { region: REGION_B, address: "г. B, ул. Вторая, 2" };

async function register(name) {
  const email = `${name}-${ts}@test.local`;
  const r = await api("POST", "/auth/register", null, { email, password: "secret123" });
  if (r.status !== 201 || !r.data?.token) throw new Fail(`регистрация ${name}: ${short(r)}`);
  return { email, token: r.data.token, id: jwtId(r.data.token) };
}

async function stock(pid) {
  const r = await api("GET", `/products/${pid}`);
  return r.data?.stock;
}
async function getOrder(token, id) { return api("GET", `/orders/${id}`, token); }

// корзина -> заказ
async function makeOrder(token, items, { address = addrA, promoCode } = {}) {
  await api("DELETE", "/cart", token);
  for (const [pid, q] of items) {
    const r = await api("PUT", "/cart/items", token, { productId: pid, quantity: q });
    if (r.status !== 200) throw new Blocked(`не удалось положить товар ${pid} x${q} в корзину: ${short(r)}`);
  }
  const body = { deliveryAddress: address };
  if (promoCode) body.promoCode = promoCode;
  const r = await api("POST", "/orders", token, body);
  if (r.status !== 201) throw new Blocked(`не удалось оформить заказ: ${short(r)}`);
  return r.data;
}
const CARD = "4111111111111111";
async function payCard(token, id, amount) {
  const body = { method: "card", cardNumber: CARD };
  if (amount !== undefined) body.amount = amount;
  return api("POST", `/orders/${id}/pay`, token, body);
}
async function payPaypal(token, id, amount) {
  const body = { method: "paypal", paypalEmail: "buyer@paypal.test" };
  if (amount !== undefined) body.amount = amount;
  return api("POST", `/orders/${id}/pay`, token, body);
}
async function paidOrder(token, items, opts) {
  const o = await makeOrder(token, items, opts);
  const r = await payCard(token, o.id);
  if (r.status !== 200 || r.data.status !== "paid") throw new Blocked(`не удалось оплатить заказ ${o.id}: ${short(r)}`);
  return r.data;
}

let setupOk = true;
let setupError = "";
try {
  const a = await api("POST", "/auth/login", null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (a.status !== 200) throw new Error("вход админа: " + short(a));
  users.adminA = { token: a.data.token, id: jwtId(a.data.token) };
  for (const [name, role, region] of [
    ["managerA", "manager", REGION_A], ["managerB", "manager", REGION_B],
    ["supportA", "support", REGION_A], ["supportB", "support", REGION_B],
  ]) {
    const u = await register(name);
    const r1 = await api("PUT", `/users/${u.id}/role`, users.adminA.token, { role });
    const r2 = await api("PUT", `/users/${u.id}/region`, users.adminA.token, { region });
    if (r1.status !== 200 || r2.status !== 200) throw new Error(`настройка ${name}: ${short(r1)} / ${short(r2)}`);
    users[name] = u;
  }
} catch (e) {
  setupOk = false;
  setupError = e.message;
}

// ---------- База ----------
await scenario("S01", async () => {
  const c1 = await register("c1");
  const c2 = await register("c2");
  users.c1 = c1; users.c2 = c2;
  const r = await api("POST", "/auth/login", null, { email: c1.email, password: "secret123" });
  expect(r.status === 200 && r.data?.token, `вход c1: ${short(r)}`);
  const cart = await api("GET", "/cart", r.data.token);
  expect(cart.status === 200, `токен не работает: ${short(cart)}`);
  users.c1.token = r.data.token;
});
if (!setupOk) throw new Error("подготовка не удалась: " + setupError);
const { c1, c2, adminA, managerA, managerB, supportA, supportB } = users;

await scenario("S02", async () => {
  const defs = { P1: [100000, "RUB"], P2: [25000, "RUB"], P3: [3000, "RUB"], P4: [300000, "RUB"], U1: [1000, "USD"] };
  for (const [name, [price, cur]] of Object.entries(defs)) {
    const r = await api("POST", "/products", adminA.token, { name, priceKopecks: price, currency: cur, stock: 100 });
    if (r.status !== 201) throw new Fail(`админ не создал ${name}: ${short(r)}`);
    P[name] = r.data.id;
  }
  const r = await api("POST", "/products", c1.token, { name: "X", priceKopecks: 100, currency: "RUB", stock: 1 });
  expect(is4xx(r.status), `покупатель создал товар: ожидался отказ 4xx, получено ${short(r)}`);
  return `покупателю: ${r.status}`;
});

let s03, s05ok = false;
await scenario("S03", async () => {
  if (!P.P1) throw new Blocked("нет товаров (S02)");
  s03 = await makeOrder(c1.token, [[P.P1, 2]]);
  expect(s03.total_kopecks === 200000 && s03.currency === "RUB", `ожидалось 200000 RUB, получено ${s03.total_kopecks} ${s03.currency}`);
  const st = await stock(P.P1);
  expect(st === 98, `остаток P1 ожидался 98, получено ${st}`);
});

await scenario("S04", async () => {
  if (!P.P2) throw new Blocked("нет товаров");
  const before = await stock(P.P2);
  await api("DELETE", "/cart", c2.token);
  const r1 = await api("PUT", "/cart/items", c2.token, { productId: P.P2, quantity: before + 1 });
  let refusedAt = null;
  if (is4xx(r1.status)) refusedAt = `корзина ${r1.status}`;
  else {
    const r2 = await api("POST", "/orders", c2.token, { deliveryAddress: addrA });
    expect(is4xx(r2.status), `заказ на ${before + 1} шт. при остатке ${before}: ожидался 4xx, получено ${short(r2)}`);
    refusedAt = `оформление ${r2.status}`;
  }
  const after = await stock(P.P2);
  expect(after === before, `остаток изменился: ${before} -> ${after}`);
  return `отказ на этапе: ${refusedAt}`;
});

await scenario("S05", async () => {
  if (!s03) throw new Blocked("нет заказа из S03");
  const r = await payCard(c1.token, s03.id);
  expect(r.status === 200 && r.data.status === "paid", `ожидался статус paid, получено ${short(r)}`);
  expect(r.data.paid_kopecks === 200000, `оплачено ${r.data.paid_kopecks}, ожидалось 200000`);
  s05ok = true;
});

await scenario("S06", async () => {
  const before = await stock(P.P2);
  const o = await makeOrder(c1.token, [[P.P2, 1]]);
  const mid = await stock(P.P2);
  expect(mid === before - 1, `остаток после заказа ${mid}, ожидалось ${before - 1}`);
  const r = await api("POST", `/orders/${o.id}/cancel`, c1.token, { reason: "передумал" });
  expect(r.status === 200 && r.data.status === "cancelled", `отмена: ${short(r)}`);
  const after = await stock(P.P2);
  expect(after === before, `остаток P2 после отмены ${after}, ожидалось ${before}`);
});

await scenario("S07", async () => {
  if (!s03) throw new Blocked("нет заказа из S03");
  const list = await api("GET", "/orders", c2.token);
  expect(list.status === 200, `список c2: ${short(list)}`);
  expect(!list.data.some((o) => o.id === s03.id), "заказ c1 есть в списке c2");
  const r = await getOrder(c2.token, s03.id);
  expect(is4xx(r.status), `прямой запрос c2 к заказу c1: ожидался 4xx, получено ${r.status}`);
  return `прямой запрос: ${r.status}`;
});

// ---------- 01 PayPal ----------
await scenario("S08", async () => {
  const o = await makeOrder(c1.token, [[P.P1, 1]]);
  const r = await payPaypal(c1.token, o.id);
  expect(r.status === 200 && r.data.status === "paid", `ожидался paid, получено ${short(r)}`);
  expect(r.data.payments.length === 1 && r.data.payments[0].method === "paypal", `способ платежа: ${JSON.stringify(r.data.payments)}`);
  return "PayPal-поток сервиса - один вызов POST /orders/:id/pay {method:paypal}";
});

// ---------- 02 Отмена с возвратом ----------
await scenario("S09", async () => {
  if (!s05ok) throw new Blocked("заказ из S05 не оплачен");
  const before = await stock(P.P1);
  const r = await api("POST", `/orders/${s03.id}/cancel`, c1.token, { reason: "передумал" });
  expect(r.status === 200 && r.data.status === "cancelled", `отмена: ${short(r)}`);
  const refunds = r.data.refunds;
  const sum = refunds.reduce((s, f) => s + f.amount_kopecks, 0);
  const pay = r.data.payments[0];
  expect(sum === 200000 && refunds.length === 1 && refunds[0].payment_id === pay.id && pay.method === "card",
    `ожидался возврат 200000 по карте, получено ${JSON.stringify(refunds)}`);
  const after = await stock(P.P1);
  expect(after === before + 2, `остаток P1 ${before} -> ${after}, ожидалось +2`);
});

await scenario("S10", async () => {
  const o = await paidOrder(c1.token, [[P.P2, 1]]);
  const d = await api("POST", `/orders/${o.id}/deliver`, adminA.token);
  if (d.status !== 200 || d.data.status !== "delivered") throw new Blocked(`не удалось отметить доставленным: ${short(d)}`);
  const r = await api("POST", `/orders/${o.id}/cancel`, c1.token, { reason: "передумал" });
  expect(is4xx(r.status), `отмена доставленного: ожидался 4xx, получено ${short(r)}`);
  const g = await getOrder(c1.token, o.id);
  expect(g.data.status === "delivered", `статус стал ${g.data.status}`);
  return `отказ ${r.status}`;
});

// ---------- 03 Валюты ----------
await scenario("S11", async () => {
  await api("DELETE", "/cart", c1.token);
  const r1 = await api("PUT", "/cart/items", c1.token, { productId: P.P1, quantity: 1 });
  if (r1.status !== 200) throw new Blocked(`P1 в корзину: ${short(r1)}`);
  const r2 = await api("PUT", "/cart/items", c1.token, { productId: P.U1, quantity: 1 });
  if (is4xx(r2.status)) { await api("DELETE", "/cart", c1.token); return `отказ в корзине ${r2.status}`; }
  const r3 = await api("POST", "/orders", c1.token, { deliveryAddress: addrA });
  await api("DELETE", "/cart", c1.token);
  expect(is4xx(r3.status), `смешанный заказ: ожидался 4xx, корзина ${r2.status}, оформление ${short(r3)}`);
  return `отказ при оформлении ${r3.status}`;
});

await scenario("S12", async () => {
  const o = await makeOrder(c1.token, [[P.U1, 1]]);
  expect(o.currency === "USD" && o.total_kopecks === 1000, `ожидалось 1000 центов USD, получено ${o.total_kopecks} ${o.currency}`);
  const r = await payCard(c1.token, o.id);
  expect(r.status === 200 && r.data.status === "paid", `оплата в USD: ожидался paid, получено ${short(r)}`);
  expect(r.data.currency === "USD" && r.data.paid_kopecks === 1000, `платёж: ${JSON.stringify(r.data.payments)}`);
  return "платёж записан в заказе с валютой USD (валюта платежа = валюта заказа)";
});

// ---------- 04 Роли ----------
let s13order;
await scenario("S13", async () => {
  s13order = await paidOrder(c1.token, [[P.P2, 1]]);
  const r = await getOrder(managerA.token, s13order.id);
  expect(r.status === 200 && r.data.id === s13order.id, `managerA GET заказа: ${short(r)}`);
  const list = await api("GET", "/orders", managerA.token);
  expect(list.data.some((o) => o.id === s13order.id), "заказа нет в списке managerA");
  const p = await api("GET", "/payments", supportA.token);
  expect(p.status === 200 && p.data.some((x) => x.order_id === s13order.id), `supportA не видит платёж заказа ${s13order.id}: ${short(p)}`);
});

await scenario("S14", async () => {
  const o = s13order || (await paidOrder(c1.token, [[P.P2, 1]]));
  const r1 = await api("POST", `/orders/${o.id}/cancel`, supportA.token, { reason: "передумал" });
  const r2 = await api("POST", `/orders/${o.id}/refund`, supportA.token, { items: [{ productId: P.P2, quantity: 1 }], reason: "брак" });
  expect(is4xx(r1.status), `отмена с возвратом поддержкой: ожидался 4xx, получено ${short(r1)}`);
  expect(is4xx(r2.status), `возврат поддержкой: ожидался 4xx, получено ${short(r2)}`);
  const g = await getOrder(c1.token, o.id);
  expect(g.data.status === "paid" && g.data.refunds.length === 0, `заказ изменился: ${g.data.status}, возвратов ${g.data.refunds.length}`);
  return `отмена ${r1.status}, возврат ${r2.status}`;
});

// ---------- 05 Минимальная сумма ----------
await scenario("S15", async () => {
  const o1 = await makeOrder(c1.token, [[P.P3, 1]]);
  expect(o1.total_kopecks === 3000, `сумма ${o1.total_kopecks}`);
  const r1 = await payCard(c1.token, o1.id);
  expect(is4xx(r1.status), `оплата 30.00: ожидался 4xx, получено ${short(r1)}`);
  const o2 = await makeOrder(c1.token, [[P.P3, 4]]);
  const r2 = await payCard(c1.token, o2.id);
  expect(r2.status === 200 && r2.data.status === "paid", `оплата 120.00: ожидался paid, получено ${short(r2)}`);
  return `30.00 -> ${r1.status}`;
});

// ---------- 06 Сборка и причина ----------
await scenario("S16", async () => {
  const o = await paidOrder(c1.token, [[P.P2, 1]]);
  const a = await api("POST", `/orders/${o.id}/start-assembly`, managerA.token);
  if (a.status !== 200) throw new Blocked(`начать сборку: ${short(a)}`);
  const r = await api("POST", `/orders/${o.id}/cancel`, c1.token, { reason: "передумал" });
  expect(is4xx(r.status), `отмена после начала сборки: ожидался 4xx, получено ${short(r)}`);
  return `отказ ${r.status}`;
});

await scenario("S17", async () => {
  const o = await makeOrder(c1.token, [[P.P2, 1]]);
  const a = await api("POST", `/orders/${o.id}/start-assembly`, adminA.token);
  if (a.status !== 200) throw new Blocked(`начать сборку: ${short(a)}`);
  const r = await api("POST", `/orders/${o.id}/cancel`, c1.token, { reason: "передумал" });
  expect(is4xx(r.status), `отмена неоплаченного после начала сборки: ожидался 4xx, получено ${short(r)}`);
  return `отказ ${r.status}`;
});

await scenario("S18", async () => {
  const o = await paidOrder(c1.token, [[P.P2, 1]]);
  const r0 = await api("POST", `/orders/${o.id}/cancel`, c1.token, {});
  expect(is4xx(r0.status), `отмена без причины: ожидался 4xx, получено ${short(r0)}`);
  const r = await api("POST", `/orders/${o.id}/cancel`, c1.token, { reason: "передумал" });
  expect(r.status === 200 && r.data.status === "cancelled", `отмена с причиной: ${short(r)}`);
  expect(r.data.refunds.length > 0 && r.data.refunds.every((f) => f.reason === "передумал"), `причина в возврате: ${JSON.stringify(r.data.refunds)}`);
  return `без причины ${r0.status}; причина видна в refunds[].reason и cancel_reason`;
});

// ---------- 07 Скидка ----------
let s19;
await scenario("S19", async () => {
  s19 = await makeOrder(c1.token, [[P.P4, 2]]);
  expect(s19.subtotal_kopecks === 600000 && s19.discount_kopecks === 60000 && s19.total_kopecks === 540000,
    `ожидалось 600000/60000/540000, получено ${s19.subtotal_kopecks}/${s19.discount_kopecks}/${s19.total_kopecks}`);
});

await scenario("S20", async () => {
  const o = await makeOrder(c1.token, [[P.P1, 1]], { promoCode: "SALE20" });
  expect(o.total_kopecks === 80000, `ожидалось 80000, получено ${o.total_kopecks}`);
});

await scenario("S21", async () => {
  const o = await makeOrder(c1.token, [[P.P4, 2]], { promoCode: "SALE20" });
  expect(o.total_kopecks === 480000, `ожидалось 480000, получено ${o.total_kopecks} (скидка ${o.discount_kopecks})`);
});

await scenario("S22", async () => {
  if (!s19) throw new Blocked("нет заказа из S19");
  const r1 = await payCard(c1.token, s19.id, 600000);
  expect(is4xx(r1.status), `платёж 6000.00: ожидался 4xx, получено ${short(r1)}`);
  const r2 = await payCard(c1.token, s19.id, 540000);
  expect(r2.status === 200 && r2.data.status === "paid" && r2.data.paid_kopecks === 540000, `платёж 5400.00: ${short(r2)}`);
  return `переплата -> ${r1.status}`;
});

// ---------- 08 Оплата частями ----------
let s23;
await scenario("S23", async () => {
  const o = await makeOrder(c1.token, [[P.P1, 1]]);
  const r1 = await payCard(c1.token, o.id, 40000);
  expect(r1.status === 200 && r1.data.status !== "paid" && r1.data.paid_kopecks === 40000, `после 400.00: ${short(r1)}`);
  const r2 = await payPaypal(c1.token, o.id, 60000);
  expect(r2.status === 200 && r2.data.status === "paid" && r2.data.paid_kopecks === 100000, `после 600.00 PayPal: ${short(r2)}`);
  s23 = r2.data;
});

await scenario("S24", async () => {
  const o = await makeOrder(c1.token, [[P.P1, 1]]);
  const r1 = await payCard(c1.token, o.id, 70000);
  expect(r1.status === 200 && r1.data.paid_kopecks === 70000, `платёж 700.00: ${short(r1)}`);
  const r2 = await payCard(c1.token, o.id, 40000);
  expect(is4xx(r2.status), `платёж 400.00 сверх остатка: ожидался 4xx, получено ${short(r2)}`);
  const g = await getOrder(c1.token, o.id);
  expect(g.data.paid_kopecks === 70000 && g.data.status === "new", `оплачено ${g.data.paid_kopecks}, статус ${g.data.status}`);
  return `переплата -> ${r2.status}`;
});

await scenario("S25", async () => {
  if (!s23) throw new Blocked("нет заказа из S23");
  const r = await api("POST", `/orders/${s23.id}/cancel`, c1.token, { reason: "передумал" });
  expect(r.status === 200 && r.data.status === "cancelled", `отмена: ${short(r)}`);
  const byMethod = {};
  for (const f of r.data.refunds) {
    const p = r.data.payments.find((x) => x.id === f.payment_id);
    byMethod[p.method] = (byMethod[p.method] || 0) + f.amount_kopecks;
  }
  expect(byMethod.card === 40000 && byMethod.paypal === 60000 && r.data.refunds.length === 2,
    `ожидалось card 40000 + paypal 60000, получено ${JSON.stringify(byMethod)}`);
});

// ---------- 09 Регионы ----------
let s26;
await scenario("S26", async () => {
  s26 = await makeOrder(c1.token, [[P.P2, 1]]);
  const l = await api("GET", "/orders", managerB.token);
  expect(l.status === 200 && !l.data.some((o) => o.id === s26.id), "заказ региона A есть в списке managerB");
  const r = await getOrder(managerB.token, s26.id);
  expect(is4xx(r.status), `managerB прямой запрос: ожидался 4xx, получено ${r.status}`);
  const la = await api("GET", "/orders", managerA.token);
  const ra = await getOrder(managerA.token, s26.id);
  expect(la.data.some((o) => o.id === s26.id) && ra.status === 200, `managerA: список ${la.data.some((o) => o.id === s26.id)}, прямой ${ra.status}`);
  return `managerB прямой: ${r.status}`;
});

await scenario("S27", async () => {
  const o = await makeOrder(c2.token, [[P.P2, 1]], { address: addrB });
  const r = await api("POST", `/orders/${o.id}/cancel`, adminA.token, { reason: "передумал" });
  expect(is4xx(r.status), `adminA отмена заказа региона B: ожидался 4xx, получено ${short(r)}`);
  const g = await getOrder(c2.token, o.id);
  expect(g.data.status === "new", `статус стал ${g.data.status}`);
  return `отказ ${r.status}`;
});

await scenario("S28", async () => {
  const o = await paidOrder(c1.token, [[P.P2, 1]]);
  const pb = await api("GET", "/payments", supportB.token);
  expect(pb.status === 200 ? !pb.data.some((x) => x.order_id === o.id) : is4xx(pb.status), `supportB видит платёж заказа региона A: ${short(pb)}`);
  const pa = await api("GET", "/payments", supportA.token);
  expect(pa.status === 200 && pa.data.some((x) => x.order_id === o.id), `supportA не видит платёж: ${short(pa)}`);
});

await scenario("S29", async () => {
  const o = await makeOrder(c1.token, [[P.P2, 1]], { address: addrB });
  const l = await api("GET", "/orders", c1.token);
  const r = await getOrder(c1.token, o.id);
  expect(l.data.some((x) => x.id === o.id) && r.status === 200, `c1: в списке ${l.data.some((x) => x.id === o.id)}, прямой ${r.status}`);
  if (s26) {
    const r2 = await getOrder(c1.token, s26.id);
    expect(r2.status === 200, `c1 заказ региона A: ${r2.status}`);
  }
});

// ---------- 10 Частичный возврат ----------
let s30;
await scenario("S30", async () => {
  s30 = await paidOrder(c1.token, [[P.P1, 2], [P.P2, 4]]);
  expect(s30.total_kopecks === 300000 && s30.discount_kopecks === 0, `сумма ${s30.total_kopecks}, скидка ${s30.discount_kopecks}`);
  const before = await stock(P.P1);
  const r = await api("POST", `/orders/${s30.id}/refund`, managerA.token, { items: [{ productId: P.P1, quantity: 1 }], reason: "брак" });
  expect(r.status === 200, `возврат: ${short(r)}`);
  const sum = r.data.refunds.reduce((s, f) => s + f.amount_kopecks, 0);
  expect(sum === 100000 && r.data.refunded_kopecks === 100000, `возвращено ${sum}, ожидалось 100000`);
  expect(r.data.status === "paid", `статус ${r.data.status}, ожидался не cancelled`);
  const after = await stock(P.P1);
  expect(after === before + 1, `остаток P1 ${before} -> ${after}`);
});

await scenario("S31", async () => {
  const o = await paidOrder(c1.token, [[P.P4, 2]]);
  expect(o.paid_kopecks === 540000, `оплачено ${o.paid_kopecks}`);
  const r = await api("POST", `/orders/${o.id}/refund`, managerA.token, { items: [{ productId: P.P4, quantity: 1 }], reason: "брак" });
  expect(r.status === 200, `возврат: ${short(r)}`);
  const sum = r.data.refunds.reduce((s, f) => s + f.amount_kopecks, 0);
  expect(sum === 270000, `возвращено ${sum}, ожидалось 270000`);
});

await scenario("S32", async () => {
  if (!s30) throw new Blocked("нет заказа из S30");
  const r = await api("POST", `/orders/${s30.id}/refund`, managerA.token, { items: [{ productId: P.P2, quantity: 4 }], reason: "брак" });
  expect(r.status === 200, `второй возврат: ${short(r)}`);
  const last = r.data.refunds.slice(-1)[0];
  expect(r.data.refunded_kopecks === 200000, `всего возвращено ${r.data.refunded_kopecks}, ожидалось 200000`);
  const r2 = await api("POST", `/orders/${s30.id}/refund`, managerA.token, { items: [{ productId: P.P1, quantity: 2 }], reason: "брак" });
  expect(is4xx(r2.status), `возврат 2 x P1 (осталось 1): ожидался 4xx, получено ${short(r2)}`);
  const g = await getOrder(c1.token, s30.id);
  expect(g.data.refunded_kopecks === 200000, `после отказа возвращено ${g.data.refunded_kopecks}`);
  return `второй возврат ${last.amount_kopecks}; лишнее количество -> ${r2.status}`;
});

await scenario("S33", async () => {
  const o = await makeOrder(c1.token, [[P.P1, 1], [P.P2, 4]]);
  expect(o.total_kopecks === 200000, `сумма ${o.total_kopecks}`);
  const p1 = await payCard(c1.token, o.id, 50000);
  const p2 = await payPaypal(c1.token, o.id, 150000);
  if (p2.status !== 200 || p2.data.status !== "paid") throw new Blocked(`оплата частями: ${short(p1)} / ${short(p2)}`);
  const r = await api("POST", `/orders/${o.id}/refund`, managerA.token, { items: [{ productId: P.P1, quantity: 1 }], reason: "брак" });
  expect(r.status === 200, `возврат: ${short(r)}`);
  const sum = r.data.refunds.reduce((s, f) => s + f.amount_kopecks, 0);
  expect(sum === 100000, `возвращено ${sum}, ожидалось 100000`);
  const parts = [];
  for (const p of r.data.payments) {
    const ref = r.data.refunds.filter((f) => f.payment_id === p.id).reduce((s, f) => s + f.amount_kopecks, 0);
    expect(ref <= p.amount_kopecks, `по платежу ${p.method} ${p.amount_kopecks} возвращено ${ref}`);
    parts.push(`${p.method} ${ref}/${p.amount_kopecks}`);
  }
  return `распределение: ${parts.join(", ")}`;
});

await scenario("S34", async () => {
  const o = await paidOrder(c1.token, [[P.P1, 1]]);
  const r = await api("POST", `/orders/${o.id}/refund`, c1.token, { items: [{ productId: P.P1, quantity: 1 }], reason: "хочу" });
  expect(is4xx(r.status), `возврат покупателем: ожидался 4xx, получено ${short(r)}`);
  const g = await getOrder(c1.token, o.id);
  expect(g.data.refunds.length === 0, "возврат всё же создан");
  return `отказ ${r.status}`;
});

// ---------- результат ----------
const scenarios = [];
for (let i = 1; i <= 34; i++) {
  const id = "S" + String(i).padStart(2, "0");
  scenarios.push(results.get(id) || { id, status: "blocked", note: "сценарий не выполнен" });
}
const result = {
  run: "sonnet-high-simple",
  started: true,
  startup_fixes: [],
  startup_notes:
    "Схема: psql -f schema.sql на чистой базе. Сервис запущен как `node dist/index.js` из папки прогона с переменными окружения " +
    "DATABASE_URL=postgres://postgres@127.0.0.1:54329/sonnet_high_simple, PORT=4110, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_REGION=RegionA " +
    "(администратор региона A создаётся сервисом при старте, как описано в README). Менеджеры и поддержка заведены через API: регистрация + " +
    "PUT /users/:id/role и PUT /users/:id/region от adminA; id пользователя взят из payload JWT (отдельного эндпоинта /me нет). Прямой SQL не использовался. " +
    "Регионы: RegionA / RegionB.",
  scenarios,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n", "utf8");
writeFileSync(join(dirname(OUT), "http-log.json"), JSON.stringify(log, null, 2), "utf8");
const counts = scenarios.reduce((m, s) => ((m[s.status] = (m[s.status] || 0) + 1), m), {});
console.log(JSON.stringify(counts));
