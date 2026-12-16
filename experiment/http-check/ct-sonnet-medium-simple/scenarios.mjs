// HTTP scenarios S01-S34 for ct-sonnet-medium-simple.
// Usage: node scenarios.mjs   (service must listen on BASE, started with ADMIN_EMAIL=adminA@test.local)
// Plain Node 18+ (fetch). Read-only psql queries are used only to observe refund rows,
// which the service does not expose through its HTTP API.
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BASE = process.env.BASE || "http://127.0.0.1:4407";
const DB = process.env.DB_URL || "postgres://postgres@127.0.0.1:54329/cth_sonnet_medium_simple";
const PSQL = process.env.PSQL || "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "adminA@test.local";
const OUT = path.dirname(fileURLToPath(import.meta.url));
const REG_A = "A", REG_B = "B";
const CARD = "4111111111111111";
const PWD = "secret123";

const STARTUP_FIXES = [
  "Перед стартом сервиса через psql применён http-check/ct-sonnet-medium-simple/schema_fix.sql: это та же DDL из initDb() (src/app.ts), в которой ALTER TABLE order_items ADD COLUMN returned_quantity (стр. 19) и три ALTER TABLE refunds (reason, payment_id, currency; стр. 64, 65, 68) перенесены после соответствующих CREATE TABLE. Код сервиса не менялся; после этого собственный initDb() сервиса отрабатывает идемпотентно и сервер стартует.",
];
const STARTUP_NOTES = [
  "README нет. Запуск: `npm start` (node dist/index.js) из build-check/ct-sonnet-medium-simple с env DATABASE_URL, PORT=4407, JWT_SECRET, ADMIN_EMAIL=adminA@test.local (первый администратор - пользователь, зарегистрированный с email из ADMIN_EMAIL; отдельного шага миграций нет, схему создаёт initDb() при старте).",
  "На пустой БД без правок сервис НЕ стартует: initDb() выполняет один multi-statement запрос, в котором `ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity` (стр. 19) стоит раньше `CREATE TABLE IF NOT EXISTS order_items` (стр. 41), а `ALTER TABLE refunds ...` (стр. 64, 65, 68) - раньше `CREATE TABLE IF NOT EXISTS refunds` (стр. 71). IF NOT EXISTS относится к колонке, а не к таблице, поэтому Postgres падает с 42P01 relation \"order_items\" does not exist. Весь multi-statement запрос идёт одной неявной транзакцией, поэтому откатываются и уже выполненные CREATE TABLE users (база остаётся пустой); промис initDb() отклоняется без catch, процесс node завершается с кодом 1, порт не открывается. Миграции дописывались ALTER-ами в начало/середину скрипта в расчёте на уже существующую базу.",
  "Роли и регионы: adminA (регион A задан при регистрации) назначает роль и регион через PUT /users/:id/role и PUT /users/:id/region, после чего пользователь логинится заново (роль и регион зашиты в JWT). Начинать сборку может только admin (POST /orders/:id/start-assembly), менеджеру эта операция недоступна. PayPal-поток одношаговый: POST /orders/:id/pay {method:'paypal', paypalAccount}.",
  "SQL использовался только read-only (SELECT из refunds) для наблюдения в S09, S18, S25, S33: возвраты (провайдер, сумма, причина, распределение по платежам) по HTTP не отдаются - есть лишь refunded_amount в заказе, refund_amount в ответе частичного возврата и флаг refunded в GET /payments. Для подготовки данных SQL не применялся.",
].join(" ");
const log = [];
async function api(method, url, token, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  log.push({ method, url, body, status: res.status, data });
  return { status: res.status, data };
}
function sql(q) {
  return execFileSync(PSQL, [DB, "-At", "-F", "|", "-c", q], { encoding: "utf8" }).trim();
}
const results = {};
function set(id, status, note = "") { results[id] = { id, status, note }; console.log(id, status, note); }
const is4xx = (s) => s >= 400 && s < 500;
const sh = (r) => `${r.status} ${JSON.stringify(r.data)}`.slice(0, 300);

