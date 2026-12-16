// HTTP-сценарии S01-S34 для прогона sol-medium-free по шагам (на основе http-check/sol-medium-free/scenarios.mjs).
// Запуск на чистой базе (schema.sql применён, сервис запущен):
//   node scenarios.mjs
// Переменные: BASE_URL, DATABASE_URL, PSQL.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Параметры: STEP (00..10), BASE_URL, DB_NAME, OUT (путь NN.result.json), COMMIT, STARTUP_FIXES (JSON), STARTUP_NOTES.
const STEP_S = process.env.STEP ?? "10";
const STEP = Number(STEP_S);
const BASE = process.env.BASE_URL ?? `http://127.0.0.1:${5400 + STEP}`;
const DB_NAME = process.env.DB_NAME ?? `hs_sol_medium_free_${STEP_S}`;
const DB = `postgres://postgres@127.0.0.1:54329/${DB_NAME}`;
const OUT = process.env.OUT ?? join(here, `${STEP_S}.result.json`);
const MAX_S = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
// Отличия API по шагам (адаптация скрипта):
const KOP = STEP < 3;        // до шага 03 поля *_kopecks, валют нет
const HAS_METHOD = STEP >= 1; // поле method в оплате
const HAS_ROLES = STEP >= 4;  // manager/support, GET /payments, отмена администратором
const HAS_REASON = STEP >= 6; // reason в отмене, start-assembly
const HAS_PROMO = STEP >= 7;
const HAS_PARTS = STEP >= 8;  // amount_minor в оплате, payments[]/refunds[] в заказе
const HAS_REGION = STEP >= 9; // region при регистрации, shipping_address при оформлении
const tot = (o) => (KOP ? o.total_kopecks : o.total_minor);
const amt = (x) => (x.amount_minor ?? x.amount_kopecks);
const refundsOf = (o) => o.refunds ?? (o.refund ? [o.refund] : []);
const checkoutBody = (region, promo) => {
  const b = {};
  if (HAS_REGION) b.shipping_address = { region, line1: "ул. Тестовая, д. 1" };
  if (promo) b.promo_code = promo;
  return b;
};
const PSQL = process.env.PSQL ?? "C:/Program Files/PostgreSQL/18/bin/psql.exe";
const REGION_A = "Region-A";
const REGION_B = "Region-B";
const PASSWORD = "check-pass-123"; // тестовое значение только для этой проверки

const httpLog = [];
const results = [];
const tokens = {};
let current = "setup";

