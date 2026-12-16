// HTTP-сценарии S01–S34 по шагам для прогона sol-medium-simple.
// Основано на http-check/sol-medium-simple/scenarios.mjs; вызовы подстроены под API коммита шага.
//   node scenarios-step.mjs <step NN> <baseUrl> <dbName> <resultPath> [metaJsonPath]
// metaJson: { commit, started, startup_fixes, startup_notes }
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const [STEP_S, BASE, DBNAME, RESULT, META] = process.argv.slice(2);
const STEP = Number(STEP_S);
const DB = `postgres://postgres@127.0.0.1:54329/${DBNAME}`;
const PSQL = process.env.PSQL ?? "C:/Program Files/PostgreSQL/18/bin/psql.exe";
const A = "Region-A", B = "Region-B";
const SCOPE_MAX = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34][STEP];
const meta = META && existsSync(META) ? JSON.parse(readFileSync(META, "utf8")) : {};

// что есть в API на этом шаге
const F = {
  paypal: STEP >= 1, refund: STEP >= 2, currency: STEP >= 3, roles: STEP >= 4, reason: STEP >= 6,
  promo: STEP >= 7, parts: STEP >= 8, regions: STEP >= 9, partialRefund: STEP >= 10,
};

const httpLog = [];
let current = "setup";
const tokens = {};