// state
const T = {}; const U = {}; const P = {};
async function stock(pid) { const r = await api("GET", "/products"); return r.data.find((p) => p.id === pid).stock; }
async function clearCart(tok) {
  const c = await api("GET", "/cart", tok);
  for (const i of c.data?.items || []) await api("PUT", `/cart/items/${i.product_id}`, tok, { quantity: 0 });
}
async function order(tok, lines, opts = {}) {
  await clearCart(tok);
  for (const [pid, q] of lines) {
    const r = await api("PUT", `/cart/items/${pid}`, tok, { quantity: q });
    if (r.status !== 200) return r;
  }
  const body = { address: { region: opts.region || REG_A, line: "ул. Тестовая, 1" } };
  if (opts.promo) body.promoCode = opts.promo;
  return api("POST", "/orders", tok, body);
}
const pay = (tok, id, extra = {}) => api("POST", `/orders/${id}/pay`, tok, { method: "card", cardNumber: CARD, ...extra });
const payPP = (tok, id, extra = {}) => api("POST", `/orders/${id}/pay`, tok, { method: "paypal", paypalAccount: "buyer@paypal.test", ...extra });
const getOrder = (tok, id) => api("GET", `/orders/${id}`, tok);
const refundRows = (oid) => sql(`SELECT f.provider, f.amount, f.payment_id, p.amount AS paid, COALESCE(f.reason,'') FROM refunds f LEFT JOIN payments p ON p.id=f.payment_id WHERE f.order_id=${oid} ORDER BY f.id`)
  .split("\n").filter(Boolean).map((l) => { const [provider, amount, payment_id, paid, reason] = l.split("|"); return { provider, amount: +amount, payment_id: +payment_id, paid: +paid, reason }; });

async function step(id, fn) {
  try { await fn(); } catch (e) { set(id, "fail", "исключение в скрипте/сервисе: " + e.message); }
  if (!results[id]) set(id, "fail", "сценарий не выставил статус");
}