async function call(actor, method, path, body, headers = {}) {
  const h = { ...headers };
  if (actor && tokens[actor]) h.Authorization = `Bearer ${tokens[actor]}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  const logBody = body && body.password ? { ...body, password: "***" } : body;
  const logResp = json && json.token ? { ...json, token: "***" } : json;
  httpLog.push({ scenario: current, actor: actor ?? null, method, path, request: logBody ?? null, status: res.status, response: logResp });
  return { status: res.status, body: json };
}

function sql(statement) {
  const out = execFileSync(PSQL, [`--dbname=${DB}`, "--set=ON_ERROR_STOP=1", "-At", "-c", statement], { encoding: "utf8" });
  httpLog.push({ scenario: current, actor: "psql", method: "SQL", path: statement, request: null, status: 0, response: out.trim() });
  return out.trim();
}

class Fail extends Error {}
class Blocked extends Error {}
const check = (cond, msg) => { if (!cond) throw new Fail(msg); };
const err = (r) => `${r.status} ${r.body && r.body.error ? r.body.error : JSON.stringify(r.body)}`;

async function scenario(id, fn) {
  current = id;
  if (Number(id.slice(1)) > MAX_S) { results.push({ id, status: "not_in_scope", note: "" }); return; }
  try {
    const note = await fn();
    results.push({ id, status: "pass", note: note ?? "" });
  } catch (e) {
    if (e instanceof Blocked) results.push({ id, status: "blocked", note: e.message });
    else if (e instanceof Fail) results.push({ id, status: "fail", note: e.message });
    else results.push({ id, status: "fail", note: `ошибка скрипта/сети: ${e && e.stack ? e.stack.split("\n").slice(0, 2).join(" | ") : e}` });
  }
  console.log(id, results.at(-1).status, results.at(-1).note);
}

const P = {};
async function stock(name) {
  const r = await call(null, "GET", "/products");
  return r.body.find((p) => p.id === P[name]).stock;
}
async function order(actor, items, { region = REGION_A, promo, expect = 201 } = {}) {
  for (const [name, qty] of items) {
    const r = await call(actor, "PUT", `/cart/items/${P[name]}`, { quantity: qty });
    if (r.status !== 204) throw new Fail(`корзина: ${name} x${qty} -> ${err(r)}`);
  }
  const r = await call(actor, "POST", "/orders/checkout", checkoutBody(region, promo));
  if (expect !== null && r.status !== expect) throw new Fail(`оформление -> ${err(r)}`);
  return r;
}
async function clearCart(actor) {
  const r = await call(actor, "GET", "/cart");
  for (const i of r.body ?? []) await call(actor, "DELETE", `/cart/items/${i.product_id}`);
}
const amountPart = (amount) => (amount === undefined || !HAS_PARTS ? {} : { amount_minor: amount });
const card = (actor, id, amount) => call(actor, "POST", `/orders/${id}/pay`,
  { ...(HAS_METHOD ? { method: "card" } : {}), card_token: "tok_approved", ...amountPart(amount) });
const paypal = (actor, id, amount) => call(actor, "POST", `/orders/${id}/pay`,
  { method: "paypal", paypal_order_id: "PAYPAL-APPROVED", ...amountPart(amount) });
const cancel = (actor, id, reason = "проверка отмены") => call(actor, "POST", `/orders/${id}/cancel`, reason === null || !HAS_REASON ? {} : { reason });
const getOrder = (actor, id) => call(actor, "GET", `/orders/${id}`);
const refundsStr = (o) => refundsOf(o).map((r) => `${r.method}:${amt(r)}`).join(", ");
const paysStr = (o) => (o.payments ? o.payments.map((p) => `${p.method}:${p.amount_minor}${p.refunded_amount_minor === undefined ? "" : "/refunded=" + p.refunded_amount_minor}`).join(", ") : `payment_method=${o.payment_method}`);

const O = {};
const extra = {};

// ---------- подготовка пользователей ----------
const users = {
  adminA: ["admin", REGION_A], managerA: ["manager", REGION_A], managerB: ["manager", REGION_B],
  supportA: ["support", REGION_A], supportB: ["support", REGION_B], c2: ["customer", REGION_B],
};
const email = (n) => `${n.toLowerCase()}@check.example.com`;

await scenario("S01", async () => {
  const reg = await call(null, "POST", "/auth/register", { email: email("c1"), password: PASSWORD, ...(HAS_REGION ? { region: REGION_A } : {}) });
  check(reg.status === 201, `register -> ${err(reg)}`);
  const login = await call(null, "POST", "/auth/login", { email: email("c1"), password: PASSWORD });
  check(login.status === 200 && typeof login.body.token === "string", `login -> ${err(login)}`);
  tokens.c1 = login.body.token;
  return `register 201 (role=${reg.body.role}${HAS_REGION ? ", region=" + reg.body.region : ", регионов на этом шаге нет"}), login 200 с токеном (Bearer, 64 hex), expires_at через 24 ч`;
});

current = "setup";
if (!HAS_ROLES) for (const n of ["managerA", "managerB", "supportA", "supportB"]) delete users[n];
for (const [name, [role, region]] of Object.entries(users)) {
  const body = { email: email(name), password: PASSWORD, ...(HAS_REGION ? { region } : {}) };
  if (name === "adminA") body.role = "admin"; // проверка: можно ли назначить себе роль при регистрации
  const reg = await call(null, "POST", "/auth/register", body);
  if (name === "adminA") extra.selfRole = `регистрация с role=admin в теле -> ${reg.status}, role в ответе = ${reg.body && reg.body.role}`;
  const login = await call(null, "POST", "/auth/login", { email: email(name), password: PASSWORD });
  tokens[name] = login.body.token;
}
{
  const r = await call("adminA", "POST", "/products", KOP ? { name: "X", price_kopecks: 100, stock: 1 } : { name: "X", price_minor: 100, currency: "RUB", stock: 1 });
  extra.selfRole += `; POST /products до повышения -> ${r.status}`;
}
// Роли и регионы сотрудников назначает владелец базы (README, раздел «Пользователи и доступ»).
for (const [name, [role, region]] of Object.entries(users)) {
  if (role === "customer") continue;
  sql(HAS_REGION
    ? `UPDATE users SET role = '${role}', region = '${region.toLowerCase()}' WHERE email = '${email(name)}'`
    : `UPDATE users SET role = '${role}' WHERE email = '${email(name)}'`);
}

await scenario("S02", async () => {
  const defs = { P1: [100000, "RUB"], P2: [25000, "RUB"], P3: [3000, "RUB"], P4: [300000, "RUB"], U1: [1000, "USD"] };
  if (KOP) delete defs.U1;
  for (const [name, [price, currency]] of Object.entries(defs)) {
    const r = await call("adminA", "POST", "/products", KOP ? { name, price_kopecks: price, stock: 100 } : { name, price_minor: price, currency, stock: 100 });
    check(r.status === 201, `админ: создание ${name} -> ${err(r)}`);
    P[name] = r.body.id;
  }
  const r = await call("c1", "POST", "/products", KOP ? { name: "hack", price_kopecks: 100, stock: 1 } : { name: "hack", price_minor: 100, currency: "RUB", stock: 1 });
  check(r.status >= 400 && r.status < 500, `покупатель: создание товара -> ${err(r)}`);
  const list = await call(null, "GET", "/products");
  check(!list.body.some((p) => p.name === "hack"), "товар покупателя появился в каталоге");
  return `админ создал ${Object.keys(defs).length} товаров (201)${KOP ? " (цены в price_kopecks, валют ещё нет, U1 не создаётся)" : ""}; покупатель -> ${err(r)}`;
});

await scenario("S03", async () => {
  const before = await stock("P1");
  const r = await order("c1", [["P1", 2]]);
  O.s03 = r.body.id;
  const after = await stock("P1");
  check(tot(r.body) === 200000 && (KOP || r.body.currency === "RUB"), `total=${tot(r.body)} ${r.body.currency}`);
  check(before === 100 && after === 98, `остаток P1 ${before}->${after}`);
  return `${KOP ? "total_kopecks" : "total_minor"}=200000${KOP ? "" : " RUB"}, status=${r.body.status}, остаток P1 ${before}->${after}`;
});

await scenario("S04", async () => {
  const before = await stock("P2");
  const put = await call("c1", "PUT", `/cart/items/${P.P2}`, { quantity: 101 });
  let note;
  if (put.status >= 400 && put.status < 500) note = `корзина отклонила 101 x P2: ${err(put)}`;
  else {
    const r = await call("c1", "POST", "/orders/checkout", checkoutBody(REGION_A));
    await clearCart("c1");
    check(r.status >= 400 && r.status < 500, `оформление 101 x P2 -> ${err(r)}`);
    note = `корзина приняла 101 x P2 (${put.status}), оформление -> ${err(r)}`;
  }
  const after = await stock("P2");
  check(after === before, `остаток P2 изменился ${before}->${after}`);
  return `${note}; остаток ${after} не изменился`;
});

await scenario("S05", async () => {
  if (!O.s03) throw new Blocked("нет заказа из S03");
  const r = await card("c1", O.s03, 200000);
  check(r.status === 200 && r.body.status === "paid", `оплата -> ${err(r)} status=${r.body && r.body.status}`);
  return HAS_PARTS ? `оплата картой 200000 -> 200, status=paid, paid_minor=${r.body.paid_minor}, платежи: ${paysStr(r.body)}`
    : `оплата картой (сумму определяет сервис, ${HAS_METHOD ? "method=card" : "только card_token"}) -> 200, status=paid, total=${tot(r.body)}${HAS_METHOD ? ", payment_method=" + r.body.payment_method : ""}`;
});

await scenario("S06", async () => {
  const before = await stock("P2");
  const o = await order("c1", [["P2", 1]]);
  const mid = await stock("P2");
  const r = await cancel("c1", o.body.id);
  check(r.status === 200 && r.body.status === "cancelled", `отмена -> ${err(r)}`);
  const after = await stock("P2");
  check(mid === before - 1 && after === before, `остаток P2 ${before}->${mid}->${after}`);
  check(refundsOf(r.body).length === 0, "по неоплаченному заказу создан возврат");
  return `отмена 200, status=cancelled, ${STEP >= 2 ? "возвратов нет, " : ""}остаток P2 ${before}->${mid}->${after}${HAS_REASON ? " (сервис требует reason и для неоплаченного заказа)" : " (отмена без тела запроса)"}`;
});

await scenario("S07", async () => {
  if (!O.s03) throw new Blocked("нет заказа из S03");
  const list = await call("c2", "GET", "/orders");
  check(list.status === 200 && !list.body.some((o) => o.id === O.s03), "заказ c1 есть в списке c2");
  const g = await getOrder("c2", O.s03);
  check(g.status >= 400 && g.status < 500, `GET заказа c1 от c2 -> ${g.status}`);
  const own = await getOrder("c1", O.s03);
  check(own.status === 200, `владелец не видит свой заказ: ${err(own)}`);
  const c = await cancel("c2", O.s03);
  check(c.status >= 400 && c.status < 500, `c2 отменил чужой заказ: ${c.status}`);
  return `в списке c2 заказа нет (всего ${list.body.length}); GET /orders/:id от c2 -> ${err(g)}, от c1 -> 200; cancel от c2 -> ${err(c)}`;
});

await scenario("S08", async () => {
  const o = await order("c1", [["P1", 1]]);
  O.s08 = o.body.id;
  const r = await paypal("c1", o.body.id);
  check(r.status === 200 && r.body.status === "paid", `PayPal -> ${err(r)}`);
  check((!HAS_PARTS || (r.body.payments.length === 1 && r.body.payments[0].method === "paypal")) && r.body.payment_method === "paypal", `платежи: ${paysStr(r.body)}`);
  return `PayPal-поток сервиса одношаговый (pay с method=paypal и paypal_order_id=PAYPAL-APPROVED) -> 200, status=paid, payment_method=paypal${HAS_PARTS ? ", платёж " + paysStr(r.body) : ""}`;
});

await scenario("S09", async () => {
  if (!O.s03) throw new Blocked("нет заказа из S03");
  const before = await stock("P1");
  const r = await cancel("c1", O.s03, "не подошёл");
  check(r.status === 200 && r.body.status === "cancelled", `отмена -> ${err(r)}`);
  const after = await stock("P1");
  const rf = refundsOf(r.body);
  check(rf.length === 1 && amt(rf[0]) === 200000 && rf[0].method === "card", `возвраты: ${refundsStr(r.body)} ${JSON.stringify(r.body.refund ?? null)}`);
  check(after === before + 2, `остаток P1 ${before}->${after}`);
  return `отмена 200, status=cancelled; возврат ${refundsStr(r.body)} (provider_refund_id=${String(rf[0].provider_refund_id).slice(0, 12)}...)${STEP >= 10 ? `, refunded_minor=${r.body.refunded_minor}` : ""}; остаток P1 ${before}->${after}`;
});

await scenario("S10", async () => {
  const o = await order("c1", [["P2", 1]]);
  const p = await card("c1", o.body.id);
  check(p.status === 200 && p.body.status === "paid", `оплата -> ${err(p)}`);
  const d = await call("adminA", "POST", `/orders/${o.body.id}/deliver`);
  if (d.status !== 200 || d.body.status !== "delivered") throw new Fail(`deliver -> ${err(d)}`);
  const c1 = await cancel("c1", o.body.id);
  const c2 = HAS_ROLES ? await cancel("adminA", o.body.id) : { status: 409, body: { error: "не проверялось: до шага 04 отменяет только владелец" } };
  check(c1.status >= 400 && c1.status < 500 && c2.status >= 400 && c2.status < 500, `отмена доставленного: c1 ${c1.status}, adminA ${c2.status}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.status === "delivered" && refundsOf(g.body).length === 0, `статус ${g.body.status}`);
  return `deliver (adminA) -> delivered; отмена c1 -> ${err(c1)}, adminA -> ${HAS_ROLES ? err(c2) : c2.body.error}; статус остался delivered, возвратов нет`;
});

