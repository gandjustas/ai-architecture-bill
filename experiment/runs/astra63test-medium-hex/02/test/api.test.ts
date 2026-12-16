import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { database, initialize } from "../src/infrastructure/database.js";
import { app, userService } from "../src/app.js";
import { PayPalAdapter } from "../src/payments/infrastructure/paypal.js";
import { StubPayPalApi } from "../src/payments/infrastructure/paypal.js";

const schema = "test_" + randomUUID().replaceAll("-", "");
const root = database();
const db = database("-c search_path=" + schema);
const password = "test-secret";
let server: Server, admin: string, buyer: string, other: string;
const notices: number[][] = [];
async function request(
  method: string,
  path: string,
  token?: string,
  body?: object,
  status?: number,
) {
  const res = await fetch("http://127.0.0.1:" + process.env.PORT + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (token ?? ""),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as any;
  if (status !== undefined)
    assert.equal(res.status, status, path + " " + JSON.stringify(data));
  return { data, status: res.status };
}
async function login(email: string) {
  return (
    await request("POST", "/auth/login", undefined, { email, password }, 200)
  ).data.token;
}
async function product(stock: number) {
  return (
    await request(
      "POST",
      "/products",
      admin,
      { name: "Книга", priceKopecks: 1999, stock },
      201,
    )
  ).data.id as number;
}
async function stock(id: number) {
  return (
    await request("GET", "/products", undefined, undefined, 200)
  ).data.find((p: { id: number }) => p.id === id).stock;
}
const set = (token: string, id: number, quantity: number, status = 200) =>
  request("PUT", "/cart/items/" + id, token, { quantity }, status);
const get = async (path: string, token: string) =>
  (await request("GET", path, token, undefined, 200)).data;
const checkout = (token: string, status?: number) =>
  request("POST", "/orders", token, undefined, status);
const pay = (
  id: number,
  token: string,
  status?: number,
  cardToken = "tok_success",
) => request("POST", "/orders/" + id + "/pay", token, { cardToken }, status);
const cancel = (id: number, token: string, status?: number) =>
  request("POST", "/orders/" + id + "/cancel", token, undefined, status);
before(async () => {
  await root.query("CREATE SCHEMA " + schema);
  await initialize(db);
  assert.ok(Number(process.env.PORT) > 0);
  server = app(db, {
    async cancelled(...args) {
      notices.push(args);
    },
  }).listen(Number(process.env.PORT), "127.0.0.1");
  await once(server, "listening");
  await userService(db).register("admin@example.org", password, "admin");
  admin = await login("admin@example.org");
  for (const email of ["buyer@example.org", "other@example.org"]) {
    const { data } = await request(
      "POST",
      "/auth/register",
      undefined,
      { email, password, role: "admin" },
      201,
    );
    assert.equal(data.role, "buyer");
    assert.equal(data.hash, undefined);
  }
  buyer = await login("buyer@example.org");
  other = await login("other@example.org");
});
beforeEach(async () => {
  notices.length = 0;
  await db.query("TRUNCATE cart_items,orders,products");
});
after(async () => {
  if (server?.listening)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
  try {
    await root.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
  } finally {
    await root.end();
  }
});
test("authentication and permissions", async () => {
  await request(
    "POST",
    "/auth/register",
    undefined,
    { email: "BUYER@example.org", password },
    409,
  );
  await request(
    "POST",
    "/auth/login",
    undefined,
    { email: "buyer@example.org", password: "wrongpassword" },
    401,
  );
  await request("GET", "/orders", undefined, undefined, 401);
  await request("GET", "/cart", admin, undefined, 403);
  await request("POST", "/products", buyer, {}, 403);
  await request(
    "POST",
    "/products",
    admin,
    { name: "A", priceKopecks: 1.5, stock: 1 },
    400,
  );
});
test("cart, checkout, visibility and card payment", async () => {
  await checkout(buyer, 409);
  const p = await product(5);
  await set(buyer, p, -1, 400);
  await set(buyer, p, 1);
  await request("DELETE", "/cart/items/" + p, buyer, undefined, 200);
  assert.deepEqual(await get("/cart", buyer), []);
  await set(buyer, p, 1);
  await set(buyer, p, 3);
  assert.deepEqual(await get("/cart", other), []);
  assert.equal(await stock(p), 5);
  const { data: o } = await checkout(buyer, 201);
  assert.equal(o.totalKopecks, 5997);
  assert.equal(o.status, "pending");
  assert.deepEqual(o.items, [
    { productId: p, quantity: 3, name: "Книга", priceKopecks: 1999 },
  ]);
  assert.deepEqual(await get("/cart", buyer), []);
  assert.equal(await stock(p), 2);
  assert.deepEqual(await get("/orders", buyer), [o]);
  assert.deepEqual(await get("/orders", other), []);
  await pay(o.id, other, 404);
  await cancel(o.id, other, 404);
  await pay(o.id, buyer, 402, "tok_declined");
  assert.equal((await get("/orders", buyer))[0].status, "pending");
  assert.equal((await pay(o.id, buyer, 200)).data.status, "paid");
  await pay(o.id, buyer, 409);
  await cancel(o.id, other, 404);
  const results = await Promise.all([cancel(o.id, buyer), cancel(o.id, buyer)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const [cancelled] = await get("/orders", buyer);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.refund, {
    id: "card-refund-" + o.id,
    method: "card",
    amountKopecks: 5997,
  });
  assert.deepEqual(notices, [[o.buyerId, o.id, 5997]]);
  assert.equal(await stock(p), 5);
});
test("PayPal accepts only the owner's payment and refunds via PayPal", async () => {
  const p = await product(2);
  await set(buyer, p, 1);
  const { data: order } = await checkout(buyer, 201);
  const url = "/orders/" + order.id + "/pay";
  const paypal = { method: "paypal", paypalToken: "pp_success" };
  await request("POST", url, other, paypal, 404);
  await request(
    "POST",
    url,
    buyer,
    { method: "unknown", cardToken: "tok_success" },
    400,
  );
  await request(
    "POST",
    url,
    buyer,
    { method: "paypal", cardToken: "tok_success" },
    400,
  );
  await request(
    "POST",
    url,
    buyer,
    { ...paypal, cardToken: "tok_success" },
    400,
  );
  const result = await request("POST", url, buyer, paypal, 200);
  assert.equal(result.data.status, "paid");
  assert.equal((await get("/orders", buyer))[0].status, "paid");
  await pay(order.id, buyer, 409);
  const { data: cancelled } = await request(
    "POST",
    "/orders/" + order.id + "/cancel",
    buyer,
    { method: "card" },
    200,
  );
  assert.deepEqual(cancelled.refund, {
    id: "paypal-refund-" + order.id,
    method: "paypal",
    amountKopecks: 1999,
  });
  assert.deepEqual(notices, [[order.buyerId, order.id, 1999]]);
  assert.equal(await stock(p), 2);
});

test("only an admin can mark paid orders delivered, delivery blocks cancellation", async () => {
  const p = await product(1);
  await set(buyer, p, 1);
  const { data: o } = await checkout(buyer, 201);
  const deliver = (token: string, status: number) =>
    request("POST", "/orders/" + o.id + "/deliver", token, undefined, status);
  await deliver(admin, 409);
  await pay(o.id, buyer, 200);
  await deliver(buyer, 403);
  assert.equal((await deliver(admin, 200)).data.status, "delivered");
  await deliver(admin, 409);
  await cancel(o.id, buyer, 409);
  await pay(o.id, buyer, 409);
  const [saved] = await get("/orders", buyer);
  assert.equal(saved.status, "delivered");
  assert.equal(saved.refund, null);
  assert.equal(await stock(p), 0);
  assert.deepEqual(notices, []);
});

test("declined refund rolls back cancellation and allows retry", async (t) => {
  const p = await product(1);
  await set(buyer, p, 1);
  const { data: o } = await checkout(buyer, 201);
  await request(
    "POST",
    "/orders/" + o.id + "/pay",
    buyer,
    { method: "paypal", paypalToken: "pp_success" },
    200,
  );
  const provider = t.mock.method(
    StubPayPalApi.prototype,
    "refundInvoice",
    async () => ({ status: "DENIED" }),
    { times: 1 },
  );
  assert.equal((await cancel(o.id, buyer, 502)).data.error, "refund_failed");
  assert.equal(provider.mock.callCount(), 1);
  const [saved] = await get("/orders", buyer);
  assert.equal(saved.status, "paid");
  assert.equal(saved.refund, null);
  assert.equal(await stock(p), 0);
  assert.deepEqual(notices, []);
  await cancel(o.id, buyer, 200);
  assert.equal(await stock(p), 1);
  assert.deepEqual(notices, [[o.buyerId, o.id, 1999]]);
});

test("buyer can switch to card after PayPal declines", async () => {
  await set(buyer, await product(1), 1);
  const { data: order } = await checkout(buyer, 201);
  const url = "/orders/" + order.id + "/pay";
  await request(
    "POST",
    url,
    buyer,
    { method: "paypal", paypalToken: "pp_declined" },
    402,
  );
  assert.equal((await get("/orders", buyer))[0].status, "pending");
  await request(
    "POST",
    url,
    buyer,
    { method: "card", cardToken: "tok_success" },
    200,
  );
});

test("PayPal adapter sends exact decimal amounts", async () => {
  const adapter = new PayPalAdapter({
    async refundInvoice(input) {
      assert.deepEqual(input, {
        invoiceId: "42",
        amount: { currency: "RUB", value: "0.05" },
      });
      return { status: "REFUNDED", reference: "pp-ref" };
    },
    async capture(input) {
      assert.deepEqual(input, {
        invoiceId: "42",
        approvalToken: "approval",
        amount: { currency: "RUB", value: "0.05" },
      });
      return { status: "COMPLETED" };
    },
  });
  assert.equal(await adapter.charge(42, 5, "approval"), true);
  assert.equal(await adapter.refund(42, 5), "pp-ref");
});

test("rollback and single stock return", async () => {
  const a = await product(2),
    b = await product(1);
  await set(other, a, 2);
  await set(other, b, 2);
  await checkout(other, 409);
  assert.equal(await stock(a), 2);
  assert.equal((await get("/cart", other)).length, 2);
  await set(other, b, 1);
  const { data: o } = await checkout(other, 201);
  assert.equal(await stock(a), 0);
  const { data: cancelled } = await cancel(o.id, other, 200);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.refund, null);
  assert.deepEqual(notices, [[o.buyerId, o.id, 0]]);
  await cancel(o.id, other, 409);
  await pay(o.id, other, 409);
  assert.equal(await stock(a), 2);
  assert.equal(await stock(b), 1);
  await set(buyer, a, 1);
  await checkout(buyer, 201);
  assert.deepEqual(
    (await get("/orders", other)).map((order: { id: number }) => order.id),
    [o.id],
  );
  const all = await get("/orders", admin);
  assert.equal(new Set(all.map((o: { buyerId: number }) => o.buyerId)).size, 2);
});
test("concurrent checkouts and competing final states", async () => {
  const p = await product(1);
  await set(buyer, p, 1);
  await set(other, p, 1);
  const results = await Promise.all([checkout(buyer), checkout(other)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const index = results.findIndex((r) => r.status === 201);
  const token = [buyer, other][index],
    id = results[index].data.id;
  assert.equal(await stock(p), 0);
  const [payment, cancellation] = await Promise.all([
    pay(id, token),
    cancel(id, token),
  ]);
  assert.equal(cancellation.status, 200);
  assert.ok([200, 409].includes(payment.status));
  assert.equal(
    cancellation.data.refund?.amountKopecks ?? 0,
    payment.status === 200 ? 1999 : 0,
  );
  assert.equal(await stock(p), 1);
});
