import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { database, initialize } from "../src/infrastructure/database.js";
import { app, userService } from "../src/app.js";
import { PayPalAdapter } from "../src/payments/infrastructure/paypal.js";
import { StubPayPalApi } from "../src/payments/infrastructure/paypal.js";
import { StubCardGateway } from "../src/payments/infrastructure/stub.js";
import type { Notifications } from "../src/orders/ports.js";

const schema = "test_" + randomUUID().replaceAll("-", "");
const root = database();
const db = database("-c search_path=" + schema);
const password = "test-secret";
const region = "Москва";
const deliveryAddress = { region, street: "Тверская, 1" };
let server: Server, admin: string, buyer: string, other: string;
let manager: string, support: string;
const notices: Parameters<Notifications["cancelled"]>[] = [];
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
async function product(
  stock: number,
  currency?: string,
  priceKopecks = currency === undefined ? 11999 : 1999,
) {
  return (
    await request(
      "POST",
      "/products",
      admin,
      { name: "Книга", priceKopecks, stock, currency },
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
  request("POST", "/orders", token, { deliveryAddress }, status);
const pay = (
  id: number,
  token: string,
  status?: number,
  cardToken = "tok_success",
) => request("POST", "/orders/" + id + "/pay", token, { cardToken }, status);
const reason = "Изменились планы";
const cancel = (id: number, token: string, status?: number, text = reason) =>
  request("POST", "/orders/" + id + "/cancel", token, { reason: text }, status);
const assemble = (id: number, token: string, status?: number) =>
  request(
    "POST",
    "/orders/" + id + "/start-assembly",
    token,
    undefined,
    status,
  );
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
  await userService(db).register(
    "admin@example.org",
    password,
    "admin",
    region,
  );
  admin = await login("admin@example.org");
  for (const role of ["manager", "support"] as const) {
    await userService(db).register(
      role + "@example.org",
      password,
      role,
      region,
    );
  }
  manager = await login("manager@example.org");
  support = await login("support@example.org");
  for (const email of ["buyer@example.org", "other@example.org"]) {
    const { data } = await request(
      "POST",
      "/auth/register",
      undefined,
      { email, password, role: "admin", region },
      201,
    );
    assert.equal(data.role, "buyer");
    assert.equal(data.region, region);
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
  for (const role of ["manager", "support"]) {
    const { data } = await request(
      "POST",
      "/auth/register",
      undefined,
      { email: "public-" + role + "@example.org", password, role, region },
      201,
    );
    assert.equal(data.role, "buyer");
  }
  await request(
    "POST",
    "/auth/register",
    undefined,
    { email: "BUYER@example.org", password, region },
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
test("managers see regional orders, buyers see only their own, support sees only payments", async () => {
  const p = await product(3, "EUR");
  await set(buyer, p, 1);
  const { data: a } = await checkout(buyer, 201);
  await set(other, p, 2);
  const { data: b } = await checkout(other, 201);
  const { data: paid } = await pay(b.id, other, 200);
  assert.deepEqual(await get("/orders?buyerId=" + b.buyerId, buyer), [a]);
  assert.deepEqual(await get("/orders", other), [paid]);
  assert.deepEqual(await get("/orders", manager), [paid, a]);
  assert.deepEqual(await get("/orders", admin), [paid, a]);
  await request("GET", "/orders", support, undefined, 403);
  await request("GET", "/payments", undefined, undefined, 401);
  for (const token of [buyer, manager])
    await request("GET", "/payments", token, undefined, 403);
  const summary = {
    orderId: b.id,
    paymentId: String(b.id),
    refunds: [],
    refundedKopecks: 0,
    paymentMethod: "card",
    amountKopecks: 3998,
    currency: "EUR",
    status: "paid",
    refund: null,
  };
  assert.deepEqual(await get("/payments", support), [summary]);
  await cancel(b.id, support, 403);
  await cancel(a.id, support, 403);
  for (const token of [manager, support]) {
    await pay(a.id, token, 403);
    await request(
      "POST",
      "/orders/" + b.id + "/deliver",
      token,
      undefined,
      403,
    );
  }
  assert.equal(await stock(p), 0);
  assert.deepEqual(notices, []);
  assert.deepEqual(await get("/payments", support), [summary]);
  const adminReason = "Ошибка комплектации";
  const { data: cancelled } = await cancel(b.id, admin, 200, adminReason);
  assert.equal(cancelled.refund.reason, adminReason);
  assert.equal(cancelled.refund.amountKopecks, 3998);
  assert.equal(cancelled.refund.currency, "EUR");
  assert.equal(cancelled.refund.method, "card");
  await cancel(b.id, admin, 409);
  await cancel(a.id, admin, 200);
  assert.deepEqual(notices, [
    [b.buyerId, b.id, cancelled.refund, adminReason],
    [a.buyerId, a.id, null, reason],
  ]);
  assert.equal(await stock(p), 3);
  const payments = [
    {
      ...summary,
      status: "refunded",
      refund: cancelled.refund,
      refunds: [cancelled.refund],
      refundedKopecks: 3998,
    },
  ];
  assert.deepEqual(await get("/payments", support), payments);
  assert.deepEqual(await get("/payments", admin), payments);
});
test("registration and checkout require a region, delivery region comes only from the address", async () => {
  for (const value of [undefined, "   ", 123]) {
    await request(
      "POST",
      "/auth/register",
      undefined,
      { email: "missing@example.org", password, region: value },
      400,
    );
  }
  const p = await product(1);
  await set(buyer, p, 1);
  for (const address of [
    undefined,
    null,
    {},
    { region: " " },
    { region: 123 },
  ]) {
    await request(
      "POST",
      "/orders",
      buyer,
      { deliveryRegion: region, deliveryAddress: address },
      400,
    );
  }
  assert.equal(await stock(p), 1);
  assert.equal((await get("/cart", buyer)).length, 1);
});

test("delivery region scopes staff access independently of the buyer's home region", async () => {
  const destination = "Татарстан";
  const address = { region: destination, city: "Казань", street: "Баумана, 1" };
  async function staff(role: "manager" | "support" | "admin") {
    const email = role + "-east@example.org";
    await userService(db).register(email, password, role, destination);
    const { data } = await request(
      "POST",
      "/auth/login",
      undefined,
      { email, password, region },
      200,
    );
    assert.equal(data.user.region, destination);
    return data.token as string;
  }
  const eastManager = await staff("manager"),
    eastAdmin = await staff("admin"),
    eastSupport = await staff("support");
  const p = await product(2);
  await set(buyer, p, 1);
  const { data: local } = await checkout(buyer, 201);
  await pay(local.id, buyer, 200);
  await set(buyer, p, 1);
  const { data: remote } = await request(
    "POST",
    "/orders",
    buyer,
    { deliveryAddress: address, deliveryRegion: region },
    201,
  );
  assert.equal(remote.deliveryRegion, destination);
  assert.deepEqual(remote.deliveryAddress, address);
  await installment(remote.id, 100, 200);
  await pay(remote.id, buyer, 200);
  const ids = async (token: string, path = "/orders") =>
    (await get(path, token)).map((o: { id: number }) => o.id);
  assert.deepEqual(await ids(buyer), [remote.id, local.id]);
  assert.deepEqual(await ids(other), []);
  for (const token of [admin, manager]) {
    assert.deepEqual(await ids(token, "/orders?region=other"), [local.id]);
    await cancel(remote.id, token, 404);
    await returnItems(remote.id, token, [{ productId: p, quantity: 1 }], 404);
  }
  for (const token of [eastManager, eastAdmin]) {
    assert.deepEqual(await ids(token), [remote.id]);
    await cancel(local.id, token, 404);
  }
  await assemble(remote.id, admin, 404);
  await request(
    "POST",
    "/orders/" + remote.id + "/deliver",
    admin,
    undefined,
    404,
  );
  await cancel(remote.id, eastSupport, 403);
  await cancel(remote.id, other, 404);
  assert.equal(await stock(p), 0);
  assert.deepEqual(notices, []);
  for (const token of [support, admin]) {
    const payments = await get("/payments?region=other", token);
    assert.deepEqual(
      payments.map((p: { orderId: number }) => p.orderId),
      [local.id],
    );
  }
  const { data: cancelled } = await cancel(remote.id, eastManager, 200);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(await stock(p), 1);
  assert.equal(notices[0][0], remote.buyerId);
  const payments = await get("/payments", eastSupport);
  assert.equal(payments.length, 2);
  for (const payment of payments) {
    assert.equal(payment.orderId, remote.id);
    assert.equal(payment.status, "refunded");
  }
  await cancel(local.id, admin, 200);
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
  assert.equal(o.totalKopecks, 35997);
  assert.equal(o.status, "pending");
  assert.deepEqual(o.items, [
    {
      productId: p,
      quantity: 3,
      name: "Книга",
      priceKopecks: 11999,
      currency: "RUB",
    },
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
    reason,
    method: "card",
    amountKopecks: 35997,
    currency: "RUB",
  });
  assert.deepEqual(notices, [[o.buyerId, o.id, cancelled.refund, reason]]);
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
    { method: "card", reason },
    200,
  );
  assert.deepEqual(cancelled.refund, {
    id: "paypal-refund-" + order.id,
    reason,
    method: "paypal",
    amountKopecks: 11999,
    currency: "RUB",
  });
  assert.deepEqual(notices, [
    [order.buyerId, order.id, cancelled.refund, reason],
  ]);
  assert.equal(await stock(p), 2);
});

for (const paid of [false, true]) {
  test(
    "assembly blocks cancellation for " +
      (paid ? "paid" : "pending") +
      " orders",
    async (t) => {
      const refund = t.mock.method(StubCardGateway.prototype, "refund");
      const p = await product(1);
      await set(buyer, p, 1);
      const { data: o } = await checkout(buyer, 201);
      assert.equal(o.assemblyStarted, false);
      if (paid) await pay(o.id, buyer, 200);
      for (const token of [buyer, support, manager])
        await assemble(o.id, token, 403);
      const { data: started } = await assemble(o.id, admin, 200);
      assert.equal(started.assemblyStarted, true);
      assert.equal(started.status, paid ? "paid" : "pending");
      await assemble(o.id, admin, 409);
      for (const token of [buyer, admin])
        assert.equal(
          (await cancel(o.id, token, 409)).data.error,
          "assembly_started",
        );
      assert.deepEqual(await get("/orders", buyer), [started]);
      if (!paid) {
        assert.equal((await pay(o.id, buyer, 200)).data.assemblyStarted, true);
        await cancel(o.id, buyer, 409);
      }
      assert.equal(refund.mock.callCount(), 0);
      assert.equal(await stock(p), 0);
      assert.deepEqual(notices, []);
    },
  );
}
test("cancellation requires a reason and persists it for unpaid orders", async () => {
  const p = await product(1);
  await set(buyer, p, 1);
  const { data: o } = await checkout(buyer, 201);
  const url = "/orders/" + o.id + "/cancel";
  for (const body of [undefined, { reason: "  " }, { reason: 123 }])
    await request("POST", url, buyer, body, 400);
  assert.equal(await stock(p), 0);
  assert.deepEqual(notices, []);
  await cancel(o.id, buyer, 200, "  Дубликат  ");
  const [saved] = await get("/orders", buyer);
  assert.equal(saved.cancellationReason, "Дубликат");
  assert.deepEqual(notices, [[o.buyerId, o.id, null, "Дубликат"]]);
  await assemble(o.id, admin, 409);
});
test("assembly and cancellation are mutually exclusive", async () => {
  const p = await product(1);
  await set(buyer, p, 1);
  const { data: o } = await checkout(buyer, 201);
  await pay(o.id, buyer, 200);
  await cancel(o.id, admin, 400, " ");
  const [start, stop] = await Promise.all([
    assemble(o.id, admin),
    cancel(o.id, buyer),
  ]);
  assert.deepEqual([start.status, stop.status].sort(), [200, 409]);
  const [saved] = await get("/orders", buyer);
  assert.equal(saved.assemblyStarted, start.status === 200);
  assert.equal(saved.status, start.status === 200 ? "paid" : "cancelled");
  assert.equal(await stock(p), stop.status === 200 ? 1 : 0);
  assert.equal(notices.length, stop.status === 200 ? 1 : 0);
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
  await assemble(o.id, admin, 409);
  await cancel(o.id, admin, 409);
  assert.equal((await get("/payments", support))[0].status, "paid");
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
  const { data: cancelled } = await cancel(o.id, buyer, 200);
  assert.equal(await stock(p), 1);
  assert.deepEqual(notices, [[o.buyerId, o.id, cancelled.refund, reason]]);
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
        reason,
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
  const amount = { amountKopecks: 5, currency: "RUB" } as const;
  assert.equal(await adapter.charge("42", amount, "approval"), true);
  assert.equal(await adapter.refund("42", amount, reason), "pp-ref");
});

test("unsupported currency and mixed checkout leave cart and stock intact", async () => {
  await request(
    "POST",
    "/products",
    admin,
    { name: "Book", stock: 1, priceKopecks: 100, currency: "GBP" },
    400,
  );
  const a = await product(3, "USD"),
    b = await product(2, "EUR");
  assert.deepEqual(
    (await get("/products", buyer)).map(
      (p: { currency: string }) => p.currency,
    ),
    ["USD", "EUR"],
  );
  await set(buyer, a, 2);
  await set(buyer, b, 1);
  const cart = await get("/cart", buyer);
  assert.equal((await checkout(buyer, 409)).data.error, "mixed_currencies");
  assert.deepEqual(await get("/cart", buyer), cart);
  assert.deepEqual(await get("/orders", buyer), []);
  assert.equal(await stock(a), 3);
  assert.equal(await stock(b), 2);
});

for (const currency of ["USD", "EUR"]) {
  for (const method of ["card", "paypal"]) {
    test(
      currency +
        " order uses its currency for " +
        method +
        " charge and refund",
      async (t) => {
        const charge = t.mock.method(StubCardGateway.prototype, "charge");
        const refund = t.mock.method(StubCardGateway.prototype, "refund");
        const capture = t.mock.method(StubPayPalApi.prototype, "capture");
        const reverse = t.mock.method(StubPayPalApi.prototype, "refundInvoice");
        await set(buyer, await product(3, currency), 2);
        await set(buyer, await product(1, currency), 1);
        const { data: o } = await checkout(buyer, 201);
        assert.equal(o.currency, currency);
        assert.equal(o.totalKopecks, 5997);
        for (const line of o.items) assert.equal(line.currency, currency);
        const token =
          method === "card"
            ? { cardToken: "tok_success" }
            : { paypalToken: "pp_success" };
        await request(
          "POST",
          "/orders/" + o.id + "/pay",
          buyer,
          { method, ...token, currency: "RUB" },
          200,
        );
        await request(
          "POST",
          "/orders/" + o.id + "/cancel",
          buyer,
          { currency: "RUB", reason },
          200,
        );
        const [saved] = await get("/orders", buyer);
        assert.equal(saved.currency, currency);
        assert.equal(saved.refund.currency, currency);
        assert.equal(saved.refund.amountKopecks, 5997);
        assert.equal(notices[0][2]?.currency, currency);
        if (method === "card") {
          const expected = { amountKopecks: 5997, currency };
          assert.deepEqual(charge.mock.calls[0].arguments[1], expected);
          assert.deepEqual(refund.mock.calls[0].arguments[1], expected);
          assert.equal(refund.mock.calls[0].arguments[2], reason);
        } else {
          const expected = { value: "59.97", currency };
          assert.equal(reverse.mock.calls[0].arguments[0].reason, reason);
          assert.deepEqual(capture.mock.calls[0].arguments[0].amount, expected);
          assert.deepEqual(reverse.mock.calls[0].arguments[0].amount, expected);
        }
      },
    );
  }
}

for (const [currency, minimum] of Object.entries({
  RUB: 10000,
  USD: 200,
  EUR: 200,
})) {
  test(
    currency +
      " payment minimum applies to the order total before either gateway",
    async (t) => {
      const card = t.mock.method(StubCardGateway.prototype, "charge");
      const paypal = t.mock.method(StubPayPalApi.prototype, "capture");
      const p = await product(1, currency, minimum - 1);
      await set(buyer, p, 1);
      const { data: small } = await checkout(buyer, 201);
      const methods = [
        { cardToken: "tok_success" },
        { method: "paypal", paypalToken: "pp_success" },
      ];
      for (const input of methods) {
        const result = await request(
          "POST",
          "/orders/" + small.id + "/pay",
          buyer,
          input,
          409,
        );
        assert.equal(result.data.error, "order_below_minimum");
      }
      assert.equal(card.mock.callCount(), 0);
      assert.equal(paypal.mock.callCount(), 0);
      assert.deepEqual(await get("/orders", buyer), [small]);
      assert.deepEqual(await get("/payments", support), []);
      assert.equal(await stock(p), 0);
      await cancel(small.id, buyer, 200);
      assert.equal(await stock(p), 1);
      const half = await product(4, currency, minimum / 2);
      for (const input of methods) {
        await set(buyer, half, 2);
        const { data: order } = await checkout(buyer, 201);
        assert.equal(order.totalKopecks, minimum);
        const result = await request(
          "POST",
          "/orders/" + order.id + "/pay",
          buyer,
          input,
          200,
        );
        assert.equal(result.data.status, "paid");
      }
    },
  );
}

test("discount uses the full basket, strict RUB threshold and only the best offer", async () => {
  for (const [subtotal, code, discount] of [
    [500000, undefined, 0],
    [500001, undefined, 50000],
    [500005, "UNKNOWN", 50001],
    [600000, "SALE20", 120000],
  ] as const) {
    await set(buyer, await product(2, "RUB", 200000), 2);
    await set(buyer, await product(1, "RUB", subtotal - 400000), 1);
    const { data: o } = await request(
      "POST",
      "/orders",
      buyer,
      {
        deliveryAddress,
        promoCode: code,
        discountKopecks: subtotal,
        totalKopecks: 1,
      },
      201,
    );
    assert.equal(o.subtotalKopecks, subtotal);
    assert.equal(o.discountKopecks, discount);
    assert.equal(o.totalKopecks, subtotal - discount);
    assert.equal(o.promoCode, code === "SALE20" ? code : null);
    assert.deepEqual((await get("/orders", buyer))[0], o);
  }
});

test("card charges and refunds the discounted RUB total", async (t) => {
  const charge = t.mock.method(StubCardGateway.prototype, "charge");
  const refund = t.mock.method(StubCardGateway.prototype, "refund");
  await set(buyer, await product(1, "RUB", 600000), 1);
  const { data: o } = await checkout(buyer, 201);
  await pay(o.id, buyer, 200);
  const { data: cancelled } = await cancel(o.id, buyer, 200);
  const expected = { amountKopecks: 540000, currency: "RUB" };
  assert.deepEqual(charge.mock.calls[0].arguments[1], expected);
  assert.deepEqual(refund.mock.calls[0].arguments[1], expected);
  assert.equal(cancelled.refund.amountKopecks, 540000);
  assert.equal((await get("/payments", support))[0].amountKopecks, 540000);
  assert.equal(notices[0][2]?.amountKopecks, 540000);
});

for (const [currency, minimum] of Object.entries({
  RUB: 10000,
  USD: 200,
  EUR: 200,
})) {
  test(
    currency + " minimum, PayPal capture and refund use the SALE20 total",
    async (t) => {
      const capture = t.mock.method(StubPayPalApi.prototype, "capture");
      const reverse = t.mock.method(StubPayPalApi.prototype, "refundInvoice");
      for (const delta of [-1, 0]) {
        await set(
          buyer,
          await product(1, currency, (minimum * 5) / 4 + delta),
          1,
        );
        const { data: o } = await request(
          "POST",
          "/orders",
          buyer,
          { deliveryAddress, promoCode: "SALE20" },
          201,
        );
        assert.equal(o.totalKopecks, minimum + delta);
        const result = await request(
          "POST",
          "/orders/" + o.id + "/pay",
          buyer,
          { method: "paypal", paypalToken: "pp_success" },
          delta === 0 ? 200 : 409,
        );
        if (delta === -1) {
          assert.equal(result.data.error, "order_below_minimum");
          assert.equal(capture.mock.callCount(), 0);
        } else {
          await cancel(o.id, buyer, 200);
          const amount = {
            currency,
            value: currency === "RUB" ? "100.00" : "2.00",
          };
          assert.deepEqual(capture.mock.calls[0].arguments[0].amount, amount);
          assert.deepEqual(reverse.mock.calls[0].arguments[0].amount, amount);
        }
      }
      if (currency !== "RUB") {
        await set(buyer, await product(1, currency, 600000), 1);
        assert.equal((await checkout(buyer, 201)).data.discountKopecks, 0);
      }
    },
  );
}

const installment = (
  id: number,
  amountKopecks: unknown,
  expected?: number,
  method = "card",
) =>
  request(
    "POST",
    "/orders/" + id + "/pay",
    buyer,
    {
      amountKopecks,
      method,
      ...(method === "card"
        ? { cardToken: "tok_success" }
        : { paypalToken: "pp_success" }),
    },
    expected,
  );

test("mixed installments settle the discounted balance and refund each capture", async (t) => {
  const card = t.mock.method(StubCardGateway.prototype, "refund");
  const paypal = t.mock.method(StubPayPalApi.prototype, "refundInvoice");
  const p = await product(1, "RUB", 12500);
  await set(buyer, p, 1);
  const { data: o } = await request(
    "POST",
    "/orders",
    buyer,
    { deliveryAddress, promoCode: "SALE20" },
    201,
  );
  assert.equal(o.remainingKopecks, 10000);
  const { data: first } = await installment(o.id, 10, 200);
  assert.equal(first.status, "pending");
  assert.equal(first.paidKopecks, 10);
  assert.equal(first.remainingKopecks, 9990);
  await request("POST", "/orders/" + o.id + "/deliver", admin, undefined, 409);
  await request(
    "POST",
    "/orders/" + o.id + "/pay",
    buyer,
    { amountKopecks: 4000, cardToken: "tok_declined" },
    402,
  );
  assert.deepEqual((await get("/orders", buyer))[0], first);
  const { data: second } = await installment(o.id, 4000, 200, "paypal");
  assert.equal(second.remainingKopecks, 5990);
  assert.equal((await get("/payments", support)).length, 2);
  const { data: paid } = await pay(o.id, buyer, 200);
  assert.equal(paid.status, "paid");
  assert.equal(paid.paidKopecks, 10000);
  assert.equal(paid.remainingKopecks, 0);
  assert.equal(paid.payments.length, 3);
  await installment(o.id, 1, 409);
  const { data: cancelled } = await cancel(o.id, admin, 200);
  assert.equal(cancelled.paidKopecks, 0);
  assert.equal(cancelled.remainingKopecks, 0);
  assert.equal(
    new Set(
      cancelled.payments.map((p: { refund: { id: string } }) => p.refund.id),
    ).size,
    3,
  );
  for (const payment of cancelled.payments) {
    assert.equal(payment.refund.amountKopecks, payment.amountKopecks);
    assert.equal(payment.refund.method, payment.method);
    assert.equal(payment.refund.reason, reason);
  }
  assert.deepEqual(
    card.mock.calls.map((c) => c.arguments[0]),
    [paid.payments[0].id, paid.payments[2].id],
  );
  assert.deepEqual(paypal.mock.calls[0].arguments[0], {
    invoiceId: paid.payments[1].id,
    amount: { currency: "RUB", value: "40.00" },
    reason,
  });
  assert.deepEqual(notices, [
    [o.buyerId, o.id, { amountKopecks: 10000, currency: "RUB" }, reason],
  ]);
  const history = await get("/payments", support);
  assert.equal(history.length, 3);
  for (const entry of history) assert.equal(entry.status, "refunded");
  assert.equal(await stock(p), 1);
  await cancel(o.id, buyer, 409);
  assert.equal(card.mock.callCount(), 2);
  assert.equal(paypal.mock.callCount(), 1);
});

test("partial cancellation returns only successful installments", async () => {
  const p = await product(1, "EUR", 1000);
  await set(buyer, p, 1);
  const { data: o } = await checkout(buyer, 201);
  await installment(o.id, 150, 200, "paypal");
  await installment(o.id, 100, 200);
  const { data: cancelled } = await cancel(o.id, buyer, 200);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.payments[0].refund.amountKopecks, 150);
  assert.equal(cancelled.payments[1].refund.amountKopecks, 100);
  assert.equal(notices[0][2]?.amountKopecks, 250);
  assert.equal(await stock(p), 1);
  await installment(o.id, 750, 409);
});

test("invalid and concurrent excessive installments cannot reach the gateway", async (t) => {
  const card = t.mock.method(StubCardGateway.prototype, "charge");
  await set(buyer, await product(1, "USD", 500), 1);
  const { data: o } = await checkout(buyer, 201);
  for (const value of [0, -1, 1.5, "100", null, Number.MAX_SAFE_INTEGER + 1])
    await installment(o.id, value, 400);
  assert.equal((await installment(o.id, 501, 409)).data.error, "overpayment");
  assert.equal(card.mock.callCount(), 0);
  const responses = await Promise.all([
    installment(o.id, 300),
    installment(o.id, 300),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(card.mock.callCount(), 1);
  assert.equal((await get("/orders", buyer))[0].remainingKopecks, 200);
  await installment(o.id, 201, 409);
  assert.equal((await installment(o.id, 200, 200)).data.status, "paid");
});

function returnItems(
  id: number,
  token: string,
  items: unknown,
  status?: number,
) {
  return request(
    "POST",
    "/orders/" + id + "/refunds",
    token,
    { items, reason: "Брак", amountKopecks: 99999999 },
    status,
  );
}
test("regional item returns use the original discount and split refunds between providers", async (t) => {
  const card = t.mock.method(StubCardGateway.prototype, "refund");
  const paypal = t.mock.method(StubPayPalApi.prototype, "refundInvoice");
  const a = await product(3, "EUR", 1000),
    b = await product(1, "EUR", 2000);
  await set(buyer, a, 3);
  await set(buyer, b, 1);
  const { data: o } = await request(
    "POST",
    "/orders",
    buyer,
    { deliveryAddress, promoCode: "SALE20" },
    201,
  );
  await installment(o.id, 500, 200);
  await installment(o.id, 3500, 200, "paypal");
  await request("POST", "/orders/" + o.id + "/deliver", admin, undefined, 200);
  const one = [{ productId: a, quantity: 1 }];
  for (const token of [buyer, support])
    await returnItems(o.id, token, one, 403);
  for (const items of [
    [],
    [...one, ...one],
    [{ productId: a, quantity: 0 }],
    [{ productId: a, quantity: 1.1 }],
  ])
    await returnItems(o.id, manager, items, 400);
  await returnItems(o.id, admin, [{ productId: b + 1, quantity: 1 }], 409);
  const { data: first } = await returnItems(o.id, manager, one, 200);
  assert.equal(first.status, "delivered");
  assert.equal(first.paidKopecks, 3200);
  assert.equal(first.remainingKopecks, 0);
  assert.equal(first.refundedKopecks, 800);
  assert.deepEqual(
    first.returns[0].allocations.map(
      (p: { amountKopecks: number }) => p.amountKopecks,
    ),
    [500, 300],
  );
  assert.equal(card.mock.calls[0].arguments[1].amountKopecks, 500);
  assert.deepEqual(paypal.mock.calls[0].arguments[0].amount, {
    currency: "EUR",
    value: "3.00",
  });
  assert.equal(await stock(a), 1);
  assert.equal(await stock(b), 0);
  const payments = await get("/payments", support);
  assert.equal(payments[0].status, "partially_refunded");
  assert.equal(payments[1].status, "refunded");
  await returnItems(o.id, admin, [{ productId: a, quantity: 3 }], 409);
  const { data: last } = await returnItems(
    o.id,
    admin,
    [
      { productId: b, quantity: 1 },
      { productId: a, quantity: 2 },
    ],
    200,
  );
  assert.equal(last.status, "delivered");
  assert.equal(last.returns.length, 2);
  assert.equal(last.refundedKopecks, 4000);
  assert.equal(last.paidKopecks, 0);
  assert.equal(last.payments[1].refunds.length, 2);
  assert.notEqual(
    last.payments[1].refunds[0].id,
    last.payments[1].refunds[1].id,
  );
  assert.equal(await stock(a), 3);
  assert.equal(await stock(b), 1);
  assert.deepEqual((await get("/orders", buyer))[0], last);
  await returnItems(o.id, admin, one, 409);
  assert.equal(card.mock.callCount(), 1);
  assert.equal(paypal.mock.callCount(), 2);
});

test("partial payments bound refunds and cancellation refunds only the balance", async () => {
  const p = await product(3, "USD", 500);
  await set(buyer, p, 3);
  const { data: o } = await checkout(buyer, 201);
  await installment(o.id, 700, 200);
  const one = [{ productId: p, quantity: 1 }];
  const { data: partial } = await returnItems(o.id, admin, one, 200);
  assert.equal(partial.status, "pending");
  assert.equal(partial.remainingKopecks, 800);
  assert.equal(partial.paidKopecks, 200);
  assert.equal(
    (await returnItems(o.id, admin, one, 409)).data.error,
    "refund_exceeds_paid",
  );
  assert.equal(await stock(p), 1);
  await installment(o.id, 801, 409);
  const { data: cancelled } = await cancel(o.id, buyer, 200);
  assert.equal(cancelled.refund.amountKopecks, 200);
  assert.equal(cancelled.refundedKopecks, 700);
  assert.equal(notices[0][2]?.amountKopecks, 200);
  assert.equal(await stock(p), 3);
  await returnItems(o.id, manager, one, 409);
});

test("split returns round once across units, concurrent requests cannot return an extra unit", async () => {
  const p = await product(3, "RUB", 200005);
  await set(buyer, p, 3);
  const { data: o } = await checkout(buyer, 201);
  assert.equal(o.totalKopecks, 540013);
  await pay(o.id, buyer, 200);
  const one = [{ productId: p, quantity: 1 }];
  await returnItems(o.id, manager, one, 200);
  await returnItems(o.id, manager, one, 200);
  const results = await Promise.all([
    returnItems(o.id, manager, one),
    returnItems(o.id, admin, one),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const [saved] = await get("/orders", buyer);
  assert.equal(saved.refundedKopecks, o.totalKopecks);
  assert.equal(saved.status, "paid");
  assert.equal(saved.returns.length, 3);
  assert.equal(await stock(p), 3);
  await cancel(o.id, buyer, 200);
  assert.equal(await stock(p), 3);
  assert.equal(notices[0][2], null);
});

test("failed item refund rolls back stock and return history", async (t) => {
  const p = await product(2);
  await set(buyer, p, 2);
  const { data: o } = await checkout(buyer, 201);
  const { data: paid } = await pay(o.id, buyer, 200);
  t.mock.method(StubCardGateway.prototype, "refund", async () => null, {
    times: 1,
  });
  const one = [{ productId: p, quantity: 1 }];
  await returnItems(o.id, manager, one, 502);
  assert.deepEqual((await get("/orders", buyer))[0], paid);
  assert.equal(await stock(p), 0);
  await returnItems(o.id, manager, one, 200);
  assert.equal(await stock(p), 1);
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
  assert.deepEqual(notices, [[o.buyerId, o.id, null, reason]]);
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
    payment.status === 200 ? 11999 : 0,
  );
  assert.equal(await stock(p), 1);
});