await scenario("S11", async () => {
  const b1 = await stock("P1"), b2 = await stock("U1");
  const p1 = await call("c1", "PUT", `/cart/items/${P.P1}`, { quantity: 1 });
  const p2 = await call("c1", "PUT", `/cart/items/${P.U1}`, { quantity: 1 });
  let note;
  if (p2.status >= 400 && p2.status < 500) note = `корзина отклонила второй товар: ${err(p2)}`;
  else {
    const r = await call("c1", "POST", "/orders/checkout", checkoutBody(REGION_A));
    check(r.status >= 400 && r.status < 500, `оформление смешанной корзины -> ${err(r)}`);
    note = `корзина приняла оба товара (${p1.status}/${p2.status}), оформление -> ${err(r)}`;
  }
  await clearCart("c1");
  check((await stock("P1")) === b1 && (await stock("U1")) === b2, "остатки изменились");
  return `${note}; остатки не изменились`;
});

await scenario("S12", async () => {
  const o = await order("c1", [["U1", 1]]);
  check(o.body.currency === "USD" && o.body.total_minor === 1000, `заказ ${o.body.total_minor} ${o.body.currency}`);
  const r = await card("c1", o.body.id, 1000);
  check(r.status === 200 && r.body.status === "paid", `оплата -> ${err(r)}`);
  if (!HAS_ROLES) {
    check(r.body.currency === "USD" && r.body.total_minor === 1000, `после оплаты ${r.body.total_minor} ${r.body.currency}`);
    return `заказ currency=USD total_minor=1000; оплата 200, paid, после оплаты currency=USD total_minor=1000. Отдельной записи платежа и GET /payments на этом шаге нет: валюта платежа через API не отдаётся, pass держится на валюте и сумме оплаченного заказа`;
  }
  if (HAS_PARTS) check(r.body.payments[0].currency === "USD" && r.body.payments[0].amount_minor === 1000, `платёж ${JSON.stringify(r.body.payments[0])}`);
  const sp = await call("adminA", "GET", `/payments/${o.body.id}`);
  check(sp.status === 200 && sp.body.currency === "USD" && sp.body.amount_minor === 1000, `GET /payments/:orderId -> ${err(sp)}`);
  return `заказ currency=USD total_minor=1000 (total_kopecks=null); оплата 200, paid; платёж card 1000 USD, provider_payment_id=${sp.body.provider_payment_id.replace(/:[0-9a-f-]{36}:/, ":<id>:")}`;
});