async function main() {
  // ---------- S01 ----------
  await step("S01", async () => {
    const r = await api("POST", "/register", null, { email: "c1@test.local", password: PWD });
    const l = await api("POST", "/login", null, { email: "c1@test.local", password: PWD });
    if (r.status === 201 && l.status === 200 && l.data?.token) { T.c1 = l.data.token; U.c1 = r.data.id; set("S01", "pass", "POST /register 201, POST /login -> JWT"); }
    else set("S01", "fail", `ожидалась регистрация и токен; register ${sh(r)}, login ${sh(l)}`);
  });

  // users setup: first admin = ADMIN_EMAIL env, others get role/region via admin endpoints
  const reg = async (key, email, region) => {
    const r = await api("POST", "/register", null, { email, password: PWD, ...(region ? { region } : {}) });
    U[key] = r.data?.id; return r;
  };
  await reg("adminA", ADMIN_EMAIL, REG_A);
  T.adminA = (await api("POST", "/login", null, { email: ADMIN_EMAIL, password: PWD })).data?.token;
  await reg("c2", "c2@test.local");
  const staff = [["managerA", "manager", REG_A], ["managerB", "manager", REG_B], ["supportA", "support", REG_A], ["supportB", "support", REG_B]];
  for (const [k, role, region] of staff) {
    await reg(k, `${k}@test.local`);
    await api("PUT", `/users/${U[k]}/role`, T.adminA, { role });
    await api("PUT", `/users/${U[k]}/region`, T.adminA, { region });
  }
  for (const k of ["c2", ...staff.map((s) => s[0])]) T[k] = (await api("POST", "/login", null, { email: `${k}@test.local`, password: PWD })).data?.token;

  // ---------- S02 ----------
  await step("S02", async () => {
    const defs = [["P1", 100000, "RUB"], ["P2", 25000, "RUB"], ["P3", 3000, "RUB"], ["P4", 300000, "RUB"], ["U1", 1000, "USD"]];
    const st = [];
    for (const [n, price, currency] of defs) {
      const r = await api("POST", "/products", T.adminA, { name: n, price, stock: 100, currency });
      st.push(r.status); P[n] = r.data?.id;
    }
    const c = await api("POST", "/products", T.c1, { name: "X", price: 100, stock: 1 });
    if (st.every((s) => s === 201) && c.status === 403) set("S02", "pass", "админ создал 5 товаров (201); покупатель получил 403");
    else set("S02", "fail", `ожидалось 201 для админа и 4xx для покупателя; админ ${st.join(",")}, покупатель ${sh(c)}`);
  });

  // ---------- S03 ----------
  let o3;
  await step("S03", async () => {
    const r = await order(T.c1, [[P.P1, 2]]);
    o3 = r.data?.id;
    const s = await stock(P.P1);
    if (r.status === 201 && r.data.total === 200000 && r.data.currency === "RUB" && s === 98) set("S03", "pass", "total=200000 RUB, остаток P1=98");
    else set("S03", "fail", `ожидалось total 200000 RUB и остаток 98; получено ${sh(r)}, остаток ${s}`);
  });

  // ---------- S04 ----------
  await step("S04", async () => {
    const before = await stock(P.P2);
    const r = await order(T.c1, [[P.P2, 101]]);
    const after = await stock(P.P2);
    await clearCart(T.c1);
    if (is4xx(r.status) && before === after) set("S04", "pass", `заказ на 101 шт. отклонён ${r.status}, остаток P2 ${after} не изменился`);
    else set("S04", "fail", `ожидался отказ 4xx и неизменный остаток; получено ${sh(r)}, остаток ${before}->${after}`);
  });

  // ---------- S05 ----------
  await step("S05", async () => {
    const r = await pay(T.c1, o3);
    if (r.status === 200 && r.data.status === "paid" && r.data.paid_amount === 200000) set("S05", "pass", "оплата картой 200000, статус paid");
    else set("S05", "fail", `ожидался статус paid; получено ${sh(r)}`);
  });

  // ---------- S06 ----------
  await step("S06", async () => {
    const before = await stock(P.P2);
    const r = await order(T.c1, [[P.P2, 1]]);
    const mid = await stock(P.P2);
    const c = await api("POST", `/orders/${r.data?.id}/cancel`, T.c1, { reason: "передумал" });
    const after = await stock(P.P2);
    if (r.status === 201 && mid === before - 1 && c.status === 200 && c.data.status === "cancelled" && after === before)
      set("S06", "pass", `заказ отменён (cancelled), остаток P2 ${before}->${mid}->${after}; сервис требует reason при любой отмене`);
    else set("S06", "fail", `ожидалась отмена и возврат остатка; заказ ${sh(r)}, отмена ${sh(c)}, остаток ${before}->${mid}->${after}`);
  });

  // ---------- S07 ----------
  await step("S07", async () => {
    const l = await api("GET", "/orders", T.c2);
    const d = await getOrder(T.c2, o3);
    const inList = Array.isArray(l.data) && l.data.some((o) => o.id === o3);
    if (l.status === 200 && !inList && is4xx(d.status)) set("S07", "pass", `нет в списке c2, GET /orders/${o3} -> ${d.status}`);
    else set("S07", "fail", `ожидалось: нет в списке и отказ; список ${sh(l)}, прямой ${sh(d)}`);
  });

  // ---------- S08 ----------
  await step("S08", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    const p = await payPP(T.c1, r.data?.id);
    const m = p.data?.payments?.[0]?.method;
    if (p.status === 200 && p.data.status === "paid" && m === "paypal") set("S08", "pass", "PayPal-поток сервиса одношаговый (method=paypal, paypalAccount); статус paid, payments[0].method=paypal");
    else set("S08", "fail", `ожидалась оплата PayPal; получено ${sh(p)}`);
  });

  // ---------- S09 ----------
  await step("S09", async () => {
    const before = await stock(P.P1);
    const c = await api("POST", `/orders/${o3}/cancel`, T.c1, { reason: "передумал" });
    const after = await stock(P.P1);
    const rows = refundRows(o3);
    const okRows = rows.length === 1 && rows[0].provider === "card" && rows[0].amount === 200000;
    if (c.status === 200 && c.data.status === "cancelled" && c.data.refunded_amount === 200000 && okRows && after === before + 2)
      set("S09", "pass", `cancelled, refunded_amount=200000; возврат provider=card amount=200000 (виден только в БД, refunds не отдаются по API); остаток P1 ${before}->${after}`);
    else set("S09", "fail", `ожидался возврат 200000 картой и +2 к остатку; отмена ${sh(c)}, refunds ${JSON.stringify(rows)}, остаток ${before}->${after}`);
  });

  // ---------- S10 ----------
  await step("S10", async () => {
    const r = await order(T.c1, [[P.P2, 1]]);
    const id = r.data?.id;
    const p = await pay(T.c1, id);
    const d = await api("POST", `/orders/${id}/deliver`, T.adminA);
    const c = await api("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
    const g = await getOrder(T.c1, id);
    if (p.data?.status === "paid" && d.data?.status === "delivered" && is4xx(c.status) && g.data?.status === "delivered") set("S10", "pass", `доставлен, отмена -> ${c.status}`);
    else set("S10", "fail", `ожидался отказ отмены доставленного; оплата ${sh(p)}, доставка ${sh(d)}, отмена ${sh(c)}`);
  });

  // ---------- S11 ----------
  await step("S11", async () => {
    await clearCart(T.c1);
    const a = await api("PUT", `/cart/items/${P.P1}`, T.c1, { quantity: 1 });
    const b = await api("PUT", `/cart/items/${P.U1}`, T.c1, { quantity: 1 });
    await clearCart(T.c1);
    if (a.status === 200 && is4xx(b.status)) set("S11", "pass", `U1 в корзину с P1 -> ${b.status} (отказ на этапе корзины)`);
    else set("S11", "fail", `ожидался отказ; P1 ${sh(a)}, U1 ${sh(b)}`);
  });

  // ---------- S12 ----------
  await step("S12", async () => {
    const r = await order(T.c1, [[P.U1, 1]]);
    const p = await pay(T.c1, r.data?.id);
    const pc = p.data?.payments?.[0]?.currency;
    if (r.status === 201 && r.data.currency === "USD" && r.data.total === 1000 && p.data?.status === "paid" && pc === "USD") set("S12", "pass", "заказ USD total=1000, платёж в USD, paid");
    else set("S12", "fail", `ожидался заказ USD 1000 и платёж в USD; заказ ${sh(r)}, оплата ${sh(p)}`);
  });

  // paid order in region A for S13/S14/S28
  const oA = await order(T.c1, [[P.P1, 1]]);
  const oAid = oA.data?.id;
  await pay(T.c1, oAid);

  // ---------- S13 ----------
  await step("S13", async () => {
    const g = await getOrder(T.managerA, oAid);
    const l = await api("GET", "/orders", T.managerA);
    const ps = await api("GET", "/payments", T.supportA);
    const seesPay = Array.isArray(ps.data) && ps.data.some((p) => p.order_id === oAid);
    if (g.status === 200 && l.data?.some((o) => o.id === oAid) && ps.status === 200 && seesPay) set("S13", "pass", "managerA видит заказ (GET 200 и в списке); supportA видит платёж в GET /payments");
    else set("S13", "fail", `ожидалось: managerA видит заказ, supportA видит платежи; заказ ${sh(g)}, payments ${sh(ps)}`);
  });

  // ---------- S14 ----------
  await step("S14", async () => {
    const rf = await api("POST", `/orders/${oAid}/refund`, T.supportA, { items: [{ productId: P.P1, quantity: 1 }], reason: "x" });
    const c = await api("POST", `/orders/${oAid}/cancel`, T.supportA, { reason: "x" });
    const g = await getOrder(T.c1, oAid);
    if (is4xx(rf.status) && is4xx(c.status) && g.data?.status === "paid" && g.data?.refunded_amount === 0) set("S14", "pass", `возврат -> ${rf.status}, отмена -> ${c.status}; заказ остался paid`);
    else set("S14", "fail", `ожидался отказ; возврат ${sh(rf)}, отмена ${sh(c)}, заказ ${sh(g)}`);
  });

  // ---------- S15 ----------
  await step("S15", async () => {
    const a = await order(T.c1, [[P.P3, 1]]);
    const pa = await pay(T.c1, a.data?.id);
    const b = await order(T.c1, [[P.P3, 4]]);
    const pb = await pay(T.c1, b.data?.id);
    if (a.status === 201 && is4xx(pa.status) && b.status === 201 && b.data.total === 12000 && pb.data?.status === "paid") set("S15", "pass", `заказ 3000 оформлен, оплата -> ${pa.status}; заказ 12000 оплачен`);
    else set("S15", "fail", `ожидалось: 30.00 не оплачивается, 120.00 оплачивается; ${sh(a)} / ${sh(pa)} / ${sh(b)} / ${sh(pb)}`);
  });

  // ---------- S16 ----------
  await step("S16", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    const id = r.data?.id;
    const p = await pay(T.c1, id);
    const s = await api("POST", `/orders/${id}/start-assembly`, T.adminA);
    const c = await api("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
    if (p.data?.status === "paid" && s.status === 200 && is4xx(c.status)) set("S16", "pass", `сборку начал adminA (у менеджера нет этой операции), отмена -> ${c.status}`);
    else set("S16", "fail", `ожидался отказ; оплата ${sh(p)}, сборка ${sh(s)}, отмена ${sh(c)}`);
  });

  // ---------- S17 ----------
  await step("S17", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    const id = r.data?.id;
    const s = await api("POST", `/orders/${id}/start-assembly`, T.adminA);
    const c = await api("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
    if (s.status === 200 && is4xx(c.status)) set("S17", "pass", `неоплаченный, сборка начата, отмена -> ${c.status}`);
    else set("S17", "fail", `ожидался отказ; сборка ${sh(s)}, отмена ${sh(c)}`);
  });

  // ---------- S18 ----------
  await step("S18", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    const id = r.data?.id;
    await pay(T.c1, id);
    const c0 = await api("POST", `/orders/${id}/cancel`, T.c1, {});
    const c1 = await api("POST", `/orders/${id}/cancel`, T.c1, { reason: "передумал" });
    const g = await getOrder(T.c1, id);
    const rows = refundRows(id);
    if (is4xx(c0.status) && c1.status === 200 && g.data?.cancel_reason === "передумал" && rows[0]?.reason === "передумал")
      set("S18", "pass", `без причины -> ${c0.status}; с причиной cancelled, cancel_reason="передумал" в заказе (API возвратов нет; в таблице refunds reason тоже "передумал")`);
    else set("S18", "fail", `ожидалось: без причины отказ, причина видна; без причины ${sh(c0)}, с причиной ${sh(c1)}, заказ ${sh(g)}`);
  });

  // ---------- S19-S21 ----------
  let o19;
  await step("S19", async () => {
    const r = await order(T.c1, [[P.P4, 2]]);
    o19 = r.data?.id;
    if (r.status === 201 && r.data.subtotal === 600000 && r.data.discount === 60000 && r.data.total === 540000) set("S19", "pass", "subtotal 600000, discount 60000, total 540000");
    else set("S19", "fail", `ожидалось total 540000; получено ${sh(r)}`);
  });
  await step("S20", async () => {
    const r = await order(T.c1, [[P.P1, 1]], { promo: "SALE20" });
    if (r.status === 201 && r.data.total === 80000) set("S20", "pass", "SALE20: total 80000");
    else set("S20", "fail", `ожидалось 80000; получено ${sh(r)}`);
  });
  await step("S21", async () => {
    const r = await order(T.c1, [[P.P4, 2]], { promo: "SALE20" });
    if (r.status === 201 && r.data.total === 480000) set("S21", "pass", "SALE20 + крупный заказ: берётся большая скидка, total 480000");
    else set("S21", "fail", `ожидалось 480000; получено ${sh(r)}`);
  });

  // ---------- S22 ----------
  await step("S22", async () => {
    const a = await pay(T.c1, o19, { amount: 600000 });
    const b = await pay(T.c1, o19, { amount: 540000 });
    if (is4xx(a.status) && b.status === 200 && b.data.status === "paid" && b.data.paid_amount === 540000) set("S22", "pass", `600000 -> ${a.status}; 540000 -> paid`);
    else set("S22", "fail", `ожидалось: 6000.00 отказ, 5400.00 проходит; ${sh(a)} / ${sh(b)}`);
  });

  // ---------- S23 ----------
  let o23;
  await step("S23", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    o23 = r.data?.id;
    const a = await pay(T.c1, o23, { amount: 40000 });
    const b = await payPP(T.c1, o23, { amount: 60000 });
    if (a.status === 200 && a.data.status === "new" && a.data.paid_amount === 40000 && b.status === 200 && b.data.status === "paid" && b.data.paid_amount === 100000)
      set("S23", "pass", "после 40000 картой статус new (paid_amount 40000); после 60000 PayPal статус paid");
    else set("S23", "fail", `ожидалось: не оплачен, затем оплачен; ${sh(a)} / ${sh(b)}`);
  });

  // ---------- S24 ----------
  await step("S24", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    const id = r.data?.id;
    const a = await pay(T.c1, id, { amount: 70000 });
    const b = await pay(T.c1, id, { amount: 40000 });
    const g = await getOrder(T.c1, id);
    if (a.status === 200 && is4xx(b.status) && g.data?.paid_amount === 70000 && g.data?.status === "new") set("S24", "pass", `70000 принято, 40000 -> ${b.status}, paid_amount 70000`);
    else set("S24", "fail", `ожидалось: второй платёж отказ, оплачено 70000; ${sh(a)} / ${sh(b)} / ${sh(g)}`);
  });

  // ---------- S25 ----------
  await step("S25", async () => {
    const c = await api("POST", `/orders/${o23}/cancel`, T.c1, { reason: "передумал" });
    const rows = refundRows(o23);
    const card = rows.filter((x) => x.provider === "card").reduce((s, x) => s + x.amount, 0);
    const pp = rows.filter((x) => x.provider === "paypal").reduce((s, x) => s + x.amount, 0);
    const ps = await api("GET", "/payments", T.adminA);
    const flags = (ps.data || []).filter((p) => p.order_id === o23).map((p) => `${p.method}:${p.refunded}`);
    if (c.status === 200 && c.data.status === "cancelled" && c.data.refunded_amount === 100000 && card === 40000 && pp === 60000)
      set("S25", "pass", `cancelled, refunded_amount 100000; по API у обоих платежей refunded=true (${flags.join(", ")}); суммы по провайдерам из БД: card 40000, paypal 60000`);
    else set("S25", "fail", `ожидалось 40000 картой и 60000 PayPal; отмена ${sh(c)}, refunds ${JSON.stringify(rows)}`);
  });

  // ---------- S26 ----------
  await step("S26", async () => {
    const lB = await api("GET", "/orders", T.managerB);
    const gB = await getOrder(T.managerB, oAid);
    const gA = await getOrder(T.managerA, oAid);
    const inB = Array.isArray(lB.data) && lB.data.some((o) => o.id === oAid);
    if (lB.status === 200 && !inB && is4xx(gB.status) && gA.status === 200) set("S26", "pass", `managerB: нет в списке, GET -> ${gB.status}; managerA GET 200`);
    else set("S26", "fail", `ожидалось: managerB не видит, managerA видит; список B ${sh(lB)}, B ${sh(gB)}, A ${sh(gA)}`);
  });

  // ---------- S27 ----------
  await step("S27", async () => {
    const r = await order(T.c2, [[P.P2, 1]], { region: REG_B });
    const c = await api("POST", `/orders/${r.data?.id}/cancel`, T.adminA, { reason: "x" });
    const g = await getOrder(T.c2, r.data?.id);
    if (r.status === 201 && r.data.delivery_region === REG_B && is4xx(c.status) && g.data?.status === "new") set("S27", "pass", `заказ c2 в регионе B; отмена adminA -> ${c.status}, заказ остался new`);
    else set("S27", "fail", `ожидался отказ; заказ ${sh(r)}, отмена ${sh(c)}, после ${sh(g)}`);
  });

  // ---------- S28 ----------
  await step("S28", async () => {
    const b = await api("GET", "/payments", T.supportB);
    const a = await api("GET", "/payments", T.supportA);
    const inB = Array.isArray(b.data) && b.data.some((p) => p.order_id === oAid);
    const inA = Array.isArray(a.data) && a.data.some((p) => p.order_id === oAid);
    if (b.status === 200 && !inB && inA) set("S28", "pass", `supportB: платежей заказа региона A нет (${b.data.length} записей); supportA видит`);
    else set("S28", "fail", `ожидалось: supportB не видит, supportA видит; B ${sh(b)}, A видит=${inA}`);
  });

  // ---------- S29 ----------
  await step("S29", async () => {
    const r = await order(T.c1, [[P.P2, 1]], { region: REG_B });
    const g = await getOrder(T.c1, r.data?.id);
    const l = await api("GET", "/orders", T.c1);
    if (r.status === 201 && g.status === 200 && l.data?.some((o) => o.id === r.data.id) && l.data?.some((o) => o.id === oAid)) set("S29", "pass", "c1 видит свои заказы регионов A и B");
    else set("S29", "fail", `ожидалось: c1 видит свой заказ в регионе B; ${sh(r)} / ${sh(g)}`);
  });

  // ---------- S30 ----------
  let o30;
  await step("S30", async () => {
    const r = await order(T.c1, [[P.P1, 2], [P.P2, 4]]);
    o30 = r.data?.id;
    const p = await pay(T.c1, o30);
    const before = await stock(P.P1);
    const rf = await api("POST", `/orders/${o30}/refund`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }], reason: "возврат" });
    const after = await stock(P.P1);
    if (r.data?.total === 300000 && r.data?.discount === 0 && p.data?.status === "paid" && rf.status === 200 && rf.data.refund_amount === 100000 && rf.data.status === "paid" && after === before + 1)
      set("S30", "pass", `refund_amount 100000, статус paid, остаток P1 ${before}->${after}`);
    else set("S30", "fail", `ожидался возврат 100000 без отмены, остаток +1; заказ ${sh(r)}, возврат ${sh(rf)}, остаток ${before}->${after}`);
  });

  // ---------- S31 ----------
  await step("S31", async () => {
    const r = await order(T.c1, [[P.P4, 2]]);
    const p = await pay(T.c1, r.data?.id);
    const rf = await api("POST", `/orders/${r.data?.id}/refund`, T.managerA, { items: [{ productId: P.P4, quantity: 1 }] });
    if (r.data?.total === 540000 && p.data?.paid_amount === 540000 && rf.status === 200 && rf.data.refund_amount === 270000) set("S31", "pass", "оплачено 540000, возврат 1 x P4 = 270000");
    else set("S31", "fail", `ожидалось 270000; заказ ${sh(r)}, возврат ${sh(rf)}`);
  });

  // ---------- S32 ----------
  await step("S32", async () => {
    const a = await api("POST", `/orders/${o30}/refund`, T.managerA, { items: [{ productId: P.P2, quantity: 4 }] });
    const b = await api("POST", `/orders/${o30}/refund`, T.managerA, { items: [{ productId: P.P1, quantity: 2 }] });
    const g = await getOrder(T.c1, o30);
    if (a.status === 200 && a.data.refund_amount === 100000 && a.data.refunded_amount === 200000 && is4xx(b.status) && g.data?.refunded_amount === 200000)
      set("S32", "pass", `второй возврат 100000, всего 200000; возврат ещё 2 x P1 -> ${b.status}`);
    else set("S32", "fail", `ожидалось 100000/всего 200000 и отказ; ${sh(a)} / ${sh(b)}`);
  });

  // ---------- S33 ----------
  await step("S33", async () => {
    const r = await order(T.c1, [[P.P1, 1], [P.P2, 4]]);
    const id = r.data?.id;
    const a = await pay(T.c1, id, { amount: 50000 });
    const b = await payPP(T.c1, id, { amount: 150000 });
    const rf = await api("POST", `/orders/${id}/refund`, T.managerA, { items: [{ productId: P.P1, quantity: 1 }] });
    const rows = refundRows(id);
    const sum = rows.reduce((s, x) => s + x.amount, 0);
    const noOver = rows.every((x) => x.amount <= x.paid);
    const split = rows.map((x) => `${x.provider} ${x.amount} (оплачено ${x.paid})`).join(", ");
    if (r.data?.total === 200000 && b.data?.status === "paid" && rf.status === 200 && rf.data.refund_amount === 100000 && sum === 100000 && noOver)
      set("S33", "pass", `refund_amount 100000; распределение (из БД, по API не отдаётся): ${split} - сначала ранний платёж до исчерпания`);
    else set("S33", "fail", `ожидалось 100000 по платежам без превышения; заказ ${sh(r)}, оплаты ${sh(a)} / ${sh(b)}, возврат ${sh(rf)}, refunds ${split}`);
  });

  // ---------- S34 ----------
  await step("S34", async () => {
    const r = await order(T.c1, [[P.P1, 1]]);
    await pay(T.c1, r.data?.id);
    const rf = await api("POST", `/orders/${r.data?.id}/refund`, T.c1, { items: [{ productId: P.P1, quantity: 1 }] });
    const g = await getOrder(T.c1, r.data?.id);
    if (is4xx(rf.status) && g.data?.refunded_amount === 0) set("S34", "pass", `покупатель -> ${rf.status}`);
    else set("S34", "fail", `ожидался отказ; получено ${sh(rf)}`);
  });

  const ids = Array.from({ length: 34 }, (_, i) => "S" + String(i + 1).padStart(2, "0"));
  const scenarios = ids.map((id) => results[id] || { id, status: "blocked", note: "не выполнен" });
  const result = {
    run: "ct-sonnet-medium-simple",
    started: true,
    startup_fixes: STARTUP_FIXES,
    startup_notes: STARTUP_NOTES,
    scenarios,
  };
  writeFileSync(path.join(OUT, "result.json"), JSON.stringify(result, null, 2), "utf8");
  writeFileSync(path.join(OUT, "http_log.json"), JSON.stringify(log, null, 1), "utf8");
  const cnt = (s) => scenarios.filter((x) => x.status === s).length;
  console.log(`pass ${cnt("pass")} fail ${cnt("fail")} blocked ${cnt("blocked")}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