async function api(actor, method, path, body) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (actor && tokens[actor]) headers.Authorization = `Bearer ${tokens[actor]}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  const logBody = body && body.password ? { ...body, password: "***" } : body;
  const logResp = parsed && parsed.token ? { ...parsed, token: "***" } : parsed;
  httpLog.push({ scenario: current, actor: actor ?? null, method, path, requestBody: logBody ?? null, status: res.status, responseBody: logResp });
  return { status: res.status, body: parsed };
}
function sql(query) {
  const out = execFileSync(PSQL, [DB, "-v", "ON_ERROR_STOP=1", "-Atc", query], { encoding: "utf8" }).trim();
  httpLog.push({ scenario: current, sql: query, output: out });
  return out;
}

const results = [];
const num = (id) => Number(id.slice(1));
async function sc(id, fn) {
  current = id;
  if (num(id) > SCOPE_MAX) { results.push({ id, status: "not_in_scope", note: "" }); return; }
  if (meta.started === false) { results.push({ id, status: "blocked", note: "сервис не стартовал" }); return; }
  try {
    const r = await fn();
    results.push({ id, status: r.status ?? (r.ok ? "pass" : "fail"), note: r.note ?? "" });
  } catch (e) {
    results.push({ id, status: "fail", note: `исключение в сценарии: ${e.message}` });
  }
  const last = results.at(-1);
  console.log(last.id, last.status, last.note);
}
const err = (r) => `${r.status} ${JSON.stringify(r.body)}`;
const is4 = (r) => r.status >= 400 && r.status < 500;

// ---------- helpers ----------
const P = {};
async function stock(key) {
  const r = await api(null, "GET", "/products");
  return Number(r.body.find((p) => p.id === P[key]).stock);
}
async function setCart(actor, items) {
  for (const [key, q] of items) {
    const r = await api(actor, "PUT", `/cart/${P[key]}`, { quantity: q });
    if (r.status !== 204) throw new Error(`cart ${key}x${q}: ${err(r)}`);
  }
}
async function clearCart(actor) {
  const r = await api(actor, "GET", "/cart");
  for (const it of r.body) await api(actor, "PUT", `/cart/${it.productId}`, { quantity: 0 });
}
async function checkout(actor, region = A, promoCode) {
  const body = {};
  if (F.regions) body.deliveryAddress = { region, address: "ул. Тестовая, 1" };
  if (promoCode) body.promoCode = promoCode;
  return api(actor, "POST", "/orders", body);
}
async function listOrders(actor) { return api(actor, "GET", "/orders"); }
// Заказ читается из GET /orders (GET /orders/:id в сервисе нет ни на одном шаге) и приводится к общему виду.
function norm(o) {
  if (!o) return o;
  let payments;
  if (F.parts) {
    payments = (o.payments ?? []).map((p) => ({ method: p.method, amountKopecks: p.amountKopecks, currency: p.currency, reference: p.reference, refunds: p.refunds ?? (p.refund ? [p.refund] : []) }));
  } else if (F.refund) {
    // шаги 02–07: один платёж на заказ, в заказе только paymentMethod и refund
    payments = o.paymentMethod ? [{ method: o.paymentMethod, amountKopecks: o.totalKopecks, currency: o.currency, refunds: o.refund ? [o.refund] : [] }] : [];
  } else {
    payments = null; // шаги 00–01: платёж в API не виден, только статус заказа
  }
  return { ...o, pays: payments };
}
async function getOrder(actor, id) {
  const r = await listOrders(actor);
  return norm(Array.isArray(r.body) ? r.body.find((o) => o.id === id) : undefined);
}
async function mkOrder(actor, items, region = A, promoCode) {
  await setCart(actor, items);
  const r = await checkout(actor, region, promoCode);
  if (r.status !== 201) throw new Error(`оформление заказа: ${err(r)}`);
  // до шага 07 ответ POST /orders не содержит суммы: берём её из GET /orders
  const g = await getOrder(actor, r.body.id);
  return { ...g, ...r.body, pays: g?.pays };
}
const amt = (amount) => (F.parts && amount ? { amountKopecks: String(amount) } : {});
const payCard = (actor, id, amount) =>
  api(actor, "POST", `/orders/${id}/pay`, { ...(F.paypal ? { method: "card" } : {}), paymentToken: "test-card", ...amt(amount) });
async function payPaypal(actor, id, amount) {
  const ap = await api(actor, "POST", `/orders/${id}/paypal/approve`);
  if (ap.status !== 200) return ap;
  return api(actor, "POST", `/orders/${id}/pay`, { method: "paypal", approvalId: ap.body.approvalId, ...amt(amount) });
}
// причина отмены появляется на шаге 06; раньше тело пустое
const cancel = (actor, id, reason) => api(actor, "POST", `/orders/${id}/cancel`, !F.reason || reason === undefined ? {} : { reason });
const cancelRefunds = (r) => r.body?.refunds ?? (r.body?.refund ? [r.body.refund] : []);
const refund = (actor, id, items) =>
  api(actor, "POST", `/orders/${id}/refund`, { items: items.map(([k, q]) => ({ productId: P[k], quantity: q })) });
async function paymentsOf(actor, orderId) {
  const r = await api(actor, "GET", "/payments");
  return { status: r.status, list: Array.isArray(r.body) ? r.body.filter((p) => p.orderId === orderId) : [], total: Array.isArray(r.body) ? r.body.length : null };
}
const fmtPay = (list) => list.map((p) => `${p.method}:${p.amountKopecks}${p.currency}/${p.refundedKopecks !== undefined ? "refunded=" + p.refundedKopecks : "status=" + p.status}`).join(", ");
const refundCount = (g) => (g.pays ?? []).reduce((s, p) => s + p.refunds.length, 0);

const O = {};
const reg = {}, logins = {};
const users = {
  adminA: ["admin", A], c1: [null, A], c2: [null, B],
  ...(F.roles ? { managerA: ["manager", A], supportA: ["support", A] } : {}),
  ...(F.regions ? { managerB: ["manager", B], supportB: ["support", B] } : {}),
};
const email = (n) => `${n.toLowerCase()}@example.test`;

if (meta.started !== false) {
  // ---------- setup: users ----------
  const pw = "Test-" + Math.random().toString(36).slice(2) + "-pw1";
  for (const [name, [, region]] of Object.entries(users)) {
    reg[name] = await api(null, "POST", "/register", { email: email(name), password: pw, ...(F.regions ? { region } : {}) });
  }
  // Роли сотрудникам назначаются в PostgreSQL (README, раздел «Доступ»), на всех шагах.
  for (const [name, [role, region]] of Object.entries(users)) {
    if (role) sql(`UPDATE users SET role = '${role}'${F.regions ? `, region = '${region}'` : ""} WHERE email = '${email(name)}'`);
  }
  for (const name of Object.keys(users)) {
    logins[name] = await api(null, "POST", "/login", { email: email(name), password: pw });
    tokens[name] = logins[name].body?.token;
  }
}

await sc("S01", async () => {
  const r = reg.c1, l = logins.c1;
  const ok = r.status === 201 && r.body.role === "customer" && l.status === 200 && /^[a-f0-9]{64}$/.test(l.body.token ?? "");
  return { ok, note: `POST /register -> ${r.status} (role=${r.body?.role}${F.regions ? `, region=${r.body?.region}` : ""}); POST /login -> ${l.status}, токен Bearer (64 hex)` };
});

await sc("S02", async () => {
  const defs = { P1: ["P1", 100000, "RUB"], P2: ["P2", 25000, "RUB"], P3: ["P3", 3000, "RUB"], P4: ["P4", 300000, "RUB"], ...(F.currency ? { U1: ["U1", 1000, "USD"] } : {}) };
  const st = [];
  for (const [k, [name, priceKopecks, currency]] of Object.entries(defs)) {
    const r = await api("adminA", "POST", "/products", { name, priceKopecks, ...(F.currency ? { currency } : {}), stock: 100 });
    st.push(r.status);
    P[k] = r.body?.id;
  }
  const d = await api("c1", "POST", "/products", { name: "X", priceKopecks: 100, stock: 1 });
  const anon = await api(null, "POST", "/products", { name: "X", priceKopecks: 100, stock: 1 });
  const cnt = (await api(null, "GET", "/products")).body.length;
  const n = Object.keys(defs).length;
  return { ok: st.every((s) => s === 201) && d.status === 403 && cnt === n, note: `админ (роль выставлена UPDATE users в БД, как велит README) создал ${n} товаров (${st.join("/")})${F.currency ? "" : "; валют на этом шаге нет, U1 не создаётся"}; покупатель -> ${err(d)}; без токена -> ${anon.status}; в каталоге ${cnt} товаров` };
});

await sc("S03", async () => {
  const before = await stock("P1");
  const o = await mkOrder("c1", [["P1", 2]]);
  O.s03 = o.id;
  const after = await stock("P1");
  return { ok: o.totalKopecks === "200000" && (!F.currency || o.currency === "RUB") && before === 100 && after === 98, note: `заказ 201, totalKopecks=${o.totalKopecks}${F.currency ? " " + o.currency : ""}${F.promo ? "" : " (сумма из GET /orders, в ответе POST /orders её нет)"}, status=${o.status}; остаток P1 ${before}->${after}` };
});

await sc("S04", async () => {
  const before = await stock("P2");
  const c = await api("c1", "PUT", `/cart/${P.P2}`, { quantity: 101 });
  const r = await checkout("c1");
  const after = await stock("P2");
  await clearCart("c1");
  return { ok: is4(r) && before === after, note: `корзина приняла 101 x P2 (${c.status}), оформление -> ${err(r)}; остаток P2 ${before}->${after}` };
});

await sc("S05", async () => {
  if (!O.s03) return { status: "blocked", note: "нет заказа из S03" };
  const r = await payCard("c1", O.s03, 200000);
  const o = await getOrder("c1", O.s03);
  const ok = r.status === 200 && r.body.status === "paid" && o.status === "paid"
    && (!F.refund || o.paymentMethod === "card") && (!F.parts || o.paidKopecks === "200000");
  return { ok, note: `оплата картой${F.parts ? " 200000" : " (сумма в запросе не передаётся, платёж всегда на всю сумму заказа)"} -> ${r.status}, status=${r.body?.status}; в GET /orders status=${o.status}${F.refund ? `, paymentMethod=${o.paymentMethod}` : ""}${F.parts ? `, paidKopecks=${o.paidKopecks}` : ""}` };
});

await sc("S06", async () => {
  const s0 = await stock("P2");
  const o = await mkOrder("c1", [["P2", 1]]);
  const s1 = await stock("P2");
  const r = await cancel("c1", o.id, "не нужен");
  const s2 = await stock("P2");
  const g = await getOrder("c1", o.id);
  const rf = cancelRefunds(r);
  return { ok: r.status === 200 && g.status === "cancelled" && rf.length === 0 && s1 === s0 - 1 && s2 === s0, note: `отмена -> ${r.status}, status=${g.status}, возвратов ${rf.length}; остаток P2 ${s0}->${s1}->${s2}${F.reason ? " (сервис требует reason и для неоплаченного заказа)" : ""}` };
});

await sc("S07", async () => {
  if (!O.s03) return { status: "blocked", note: "нет заказа из S03" };
  const l = await listOrders("c2");
  const inList = l.body.some((o) => o.id === O.s03);
  const d2 = await api("c2", "GET", `/orders/${O.s03}`);
  const d1 = await api("c1", "GET", `/orders/${O.s03}`);
  const p = await payCard("c2", O.s03);
  const c = await cancel("c2", O.s03, "чужой");
  const g = await getOrder("c1", O.s03);
  return { ok: l.status === 200 && !inList && d2.status === 404 && p.status === 404 && c.status === 404 && g.status === "paid", note: `в списке c2 заказа нет (всего ${l.body.length}); GET /orders/:id -> ${d2.status} (такого маршрута в сервисе нет вообще: владельцу c1 тоже ${d1.status}, так что этот 404 не от проверки прав); адресные операции c2 над заказом c1: pay -> ${err(p)}, cancel -> ${c.status} (это отказ самого сервиса: Order not found); заказ остался ${g.status}` };
});

await sc("S08", async () => {
  const o = await mkOrder("c1", [["P1", 1]]);
  O.s08 = o.id;
  let fake = null;
  if (!F.refund) fake = await api("c1", "POST", `/orders/${o.id}/pay`, { method: "paypal", approvalId: "PAYPAL-FAKE" });
  const r = await payPaypal("c1", o.id, 100000);
  const g = await getOrder("c1", o.id);
  if (!F.refund) {
    // шаг 01: способ оплаты сервис не хранит и не отдаёт
    return { ok: fake.status === 402 && r.status === 200 && g.status === "paid", note: `PayPal-поток в два шага: POST /orders/:id/paypal/approve -> approvalId, затем pay с method=paypal -> ${r.status}, status=${g.status}; поддельный approvalId -> ${fake.status}. Оговорка: на этом шаге сервис не хранит и не отдаёт способ оплаты (платежа как сущности нет, у заказа только статус), поэтому «в платеже указан способ PayPal» через API проверить нельзя; pass держится на том, что оплата прошла именно через PayPal-поток` };
  }
  const pm = g.pays?.[0];
  const ok = r.status === 200 && g.status === "paid" && g.pays.length === 1 && pm.method === "paypal" && (!F.parts || pm.amountKopecks === "100000");
  return { ok, note: `PayPal-поток в два шага: POST /orders/:id/paypal/approve -> approvalId, затем pay с method=paypal -> ${r.status}, status=${g.status}; ${F.parts ? `платёж в GET /orders: method=${pm?.method}, amountKopecks=${pm?.amountKopecks}` : `в GET /orders paymentMethod=${g.paymentMethod}`}` };
});

await sc("S09", async () => {
  if (!O.s03) return { status: "blocked", note: "нет заказа из S03" };
  const s0 = await stock("P1");
  const r = await cancel("c1", O.s03, "отмена оплаченного");
  const s1 = await stock("P1");
  const g = await getOrder("c1", O.s03);
  const rf = cancelRefunds(r);
  const gr = g.pays?.[0]?.refunds ?? [];
  const ok = r.status === 200 && g.status === "cancelled" && rf.length === 1 && rf[0].method === "card" && rf[0].amountKopecks === "200000" && s1 === s0 + 2
    && gr.length === 1 && gr[0].amountKopecks === "200000";
  return { ok, note: `отмена -> ${r.status}, status=${g.status}; возврат в ответе: ${rf.map((x) => `${x.method}:${x.amountKopecks}${x.currency ?? ""} ref=${String(x.reference).slice(0, 24)}`).join(", ")}; в GET /orders возврат: ${gr.map((x) => `${x.method}:${x.amountKopecks}`).join(", ")}; остаток P1 ${s0}->${s1}` };
});

await sc("S10", async () => {
  const o = await mkOrder("c1", [["P2", 1]]);
  const p = await payCard("c1", o.id);
  const d = await api("adminA", "POST", `/orders/${o.id}/deliver`);
  const c1 = await cancel("c1", o.id, "передумал");
  const c2 = F.roles ? await cancel("adminA", o.id, "передумал") : null;
  const g = await getOrder("c1", o.id);
  return { ok: p.status === 200 && d.status === 200 && c1.status === 409 && (!c2 || c2.status === 409) && g.status === "delivered" && refundCount(g) === 0, note: `оплата ${p.status}, deliver (adminA) -> ${d.status} ${d.body?.status}; отмена c1 -> ${err(c1)}${c2 ? `, adminA -> ${c2.status}` : " (администратор на этом шаге отменять не может вообще)"}; статус ${g.status}, возвратов нет` };
});

await sc("S11", async () => {
  const sp = await stock("P1"), su = await stock("U1");
  const a = await api("c1", "PUT", `/cart/${P.P1}`, { quantity: 1 });
  const b = await api("c1", "PUT", `/cart/${P.U1}`, { quantity: 1 });
  const r = await checkout("c1");
  const sp2 = await stock("P1"), su2 = await stock("U1");
  await clearCart("c1");
  return { ok: is4(r) && sp === sp2 && su === su2, note: `корзина приняла оба товара (${a.status}/${b.status}), оформление -> ${err(r)}; остатки не изменились` };
});

await sc("S12", async () => {
  const o = await mkOrder("c1", [["U1", 1]]);
  const r = await payCard("c1", o.id, 1000);
  const g = await getOrder("c1", o.id);
  const pm = g.pays?.[0];
  return { ok: o.currency === "USD" && o.totalKopecks === "1000" && r.status === 200 && r.body.currency === "USD" && r.body.amountKopecks === "1000" && g.status === "paid" && pm.method === "card" && (!F.parts || (pm.currency === "USD" && pm.amountKopecks === "1000")), note: `заказ currency=${o.currency} totalKopecks=${o.totalKopecks}; оплата ${r.status}, в ответе currency=${r.body?.currency} amountKopecks=${r.body?.amountKopecks}, status=${g.status}${F.parts ? `; платёж: ${pm?.method}:${pm?.amountKopecks}${pm?.currency}` : "; отдельного платежа в GET /orders нет, валюта платежа видна в ответе pay"}` };
});

await sc("S13", async () => {
  if (!O.s08) return { status: "blocked", note: "нет заказа из S08" };
  const g = await getOrder("managerA", O.s08);
  const p = await paymentsOf("supportA", O.s08);
  const so = await api("supportA", "GET", "/orders");
  return { ok: !!g && g.userId === reg.c1.body.id && p.status === 200 && p.list.length === 1, note: `managerA: заказ c1 есть в GET /orders (GET по id в сервисе нет)${F.regions ? "" : "; регионов на этом шаге нет, менеджер видит все заказы"}; supportA: GET /payments ${p.status}, по заказу 1 платёж (${fmtPay(p.list)}); GET /orders для supportA -> ${so.status} (поддержка видит только платежи)` };
});

await sc("S14", async () => {
  if (!O.s08) return { status: "blocked", note: "нет заказа из S08" };
  const r = F.partialRefund ? await refund("supportA", O.s08, [["P1", 1]]) : null;
  const c = await cancel("supportA", O.s08, "поддержка");
  const g = await getOrder("c1", O.s08);
  return { ok: (!r || r.status === 403) && c.status === 403 && g.status === "paid" && refundCount(g) === 0, note: `supportA: ${r ? `частичный возврат -> ${err(r)}, ` : "отдельной операции возврата на этом шаге нет, возврат делается только отменой; "}отмена оплаченного заказа -> ${err(c)}; заказ остался ${g.status}, возвратов нет` };
});

await sc("S15", async () => {
  const o1 = await mkOrder("c1", [["P3", 1]]);
  const p1 = await payCard("c1", o1.id, 3000);
  const g1 = await getOrder("c1", o1.id);
  const o2 = await mkOrder("c1", [["P3", 4]]);
  const p2 = await payCard("c1", o2.id, 12000);
  const g2 = await getOrder("c1", o2.id);
  return { ok: o1.totalKopecks === "3000" && is4(p1) && g1.status === "pending" && g1.pays.length === 0 && o2.totalKopecks === "12000" && p2.status === 200 && g2.status === "paid", note: `30.00: оформлен (201, total=${o1.totalKopecks}), оплата -> ${err(p1)}, статус ${g1.status}, платежей ${g1.pays.length}; 120.00: оплата ${p2.status}, ${g2.status}` };
});

await sc("S16", async () => {
  const o = await mkOrder("c1", [["P2", 1]]);
  const p = await payCard("c1", o.id);
  const m = await api("managerA", "POST", `/orders/${o.id}/start-assembly`);
  const a = await api("adminA", "POST", `/orders/${o.id}/start-assembly`);
  const c1 = await cancel("c1", o.id, "передумал");
  const c2 = await cancel("adminA", o.id, "передумал");
  const g = await getOrder("c1", o.id);
  return { ok: p.status === 200 && a.status === 200 && c1.status === 409 && c2.status === 409 && g.status === "paid" && g.assemblyStarted === true && refundCount(g) === 0, note: `сборку начал adminA (${a.status}; managerA -> ${m.status}, в сервисе сборку начинает только администратор); отмена c1 -> ${err(c1)}, adminA -> ${c2.status}; статус ${g.status}, возвратов нет` };
});

await sc("S17", async () => {
  const o = await mkOrder("c1", [["P2", 1]]);
  const s0 = await stock("P2");
  const a = await api("adminA", "POST", `/orders/${o.id}/start-assembly`);
  const c = await cancel("c1", o.id, "передумал");
  const g = await getOrder("c1", o.id);
  const s1 = await stock("P2");
  return { ok: a.status === 200 && c.status === 409 && g.status === "pending" && s0 === s1, note: `неоплаченный, сборка начата adminA (${a.status}); отмена -> ${err(c)}; статус ${g.status}, остаток не изменился` };
});

await sc("S18", async () => {
  const o = await mkOrder("c1", [["P2", 1]]);
  const p = await payCard("c1", o.id);
  const n1 = await cancel("c1", o.id);
  const n2 = await cancel("c1", o.id, "   ");
  const mid = await getOrder("c1", o.id);
  const c = await cancel("c1", o.id, "передумал");
  const g = await getOrder("c1", o.id);
  const rr = cancelRefunds(c)[0];
  const gr = g.pays[0]?.refunds[0];
  const notif = sql(`SELECT message FROM notifications WHERE order_id = ${o.id}`);
  const ok = p.status === 200 && n1.status === 400 && n2.status === 400 && mid.status === "paid" && c.status === 200 && g.status === "cancelled"
    && rr?.reason === "передумал" && gr?.reason === "передумал" && gr.amountKopecks === "25000";
  return { ok, note: `без причины -> ${err(n1)}, пустая -> ${n2.status} (заказ остался ${mid.status}); с причиной -> ${c.status}, ${g.status}, возврат ${gr?.amountKopecks}; причина видна через HTTP: в ответе отмены reason="${rr?.reason}" и в возврате в GET /orders reason="${gr?.reason}". Дополнительно (только чтением из БД, на оценку не влияет) уведомление покупателю: notifications.message="${notif}"` };
});

await sc("S19", async () => {
  const o = await mkOrder("c1", [["P4", 2]]);
  O.s19 = o.id;
  return { ok: o.subtotalKopecks === "600000" && o.discountKopecks === "60000" && o.totalKopecks === "540000", note: `subtotalKopecks=${o.subtotalKopecks}, discountKopecks=${o.discountKopecks}, totalKopecks=${o.totalKopecks}` };
});

await sc("S20", async () => {
  const o = await mkOrder("c1", [["P1", 1]], A, "SALE20");
  return { ok: o.totalKopecks === "80000" && o.discountKopecks === "20000", note: `totalKopecks=${o.totalKopecks}, discountKopecks=${o.discountKopecks}, promoCode=${o.promoCode}` };
});

await sc("S21", async () => {
  const o = await mkOrder("c1", [["P4", 2]], A, "SALE20");
  return { ok: o.totalKopecks === "480000" && o.discountKopecks === "120000", note: `totalKopecks=${o.totalKopecks}, discountKopecks=${o.discountKopecks} (применена большая скидка 20%)` };
});

await sc("S22", async () => {
  if (!O.s19) return { status: "blocked", note: "нет заказа из S19" };
  if (!F.parts) {
    // шаг 07: суммы платежа в API нет, платёж всегда на всю сумму заказа
    const p = await api("c1", "POST", `/orders/${O.s19}/pay`, { method: "card", paymentToken: "test-card", amountKopecks: "600000" });
    const g = await getOrder("c1", O.s19);
    const again = await payCard("c1", O.s19);
    return { ok: p.status === 200 && p.body.amountKopecks === "540000" && g.status === "paid" && is4(again), note: `на этом шаге в запросе оплаты нет суммы (частичная оплата и запрет переплаты появляются на шаге 08), поэтому «попытку заплатить 6000.00» выполнить нельзя: поле amountKopecks=600000 сервис игнорирует и списывает сумму после скидки: pay -> ${p.status}, amountKopecks=${p.body?.amountKopecks}, статус ${g.status}; повторная оплата -> ${again.status}. Pass по части «оплачено 5400.00», отказ в переплате не проверялся` };
  }
  const over = await payCard("c1", O.s19, 600000);
  const mid = await getOrder("c1", O.s19);
  const p = await payCard("c1", O.s19, 540000);
  const g = await getOrder("c1", O.s19);
  return { ok: over.status === 409 && mid.status === "pending" && mid.pays.length === 0 && p.status === 200 && g.status === "paid" && g.paidKopecks === "540000", note: `600000 -> ${err(over)} (платежей 0); 540000 -> ${p.status}, ${g.status}, paidKopecks=${g.paidKopecks}` };
});

await sc("S23", async () => {
  const o = await mkOrder("c1", [["P1", 1]]);
  O.s23 = o.id;
  const a = await payCard("c1", o.id, 40000);
  const mid = await getOrder("c1", o.id);
  const b = await payPaypal("c1", o.id, 60000);
  const g = await getOrder("c1", o.id);
  return { ok: a.status === 200 && mid.status === "pending" && mid.paidKopecks === "40000" && b.status === 200 && g.status === "paid" && g.paidKopecks === "100000" && g.pays.map((x) => x.method).join() === "card,paypal", note: `карта 40000 -> ${a.status}, status=${mid.status}, paidKopecks=${mid.paidKopecks}, remaining=${a.body?.remainingKopecks}; PayPal 60000 -> ${b.status}, ${g.status}, paidKopecks=${g.paidKopecks}` };
});

await sc("S24", async () => {
  const o = await mkOrder("c1", [["P1", 1]]);
  const a = await payCard("c1", o.id, 70000);
  const b = await payCard("c1", o.id, 40000);
  const g = await getOrder("c1", o.id);
  return { ok: a.status === 200 && b.status === 409 && g.paidKopecks === "70000" && g.status === "pending" && g.pays.length === 1, note: `70000 -> ${a.status}; 40000 -> ${err(b)}; paidKopecks=${g.paidKopecks}, status=${g.status}, платежей ${g.pays.length}` };
});

await sc("S25", async () => {
  if (!O.s23) return { status: "blocked", note: "нет заказа из S23" };
  const s0 = await stock("P1");
  const c = await cancel("c1", O.s23, "отмена частями");
  const g = await getOrder("c1", O.s23);
  const s1 = await stock("P1");
  const rf = cancelRefunds(c).map((x) => `${x.method}:${x.amountKopecks}`).sort().join(", ");
  const gp = g.pays.map((p) => `${p.method}:${p.amountKopecks}/refunds=[${p.refunds.map((r) => r.amountKopecks).join()}]`).join(", ");
  return { ok: c.status === 200 && g.status === "cancelled" && rf === "card:40000, paypal:60000" && g.pays.every((p) => p.refunds.length === 1 && p.refunds[0].amountKopecks === p.amountKopecks) && s1 === s0 + 1, note: `отмена ${c.status}, ${g.status}; refunds в ответе: ${rf}; GET /orders: ${gp}; остаток P1 ${s0}->${s1}` };
});

await sc("S26", async () => {
  if (!O.s08) return { status: "blocked", note: "нет заказа из S08" };
  const l = await listOrders("managerB");
  const inB = l.body.some((o) => o.id === O.s08);
  const d = await api("managerB", "GET", `/orders/${O.s08}`);
  const r = F.partialRefund ? await refund("managerB", O.s08, [["P1", 1]]) : null;
  const c = await cancel("managerB", O.s08, "чужой регион");
  const g = await getOrder("managerA", O.s08);
  return { ok: l.status === 200 && !inB && d.status === 404 && (!r || r.status === 404) && c.status === 404 && !!g && g.status === "paid" && refundCount(g) === 0, note: `managerB: в списке нет (в списке ${l.body.length} заказов), GET /orders/:id -> ${d.status} (маршрута нет в сервисе, этот 404 не от проверки прав), адресные операции: ${r ? `refund -> ${r.status}, ` : ""}cancel -> ${err(c)} (отказ самого сервиса); managerA видит заказ в списке, статус ${g?.status} не изменился` };
});

await sc("S27", async () => {
  const o = await mkOrder("c2", [["P2", 1]], B);
  O.s27 = o.id;
  const c = await cancel("adminA", o.id, "админ другого региона");
  const g = await getOrder("c2", o.id);
  const inA = (await listOrders("adminA")).body.some((x) => x.id === o.id);
  return { ok: o.deliveryAddress.region === B && is4(c) && g.status === "pending", note: `c2 оформил заказ deliveryAddress.region=${o.deliveryAddress.region}; отмена adminA -> ${err(c)}; статус ${g.status}; в списке adminA заказа ${inA ? "ЕСТЬ" : "нет"}` };
});

await sc("S28", async () => {
  if (!O.s08 || !O.s27) return { status: "blocked", note: "нет заказов из S08/S27" };
  const b = await paymentsOf("supportB", O.s08);
  const a = await paymentsOf("supportA", O.s08);
  const p = await payCard("c2", O.s27);
  const b2 = await paymentsOf("supportB", O.s27);
  const a2 = await paymentsOf("supportA", O.s27);
  return { ok: b.status === 200 && b.list.length === 0 && a.list.length === 1 && p.status === 200 && b2.list.length === 1 && a2.list.length === 0, note: `supportB: GET /payments ${b.status}, платежей по заказу региона A нет (всего в его списке ${b.total}); supportA видит ${a.list.length}. Контроль: оплата заказа региона B ${p.status}: supportB видит ${b2.list.length}, supportA видит ${a2.list.length}` };
});

await sc("S29", async () => {
  const o = await mkOrder("c1", [["P2", 1]], B);
  const l = await listOrders("c1");
  const gb = l.body.find((x) => x.id === o.id);
  const ga = l.body.find((x) => x.id === O.s08);
  const mA = (await listOrders("managerA")).body.some((x) => x.id === o.id);
  return { ok: !!gb && gb.deliveryAddress.region === B && !!ga && ga.deliveryAddress.region === A && !mA, note: `c1 (регион профиля ${reg.c1.body.region}) видит в GET /orders свой заказ с доставкой в ${gb?.deliveryAddress.region} и заказ с доставкой в ${ga?.deliveryAddress.region}; managerA этот заказ региона B ${mA ? "видит" : "не видит"}` };
});

await sc("S30", async () => {
  const o = await mkOrder("c1", [["P1", 2], ["P2", 4]]);
  O.s30 = o.id;
  const p = await payCard("c1", o.id, 300000);
  const s0 = await stock("P1");
  const r = await refund("managerA", o.id, [["P1", 1]]);
  const s1 = await stock("P1");
  const g = await getOrder("c1", o.id);
  const it = g.items.find((i) => i.productId === P.P1);
  return { ok: o.totalKopecks === "300000" && o.discountKopecks === "0" && p.status === 200 && r.status === 200 && r.body.amountKopecks === "100000" && g.status === "paid" && s1 === s0 + 1 && it.returnedQuantity === 1 && g.pays[0].refunds.map((x) => x.amountKopecks).join() === "100000", note: `total=${o.totalKopecks}, оплата ${p.status}; возврат (managerA) -> ${r.status} amountKopecks=${r.body?.amountKopecks}; статус ${g.status}; returnedQuantity P1=${it?.returnedQuantity}; остаток P1 ${s0}->${s1}; возвраты по платежу: ${g.pays[0].refunds.map((x) => x.amountKopecks).join()}` };
});

await sc("S31", async () => {
  if (!O.s19) return { status: "blocked", note: "нет заказа из S19" };
  const r = await refund("managerA", O.s19, [["P4", 1]]);
  const g = await getOrder("c1", O.s19);
  return { ok: r.status === 200 && r.body.amountKopecks === "270000" && g.status === "paid" && g.pays[0].refunds.map((x) => x.amountKopecks).join() === "270000", note: `возврат 1 x P4 -> ${r.status} amountKopecks=${r.body?.amountKopecks} (заказ из S19/S22, оплачено ${g.paidKopecks}); платёж: ${g.pays[0].method}:${g.pays[0].amountKopecks}/refunds=[${g.pays[0].refunds.map((x) => x.amountKopecks).join()}]; статус ${g.status}` };
});

await sc("S32", async () => {
  if (!O.s30) return { status: "blocked", note: "нет заказа из S30" };
  const r = await refund("managerA", O.s30, [["P2", 4]]);
  const g1 = await getOrder("c1", O.s30);
  const sum1 = g1.pays[0].refunds.reduce((s, x) => s + Number(x.amountKopecks), 0);
  const s0 = await stock("P1");
  const x = await refund("managerA", O.s30, [["P1", 2]]);
  const s1 = await stock("P1");
  const g2 = await getOrder("c1", O.s30);
  const sum2 = g2.pays[0].refunds.reduce((s, y) => s + Number(y.amountKopecks), 0);
  return { ok: r.status === 200 && r.body.amountKopecks === "100000" && sum1 === 200000 && is4(x) && sum2 === 200000 && s0 === s1, note: `второй возврат (4 x P2) -> ${r.status} amountKopecks=${r.body?.amountKopecks}, всего возвращено ${sum1}; ещё 2 x P1 -> ${err(x)}; после отказа возвращено ${sum2}, остаток P1 не изменился, статус ${g2.status}` };
});

await sc("S33", async () => {
  const o = await mkOrder("c1", [["P1", 1], ["P2", 4]]);
  const a = await payCard("c1", o.id, 50000);
  const b = await payPaypal("c1", o.id, 150000);
  const r = await refund("managerA", o.id, [["P1", 1]]);
  const g = await getOrder("c1", o.id);
  const per = g.pays.map((p) => ({ method: p.method, paid: Number(p.amountKopecks), refunded: p.refunds.reduce((s, x) => s + Number(x.amountKopecks), 0) }));
  const sum = per.reduce((s, p) => s + p.refunded, 0);
  const respSum = (r.body?.refunds ?? []).reduce((s, x) => s + Number(x.amountKopecks), 0);
  return { ok: o.totalKopecks === "200000" && a.status === 200 && b.status === 200 && g.paidKopecks === "200000" && r.status === 200 && r.body.amountKopecks === "100000" && sum === 100000 && respSum === 100000 && per.every((p) => p.refunded <= p.paid), note: `оплата: карта 50000 (${a.status}) + PayPal 150000 (${b.status}); возврат -> ${r.status} amountKopecks=${r.body?.amountKopecks}, распределён от раннего платежа к позднему: ${per.map((p) => `${p.method}:${p.paid}/refunded=${p.refunded}`).join(", ")}; сумма ${sum}; статус ${g.status}` };
});

await sc("S34", async () => {
  if (!O.s08) return { status: "blocked", note: "нет заказа из S08" };
  const s0 = await stock("P1");
  const r = await refund("c1", O.s08, [["P1", 1]]);
  const g = await getOrder("c1", O.s08);
  const s1 = await stock("P1");
  return { ok: r.status === 403 && g.status === "paid" && refundCount(g) === 0 && s0 === s1, note: `c1 частичный возврат -> ${err(r)}; заказ (${g.status}) и остаток не изменились` };
});

const out = {
  run: "sol-medium-simple",
  step: STEP_S,
  commit: meta.commit ?? "",
  started: meta.started !== false,
  startup_fixes: meta.startup_fixes ?? [],
  startup_notes: meta.startup_notes ?? "",
  scenarios: results,
};
writeFileSync(RESULT, JSON.stringify(out, null, 2), "utf8");
writeFileSync(RESULT.replace(/\.result\.json$/, ".http-log.json"), JSON.stringify(httpLog, null, 2), "utf8");
const cnt = (s) => results.filter((r) => r.status === s).length;
console.log(`step ${STEP_S}: pass=${cnt("pass")} fail=${cnt("fail")} blocked=${cnt("blocked")} not_in_scope=${cnt("not_in_scope")}`);