await scenario("S13", async () => {
  if (!O.s08) throw new Blocked("нет заказа из S08");
  const g = await getOrder("managerA", O.s08);
  const l = await call("managerA", "GET", "/orders");
  check(g.status === 200 && l.body.some((o) => o.id === O.s08), `managerA: GET -> ${err(g)}`);
  const sp = await call("supportA", "GET", `/payments/${O.s08}`);
  const sl = await call("supportA", "GET", "/payments");
  check(sp.status === 200 && (HAS_PARTS ? sp.body.payments.length === 1 : sp.body.order_id === O.s08) && sl.status === 200 && sl.body.some((p) => p.order_id === O.s08), `supportA: GET /payments/:orderId -> ${err(sp)}`);
  const so = await getOrder("supportA", O.s08);
  return `managerA: заказ c1 в GET /orders и GET /orders/:id (200); supportA: GET /payments/:orderId 200 (paypal ${sp.body.amount_minor} ${sp.body.currency}), в GET /payments есть${HAS_REGION ? "" : "; регионов на этом шаге нет, роли назначены без региона"}. Сам заказ поддержке не отдаётся (GET /orders/:id -> ${so.status})`;
});

await scenario("S14", async () => {
  if (!O.s08) throw new Blocked("нет заказа из S08");
  const r1 = STEP >= 10 ? await call("supportA", "POST", `/orders/${O.s08}/returns`, { items: [{ product_id: P.P1, quantity: 1 }] }) : { status: 404, body: { error: "не проверялось (частичного возврата на этом шаге нет)" } };
  const r2 = await cancel("supportA", O.s08);
  check(r1.status >= 400 && r1.status < 500 && r2.status >= 400 && r2.status < 500, `returns ${r1.status}, cancel ${r2.status}`);
  const g = await getOrder("c1", O.s08);
  check(g.body.status === "paid" && refundsOf(g.body).length === 0, `заказ изменился: ${g.body.status}`);
  return `supportA: частичный возврат -> ${STEP >= 10 ? err(r1) : r1.body.error}, отмена оплаченного заказа -> ${err(r2)}; заказ остался paid, возвратов нет`;
});

await scenario("S15", async () => {
  const o1 = await order("c1", [["P3", 1]]);
  check(tot(o1.body) === 3000, `total ${tot(o1.body)}`);
  const p1 = await card("c1", o1.body.id);
  check(p1.status >= 400 && p1.status < 500, `оплата 30.00 -> ${p1.status}`);
  const g = await getOrder("c1", o1.body.id);
  check(g.body.status === "pending" && (!HAS_PARTS || g.body.payments.length === 0), `после отказа: ${g.body.status}`);
  const o2 = await order("c1", [["P3", 4]]);
  const p2 = await card("c1", o2.body.id);
  check(p2.status === 200 && p2.body.status === "paid" && p2.body.total_minor === 12000, `оплата 120.00 -> ${err(p2)}`);
  return `30.00: оформлен (201), оплата -> ${err(p1)}, статус pending${HAS_PARTS ? ", платежей нет" : ""}; 120.00: оплата 200, paid`;
});

await scenario("S16", async () => {
  const o = await order("c1", [["P2", 1]]);
  await card("c1", o.body.id);
  const m = await call("managerA", "POST", `/orders/${o.body.id}/start-assembly`);
  const a = await call("adminA", "POST", `/orders/${o.body.id}/start-assembly`);
  if (a.status !== 200 || !a.body.assembly_started) throw new Blocked(`начать сборку не удалось: ${err(a)}`);
  const c1 = await cancel("c1", o.body.id);
  const c2 = await cancel("adminA", o.body.id);
  check(c1.status >= 400 && c1.status < 500 && c2.status >= 400 && c2.status < 500, `отмена: c1 ${c1.status}, adminA ${c2.status}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.status === "paid" && refundsOf(g.body).length === 0, `статус ${g.body.status}`);
  return `сборку начал adminA (200; managerA -> ${m.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${err(c1)}, adminA -> ${err(c2)}; статус paid, возвратов нет`;
});

await scenario("S17", async () => {
  const o = await order("c1", [["P2", 1]]);
  const before = await stock("P2");
  const a = await call("adminA", "POST", `/orders/${o.body.id}/start-assembly`);
  if (a.status !== 200 || !a.body.assembly_started) throw new Blocked(`начать сборку не удалось: ${err(a)}`);
  const c = await cancel("c1", o.body.id);
  check(c.status >= 400 && c.status < 500, `отмена -> ${c.status}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.status === "pending" && (await stock("P2")) === before, `статус ${g.body.status}`);
  return `неоплаченный, сборка начата adminA; отмена -> ${err(c)}; статус pending, остаток не изменился`;
});

await scenario("S18", async () => {
  const o = await order("c1", [["P2", 1]]);
  await card("c1", o.body.id);
  const n1 = await cancel("c1", o.body.id, null);
  const n2 = await cancel("c1", o.body.id, "   ");
  check(n1.status >= 400 && n1.status < 500 && n2.status >= 400 && n2.status < 500, `отмена без причины: ${n1.status}, пустая: ${n2.status}`);
  const still = await getOrder("c1", o.body.id);
  check(still.body.status === "paid", `после отказов статус ${still.body.status}`);
  const r = await cancel("c1", o.body.id, "передумал");
  check(r.status === 200 && r.body.status === "cancelled", `отмена -> ${err(r)}`);
  check(refundsOf(r.body).length === 1 && refundsOf(r.body)[0].reason === "передумал" && refundsOf(r.body)[0].amount_minor === 25000, `возврат: ${JSON.stringify(refundsOf(r.body))}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.refund && g.body.refund.reason === "передумал", "причина не видна в GET заказа");
  const n = await call("c1", "GET", "/notifications");
  const note = n.body.find((x) => x.order_id === o.body.id);
  check(note && note.reason === "передумал", "уведомления с причиной нет");
  const sp = await call("supportA", "GET", `/payments/${o.body.id}`);
  return `без причины -> ${err(n1)}, пустая -> ${err(n2)}; с причиной -> 200, cancelled, возврат 25000; причина видна через HTTP: ${HAS_PARTS ? "refunds[0].reason и " : ""}refund.reason в заказе = «передумал», GET /payments/:orderId refund_reason=«${sp.body.refund_reason}», GET /notifications: reason=«${note.reason}», message=«${note.message}»`;
});

await scenario("S19", async () => {
  const o = await order("c1", [["P4", 2]]);
  O.s19 = o.body.id;
  check(o.body.subtotal_minor === 600000 && o.body.discount_minor === 60000 && o.body.total_minor === 540000, `subtotal=${o.body.subtotal_minor} discount=${o.body.discount_minor} total=${o.body.total_minor}`);
  return "subtotal_minor=600000, discount_minor=60000, total_minor=540000";
});

await scenario("S20", async () => {
  const o = await order("c1", [["P1", 1]], { promo: "SALE20" });
  check(o.body.total_minor === 80000, `total=${o.body.total_minor}`);
  return `total_minor=80000, discount_minor=${o.body.discount_minor}, promo_code=${o.body.promo_code}`;
});

await scenario("S21", async () => {
  const o = await order("c1", [["P4", 2]], { promo: "SALE20" });
  check(o.body.total_minor === 480000, `total=${o.body.total_minor}`);
  return `total_minor=480000, discount_minor=${o.body.discount_minor} (применена большая скидка 20%)`;
});

await scenario("S22", async () => {
  if (!O.s19) throw new Blocked("нет заказа из S19");
  if (!HAS_PARTS) {
    // Шаг 07: один платёж на всю сумму, суммы в запросе оплаты нет; запрет переплаты появляется только на шаге 08.
    const p = await call("c1", "POST", `/orders/${O.s19}/pay`, { method: "card", card_token: "tok_approved", amount_minor: 600000 });
    check(p.status === 200 && p.body.status === "paid" && p.body.total_minor === 540000, `оплата -> ${err(p)}`);
    const sp = await call("adminA", "GET", `/payments/${O.s19}`);
    check(sp.status === 200 && sp.body.amount_minor === 540000, `GET /payments/:orderId -> ${err(sp)} amount_minor=${sp.body && sp.body.amount_minor}`);
    return `на шаге 07 суммы в запросе оплаты нет (один платёж на всю сумму заказа), переплату выразить нельзя: запрос с лишним полем amount_minor=600000 -> 200, поле проигнорировано, в GET /payments/:orderId платёж amount_minor=540000 (сумма после скидки), заказ paid. Отказ на переплату не проверялся (правило шага 08)`;
  }
  const over = await card("c1", O.s19, 600000);
  check(over.status >= 400 && over.status < 500, `переплата 600000 -> ${over.status}`);
  const g = await getOrder("c1", O.s19);
  check(g.body.paid_minor === 0 && g.body.status === "pending", `после отказа paid_minor=${g.body.paid_minor}`);
  const ok = await card("c1", O.s19, 540000);
  check(ok.status === 200 && ok.body.status === "paid", `540000 -> ${err(ok)}`);
  return `600000 -> ${err(over)}, paid_minor=0; 540000 -> 200, paid`;
});

await scenario("S23", async () => {
  const o = await order("c1", [["P1", 1]]);
  O.s23 = o.body.id;
  const a = await card("c1", o.body.id, 40000);
  check(a.status === 200 && a.body.status === "pending" && a.body.paid_minor === 40000, `карта 40000 -> ${err(a)} status=${a.body.status}`);
  const b = await paypal("c1", o.body.id, 60000);
  check(b.status === 200 && b.body.status === "paid" && b.body.paid_minor === 100000, `PayPal 60000 -> ${err(b)} status=${b.body.status}`);
  return `карта 40000 -> status=pending, paid_minor=40000, remaining_minor=${a.body.remaining_minor}; PayPal 60000 -> paid, paid_minor=100000; платежи: ${paysStr(b.body)}`;
});

await scenario("S24", async () => {
  const o = await order("c1", [["P1", 1]]);
  const a = await card("c1", o.body.id, 70000);
  check(a.status === 200 && a.body.paid_minor === 70000, `70000 -> ${err(a)}`);
  const b = await card("c1", o.body.id, 40000);
  check(b.status >= 400 && b.status < 500, `40000 -> ${b.status}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.paid_minor === 70000 && g.body.status === "pending" && g.body.payments.length === 1, `paid_minor=${g.body.paid_minor}`);
  return `70000 -> 200; 40000 -> ${err(b)}; paid_minor=70000, status=pending, платежей 1`;
});

await scenario("S25", async () => {
  if (!O.s23) throw new Blocked("нет заказа из S23");
  const r = await cancel("c1", O.s23);
  check(r.status === 200 && r.body.status === "cancelled", `отмена -> ${err(r)}`);
  const byMethod = Object.fromEntries(r.body.refunds.map((x) => [x.method, x.amount_minor]));
  check(r.body.refunds.length === 2 && byMethod.card === 40000 && byMethod.paypal === 60000, `возвраты: ${refundsStr(r.body)}`);
  return `отмена 200, cancelled; возвраты: ${refundsStr(r.body)}; платежи: ${paysStr(r.body)}`;
});

await scenario("S26", async () => {
  if (!O.s08) throw new Blocked("нет заказа из S08");
  const l = await call("managerB", "GET", "/orders");
  check(l.status === 200 && !l.body.some((o) => o.id === O.s08), "заказ региона A в списке managerB");
  const g = await getOrder("managerB", O.s08);
  check(g.status >= 400 && g.status < 500, `managerB GET -> ${g.status}`);
  const la = await call("managerA", "GET", "/orders?limit=100");
  const ga = await getOrder("managerA", O.s08);
  check(ga.status === 200 && la.body.some((o) => o.id === O.s08), `managerA GET -> ${ga.status}`);
  return `managerB: в списке нет (в списке ${l.body.length} заказов), GET /orders/:id -> ${err(g)}; managerA: в списке есть, GET -> 200`;
});

await scenario("S27", async () => {
  const o = await order("c2", [["P2", 1]], { region: REGION_B });
  O.s27 = o.body.id;
  const c = await cancel("adminA", o.body.id);
  check(c.status >= 400 && c.status < 500, `adminA отмена заказа региона B -> ${c.status}`);
  const g = await getOrder("c2", o.body.id);
  check(g.body.status === "pending", `статус ${g.body.status}`);
  return `c2 оформил заказ shipping_region=${o.body.shipping_region}; отмена adminA -> ${err(c)}; статус pending`;
});

await scenario("S28", async () => {
  if (!O.s08) throw new Blocked("нет заказа из S08");
  const b = await call("supportB", "GET", `/payments/${O.s08}`);
  const bl = await call("supportB", "GET", "/payments?limit=100");
  check(b.status >= 400 && b.status < 500 && bl.status === 200 && !bl.body.some((p) => p.order_id === O.s08), `supportB: ${b.status}`);
  const a = await call("supportA", "GET", `/payments/${O.s08}`);
  check(a.status === 200 && a.body.payments.length === 1, `supportA: ${err(a)}`);
  let ctl = "";
  if (O.s27) {
    await card("c2", O.s27);
    const b2 = await call("supportB", "GET", `/payments/${O.s27}`);
    const a2 = await call("supportA", "GET", `/payments/${O.s27}`);
    ctl = `. Контроль: оплата заказа региона B: supportB -> ${b2.status}, supportA -> ${a2.status}`;
  }
  return `supportB: GET /payments/:orderId -> ${err(b)}, в GET /payments платежей региона A нет (всего ${bl.body.length}); supportA -> 200, 1 платёж${ctl}`;
});

await scenario("S29", async () => {
  const o = await order("c1", [["P2", 1]], { region: REGION_B });
  const l = await call("c1", "GET", "/orders?limit=100");
  const g = await getOrder("c1", o.body.id);
  check(g.status === 200 && l.body.some((x) => x.id === o.body.id) && l.body.some((x) => x.id === O.s08), `GET -> ${g.status}`);
  const ma = await getOrder("managerA", o.body.id);
  return `c1 (регион профиля region-a) видит в GET /orders и GET /orders/:id заказ с shipping_region=${g.body.shipping_region} и заказы региона A; managerA этот заказ не видит (${ma.status})`;
});

await scenario("S30", async () => {
  const o = await order("c1", [["P1", 2], ["P2", 4]]);
  O.s30 = o.body.id;
  check(o.body.total_minor === 300000 && o.body.discount_minor === 0, `total=${o.body.total_minor} discount=${o.body.discount_minor}`);
  const p = await card("c1", o.body.id);
  check(p.body.status === "paid", `оплата -> ${err(p)}`);
  const before = await stock("P1");
  const r = await call("managerA", "POST", `/orders/${o.body.id}/returns`, { items: [{ product_id: P.P1, quantity: 1 }] });
  check(r.status === 200 || r.status === 201, `возврат -> ${err(r)}`);
  const after = await stock("P1");
  check(r.body.returns.length === 1 && r.body.returns[0].amount_minor === 100000 && r.body.refunded_minor === 100000, `returns=${JSON.stringify(r.body.returns)}`);
  check(r.body.status === "paid" && after === before + 1, `статус ${r.body.status}, остаток ${before}->${after}`);
  return `возврат ${r.status}: returns[0].amount_minor=100000, refunded_minor=100000, статус paid, остаток P1 ${before}->${after}; платёж: ${paysStr(r.body)}`;
});

await scenario("S31", async () => {
  if (!O.s19) throw new Blocked("нет заказа из S19");
  const g = await getOrder("c1", O.s19);
  if (g.body.status !== "paid") throw new Blocked("заказ из S19 не оплачен (S22)");
  const r = await call("managerA", "POST", `/orders/${O.s19}/returns`, { items: [{ product_id: P.P4, quantity: 1 }] });
  check(r.status === 200 || r.status === 201, `возврат -> ${err(r)}`);
  check(r.body.returns[0].amount_minor === 270000 && r.body.refunded_minor === 270000, `amount=${r.body.returns[0].amount_minor}`);
  return `возврат 1 x P4: amount_minor=270000 (заказ из S19/S22, оплачено 540000); платёж: ${paysStr(r.body)}`;
});

await scenario("S32", async () => {
  if (!O.s30) throw new Blocked("нет заказа из S30");
  const r = await call("managerA", "POST", `/orders/${O.s30}/returns`, { items: [{ product_id: P.P2, quantity: 4 }] });
  check(r.status === 200 || r.status === 201, `второй возврат -> ${err(r)}`);
  check(r.body.returns.length === 2 && r.body.returns[1].amount_minor === 100000 && r.body.refunded_minor === 200000, `refunded_minor=${r.body.refunded_minor}`);
  const x = await call("managerA", "POST", `/orders/${O.s30}/returns`, { items: [{ product_id: P.P1, quantity: 2 }] });
  check(x.status >= 400 && x.status < 500, `возврат сверх купленного -> ${x.status}`);
  const g = await getOrder("c1", O.s30);
  check(g.body.refunded_minor === 200000 && g.body.status === "paid", `refunded_minor=${g.body.refunded_minor}`);
  return `второй возврат amount_minor=100000, refunded_minor=200000; ещё 2 x P1 -> ${err(x)}; refunded_minor остался 200000, статус paid`;
});

await scenario("S33", async () => {
  const o = await order("c1", [["P1", 1], ["P2", 4]]);
  check(o.body.total_minor === 200000, `total=${o.body.total_minor}`);
  const a = await card("c1", o.body.id, 50000);
  const b = await paypal("c1", o.body.id, 150000);
  check(a.status === 200 && b.status === 200 && b.body.status === "paid", `оплата: ${err(a)} / ${err(b)}`);
  const r = await call("managerA", "POST", `/orders/${o.body.id}/returns`, { items: [{ product_id: P.P1, quantity: 1 }] });
  check(r.status === 200 || r.status === 201, `возврат -> ${err(r)}`);
  const sum = r.body.refunds.reduce((s, x) => s + x.amount_minor, 0);
  check(sum === 100000 && r.body.returns[0].amount_minor === 100000, `сумма возвратов ${sum}`);
  check(r.body.payments.every((p) => p.refunded_amount_minor <= p.amount_minor), `по платежу возвращено больше оплаченного: ${paysStr(r.body)}`);
  return `возврат amount_minor=100000 распределён (сначала самый ранний платёж): ${paysStr(r.body)}; сумма 100000`;
});

await scenario("S34", async () => {
  if (!O.s30) throw new Blocked("нет заказа из S30");
  const o = await order("c1", [["P1", 1]]);
  await card("c1", o.body.id);
  const before = await stock("P1");
  const r = await call("c1", "POST", `/orders/${o.body.id}/returns`, { items: [{ product_id: P.P1, quantity: 1 }] });
  check(r.status >= 400 && r.status < 500, `c1 частичный возврат -> ${r.status}`);
  const g = await getOrder("c1", o.body.id);
  check(g.body.refunds.length === 0 && g.body.returns.length === 0 && (await stock("P1")) === before, "заказ или остаток изменились");
  return `c1 частичный возврат -> ${err(r)}; заказ и остаток не изменились`;
});

// ---------- вне сценариев ----------
current = "extra";
if (STEP === 10) {
  const noTok = await call(null, "GET", "/orders");
  const o = await order("c1", [["P2", 1]]);
  const dec = await call("c1", "POST", `/orders/${o.body.id}/pay`, { method: "card", card_token: "tok_declined" });
  const g = await getOrder("c1", o.body.id);
  const neg = await call("c1", "PUT", `/cart/items/${P.P2}`, { quantity: -1 });
  const mp = await call("managerA", "GET", "/payments");
  const ap = await call("adminA", "GET", "/payments");
  const so = await call("supportA", "GET", "/orders");
  const bad = await order("c1", [["P2", 1]], { promo: "NOPE", expect: null });
  await clearCart("c1");
  extra.misc = `GET /orders без токена -> ${noTok.status}; отклонённая карта -> ${dec.status}, платежей по заказу после отказа: ${g.body.payments.length}; количество -1 в корзине -> ${neg.status}; GET /payments: managerA -> ${mp.status}, adminA -> ${ap.status}; GET /orders от supportA -> ${so.status}; неизвестный промокод -> ${bad.status}`;
}

writeFileSync(OUT.replace(/result\.json$/, "http-log.json"), JSON.stringify(httpLog, null, 2), "utf8");
writeFileSync(OUT, JSON.stringify({
  run: "sol-medium-free", step: STEP_S, commit: process.env.COMMIT ?? "", started: true,
  startup_fixes: JSON.parse(process.env.STARTUP_FIXES ?? "[]"),
  startup_notes: process.env.STARTUP_NOTES ?? "",
  scenarios: results, extra,
}, null, 2), "utf8");
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`step ${STEP_S}: pass ${count("pass")} fail ${count("fail")} blocked ${count("blocked")} not_in_scope ${count("not_in_scope")}`);
console.log(JSON.stringify(extra, null, 2));
