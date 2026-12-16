import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, pool, initDb, sentNotifications, gatewayCalls } from "../src/app";

let admin: string;
let alice: string;
let bob: string;

async function login(email: string) {
  await request(app).post("/register").send({ email, password: "secret123" });
  const res = await request(app).post("/login").send({ email, password: "secret123" });
  return res.body.token as string;
}

async function createProduct(price: number, stock: number) {
  const res = await request(app)
    .post("/products")
    .set("Authorization", `Bearer ${admin}`)
    .send({ name: "Product", price, stock });
  assert.equal(res.status, 201);
  return res.body.id as number;
}

async function stockOf(id: number) {
  return (await request(app).get(`/products/${id}`)).body.stock;
}

async function addToCart(token: string, productId: number, quantity: number) {
  return request(app).put(`/cart/${productId}`).set("Authorization", `Bearer ${token}`).send({ quantity });
}

const MOSCOW = { region: "Москва", address: "ул. Тверская, 1" };

async function checkout(token: string) {
  return request(app).post("/orders").set("Authorization", `Bearer ${token}`).send({ deliveryAddress: MOSCOW });
}

before(async () => {
  await pool.query(
    `DROP TABLE IF EXISTS refund_parts, refund_items, refunds, payments, order_items, orders, cart_items, products, sessions, users CASCADE`
  );
  await initDb();
  await request(app).post("/register").send({ email: "admin@shop.test", password: "secret123" });
  await pool.query(`UPDATE users SET role = 'admin', region = 'Москва' WHERE email = 'admin@shop.test'`);
  admin = await login("admin@shop.test");
  alice = await login("alice@shop.test");
  bob = await login("bob@shop.test");
});

after(async () => {
  await pool.end();
});

test("registration and login", async () => {
  const reg = await request(app).post("/register").send({ email: "carol@shop.test", password: "secret123" });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.role, "buyer");

  const dup = await request(app).post("/register").send({ email: "carol@shop.test", password: "secret123" });
  assert.equal(dup.status, 409);

  const bad = await request(app).post("/login").send({ email: "carol@shop.test", password: "wrong-pass" });
  assert.equal(bad.status, 401);

  const ok = await request(app).post("/login").send({ email: "carol@shop.test", password: "secret123" });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);

  const noAuth = await request(app).get("/cart");
  assert.equal(noAuth.status, 401);
});

test("only admin can manage catalog", async () => {
  const denied = await request(app)
    .post("/products")
    .set("Authorization", `Bearer ${alice}`)
    .send({ name: "X", price: 100, stock: 1 });
  assert.equal(denied.status, 403);

  const id = await createProduct(12345, 10);
  const product = await request(app).get(`/products/${id}`);
  assert.equal(product.body.price, 12345);
  assert.equal(product.body.stock, 10);

  const patched = await request(app)
    .patch(`/products/${id}`)
    .set("Authorization", `Bearer ${admin}`)
    .send({ stock: 20 });
  assert.equal(patched.body.stock, 20);

  const badPrice = await request(app)
    .post("/products")
    .set("Authorization", `Bearer ${admin}`)
    .send({ name: "X", price: 10.5, stock: 1 });
  assert.equal(badPrice.status, 400);

  const list = await request(app).get("/products");
  assert.ok(list.body.some((p: any) => p.id === id));
});

test("cart: add, update, remove, stock check", async () => {
  const p1 = await createProduct(1000, 5);
  const p2 = await createProduct(250, 5);
  assert.equal((await addToCart(bob, p1, 2)).status, 204);
  assert.equal((await addToCart(bob, p2, 4)).status, 204);
  assert.equal((await addToCart(bob, p1, 6)).status, 409);
  assert.equal((await addToCart(bob, 999999, 1)).status, 404);

  let cart = await request(app).get("/cart").set("Authorization", `Bearer ${bob}`);
  assert.equal(cart.body.items.length, 2);
  assert.equal(cart.body.total, 2 * 1000 + 4 * 250);

  await addToCart(bob, p2, 1);
  await request(app).delete(`/cart/${p1}`).set("Authorization", `Bearer ${bob}`);
  cart = await request(app).get("/cart").set("Authorization", `Bearer ${bob}`);
  assert.deepEqual(
    cart.body.items.map((i: any) => [i.product_id, i.quantity]),
    [[p2, 1]]
  );
  await addToCart(bob, p2, 0);
  cart = await request(app).get("/cart").set("Authorization", `Bearer ${bob}`);
  assert.equal(cart.body.items.length, 0);
});

test("checkout creates order, deducts stock and empties cart", async () => {
  const p1 = await createProduct(1999, 5);
  const p2 = await createProduct(500, 3);
  await addToCart(alice, p1, 2);
  await addToCart(alice, p2, 3);

  const res = await checkout(alice);
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "pending");
  assert.equal(res.body.total, 2 * 1999 + 3 * 500);
  assert.equal(res.body.items.length, 2);
  assert.equal(await stockOf(p1), 3);
  assert.equal(await stockOf(p2), 0);

  const cart = await request(app).get("/cart").set("Authorization", `Bearer ${alice}`);
  assert.equal(cart.body.items.length, 0);

  assert.equal((await checkout(alice)).status, 400);
});

test("checkout fails without changes when stock is insufficient", async () => {
  const p1 = await createProduct(100, 5);
  const p2 = await createProduct(100, 2);
  await addToCart(alice, p1, 3);
  await addToCart(alice, p2, 2);
  // Кто-то другой выкупил товар после того, как он попал в корзину
  await addToCart(bob, p2, 1);
  assert.equal((await checkout(bob)).status, 201);

  const res = await checkout(alice);
  assert.equal(res.status, 409);
  assert.equal(await stockOf(p1), 5);
  assert.equal(await stockOf(p2), 1);
  const cart = await request(app).get("/cart").set("Authorization", `Bearer ${alice}`);
  assert.equal(cart.body.items.length, 2);
  await addToCart(alice, p1, 0);
  await addToCart(alice, p2, 0);
});

test("concurrent checkouts never oversell", async () => {
  const p = await createProduct(100, 1);
  await addToCart(alice, p, 1);
  await addToCart(bob, p, 1);
  const results = await Promise.all([checkout(alice), checkout(bob)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await stockOf(p), 0);
  for (const t of [alice, bob]) await addToCart(t, p, 0);
});

test("payment by card", async () => {
  const p = await createProduct(70000, 10);
  await addToCart(alice, p, 1);
  const order = (await checkout(alice)).body;

  const invalid = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "abc" });
  assert.equal(invalid.status, 400);

  const foreign = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${bob}`)
    .send({ method: "card", cardNumber: "4111111111111111" });
  assert.equal(foreign.status, 404);

  const declined = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4000000000000002" });
  assert.equal(declined.status, 402);

  const paid = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4111 1111 1111 1111" });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, "paid");
  assert.equal(paid.body.payments[0].card_last4, "1111");

  const again = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4111111111111111" });
  assert.equal(again.status, 409);

  assert.equal(await stockOf(p), 9);
});

test("cancel unpaid order returns stock", async () => {
  const p = await createProduct(300, 4);
  await addToCart(alice, p, 3);
  const order = (await checkout(alice)).body;
  assert.equal(await stockOf(p), 1);

  const foreign = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${bob}`).send({ reason: "передумал" });
  assert.equal(foreign.status, 404);

  const res = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.equal(await stockOf(p), 4);

  const again = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.equal(again.status, 409);
  assert.equal(await stockOf(p), 4);

  const pay = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4111111111111111" });
  assert.equal(pay.status, 409);
});

test("buyer sees own orders, admin sees all", async () => {
  const p = await createProduct(100, 10);
  await addToCart(alice, p, 1);
  const aliceOrder = (await checkout(alice)).body;
  await addToCart(bob, p, 1);
  const bobOrder = (await checkout(bob)).body;

  const aliceOrders = await request(app).get("/orders").set("Authorization", `Bearer ${alice}`);
  const aliceIds = aliceOrders.body.map((o: any) => o.id);
  assert.ok(aliceIds.includes(aliceOrder.id));
  assert.ok(!aliceIds.includes(bobOrder.id));
  assert.ok(aliceOrders.body.every((o: any) => o.user_id === aliceOrder.user_id));

  const adminOrders = await request(app).get("/orders").set("Authorization", `Bearer ${admin}`);
  const adminIds = adminOrders.body.map((o: any) => o.id);
  assert.ok(adminIds.includes(aliceOrder.id) && adminIds.includes(bobOrder.id));

  assert.equal(
    (await request(app).get(`/orders/${bobOrder.id}`).set("Authorization", `Bearer ${alice}`)).status,
    404
  );
  assert.equal(
    (await request(app).get(`/orders/${bobOrder.id}`).set("Authorization", `Bearer ${admin}`)).status,
    200
  );
});

test("payment method is chosen by buyer: paypal", async () => {
  const p = await createProduct(12345, 10);
  await addToCart(alice, p, 2);
  const order = (await checkout(alice)).body;
  const pay = (body: object) =>
    request(app).post(`/orders/${order.id}/pay`).set("Authorization", `Bearer ${alice}`).send(body);

  assert.equal((await pay({ cardNumber: "4111111111111111" })).status, 400);
  assert.equal((await pay({ method: "bitcoin" })).status, 400);
  assert.equal((await pay({ method: "paypal" })).status, 400);
  assert.equal((await pay({ method: "paypal", paypalEmail: "declined@paypal.test" })).status, 402);

  const paid = await pay({ method: "paypal", paypalEmail: "alice@paypal.test" });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, "paid");
  assert.equal(paid.body.payments[0].method, "paypal");
  assert.match(paid.body.payments[0].provider_id, /^PAYID-/);
  assert.equal(paid.body.payments[0].card_last4, null);

  assert.equal((await pay({ method: "card", cardNumber: "4111111111111111" })).status, 409);
});

async function paidOrder(token: string, productId: number, quantity: number, payment: object) {
  await addToCart(token, productId, quantity);
  const order = (await checkout(token)).body;
  const paid = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${token}`)
    .send(payment);
  assert.equal(paid.status, 200);
  return paid.body;
}

test("cancel paid card order refunds via card, returns stock, notifies buyer", async () => {
  const p = await createProduct(15000, 5);
  const order = await paidOrder(alice, p, 2, { method: "card", cardNumber: "4111111111111111" });
  assert.equal(await stockOf(p), 3);
  const before = sentNotifications.length;

  const res = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.match(res.body.payments[0].refund_id, /^card-refund-/);
  assert.equal(await stockOf(p), 5);
  assert.deepEqual(sentNotifications.slice(before), [
    { to: "alice@shop.test", text: `Заказ №${order.id} отменён. Причина: передумал. Возвращено 300.00 RUB.` },
  ]);
});

test("cancel paid paypal order refunds via paypal", async () => {
  const p = await createProduct(99900, 5);
  const order = await paidOrder(bob, p, 1, { method: "paypal", paypalEmail: "bob@paypal.test" });
  const res = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${admin}`).send({ reason: "передумал" });
  assert.equal(res.status, 200);
  assert.match(res.body.payments[0].refund_id, /^REFUND-/);
  assert.equal(await stockOf(p), 5);
  assert.equal(sentNotifications.at(-1)!.to, "bob@shop.test");
});

test("cancel unpaid order notifies without refund", async () => {
  const p = await createProduct(100, 5);
  await addToCart(alice, p, 1);
  const order = (await checkout(alice)).body;
  const res = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.deepEqual(res.body.payments, []);
  assert.deepEqual(sentNotifications.at(-1), { to: "alice@shop.test", text: `Заказ №${order.id} отменён. Причина: передумал.` });
});

test("delivered order cannot be cancelled; only admin delivers paid orders", async () => {
  const p = await createProduct(10000, 5);
  await addToCart(alice, p, 1);
  const pending = (await checkout(alice)).body;
  const deliverPending = await request(app)
    .post(`/orders/${pending.id}/deliver`)
    .set("Authorization", `Bearer ${admin}`);
  assert.equal(deliverPending.status, 409);

  const order = await paidOrder(alice, p, 1, { method: "card", cardNumber: "4111111111111111" });
  const byBuyer = await request(app).post(`/orders/${order.id}/deliver`).set("Authorization", `Bearer ${alice}`);
  assert.equal(byBuyer.status, 403);

  const delivered = await request(app).post(`/orders/${order.id}/deliver`).set("Authorization", `Bearer ${admin}`);
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.status, "delivered");

  const stock = await stockOf(p);
  const notified = sentNotifications.length;
  const cancel = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.equal(cancel.status, 409);
  assert.equal(await stockOf(p), stock);
  assert.equal(sentNotifications.length, notified);
  assert.equal((await request(app).post("/orders/999999/deliver").set("Authorization", `Bearer ${admin}`)).status, 404);
});

async function createProductIn(currency: string, price: number, stock: number) {
  const res = await request(app)
    .post("/products")
    .set("Authorization", `Bearer ${admin}`)
    .send({ name: "Product", price, stock, currency });
  return res;
}

test("product price has a currency", async () => {
  const usd = await createProductIn("USD", 1999, 3);
  assert.equal(usd.status, 201);
  assert.equal(usd.body.currency, "USD");
  assert.equal((await createProductIn("GBP", 100, 1)).status, 400);
  const rub = await createProduct(100, 1);
  assert.equal((await request(app).get(`/products/${rub}`)).body.currency, "RUB");
  const patched = await request(app)
    .patch(`/products/${rub}`)
    .set("Authorization", `Bearer ${admin}`)
    .send({ currency: "EUR" });
  assert.equal(patched.body.currency, "EUR");
});

test("cannot mix currencies in one cart or order", async () => {
  const usd = (await createProductIn("USD", 500, 5)).body.id;
  const eur = (await createProductIn("EUR", 700, 5)).body.id;
  assert.equal((await addToCart(alice, usd, 1)).status, 204);
  assert.equal((await addToCart(alice, eur, 1)).status, 409);
  const cart = await request(app).get("/cart").set("Authorization", `Bearer ${alice}`);
  assert.equal(cart.body.currency, "USD");

  // Валюта товара сменилась уже после добавления в корзину
  const other = (await createProductIn("USD", 300, 5)).body.id;
  await addToCart(alice, other, 1);
  await request(app).patch(`/products/${other}`).set("Authorization", `Bearer ${admin}`).send({ currency: "EUR" });
  assert.equal((await checkout(alice)).status, 409);
  assert.equal(await stockOf(usd), 5);
  assert.equal(await stockOf(other), 5);
  await addToCart(alice, usd, 0);
  await addToCart(alice, other, 0);
});

test("payment and refund use order currency", async () => {
  const usd = (await createProductIn("USD", 1250, 5)).body.id;
  const order = await paidOrder(alice, usd, 2, { method: "card", cardNumber: "4111111111111111" });
  assert.equal(order.currency, "USD");
  assert.equal(order.total, 2500);
  assert.deepEqual(gatewayCalls.at(-1), { call: "card.charge", amount: 2500, currency: "USD" });
  await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${alice}`).send({ reason: "передумал" });
  assert.deepEqual(gatewayCalls.at(-1), { call: "card.refund", amount: 2500, currency: "USD", reason: "передумал" });
  assert.equal(sentNotifications.at(-1)!.text, `Заказ №${order.id} отменён. Причина: передумал. Возвращено 25.00 USD.`);

  const eur = (await createProductIn("EUR", 999, 5)).body.id;
  const ppOrder = await paidOrder(bob, eur, 1, { method: "paypal", paypalEmail: "bob@paypal.test" });
  assert.equal(ppOrder.currency, "EUR");
  assert.deepEqual(gatewayCalls.at(-1), { call: "paypal.create", amount: "9.99", currency: "EUR" });
  await request(app).post(`/orders/${ppOrder.id}/cancel`).set("Authorization", `Bearer ${bob}`).send({ reason: "передумал" });
  assert.deepEqual(gatewayCalls.at(-1), { call: "paypal.refund", amount: "9.99", currency: "EUR", reason: "передумал" });
});

async function userWithRole(email: string, role: string, region = "Москва") {
  const reg = await request(app).post("/register").send({ email, password: "secret123", region });
  const set = await request(app)
    .put(`/users/${reg.body.id}/role`)
    .set("Authorization", `Bearer ${admin}`)
    .send({ role });
  assert.equal(set.status, 200);
  assert.equal(set.body.role, role);
  const res = await request(app).post("/login").send({ email, password: "secret123" });
  return res.body.token as string;
}

test("only admin assigns roles", async () => {
  const reg = await request(app).post("/register").send({ email: "dave@shop.test", password: "secret123" });
  const byBuyer = await request(app)
    .put(`/users/${reg.body.id}/role`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ role: "admin" });
  assert.equal(byBuyer.status, 403);
  const badRole = await request(app)
    .put(`/users/${reg.body.id}/role`)
    .set("Authorization", `Bearer ${admin}`)
    .send({ role: "god" });
  assert.equal(badRole.status, 400);
});

test("manager sees and cancels orders of own region", async () => {
  const manager = await userWithRole("manager@shop.test", "manager");
  const p = await createProduct(100, 10);
  await addToCart(alice, p, 1);
  const aliceOrder = (await checkout(alice)).body;
  await addToCart(bob, p, 1);
  const bobOrder = (await checkout(bob)).body;

  const list = await request(app).get("/orders").set("Authorization", `Bearer ${manager}`);
  const ids = list.body.map((o: any) => o.id);
  assert.ok(ids.includes(aliceOrder.id) && ids.includes(bobOrder.id));
  assert.equal(
    (await request(app).get(`/orders/${aliceOrder.id}`).set("Authorization", `Bearer ${manager}`)).status,
    200
  );
  const cancel = await request(app).post(`/orders/${aliceOrder.id}/cancel`).set("Authorization", `Bearer ${manager}`).send({ reason: "передумал" });
  assert.equal(cancel.status, 200);
  assert.equal(
    (await request(app).get("/payments").set("Authorization", `Bearer ${manager}`)).status,
    403
  );
});

test("admin can cancel any order, including paid ones", async () => {
  const p = await createProduct(10000, 10);
  await addToCart(alice, p, 1);
  const pending = (await checkout(alice)).body;
  const paid = await paidOrder(bob, p, 1, { method: "card", cardNumber: "4111111111111111" });
  for (const id of [pending.id, paid.id]) {
    const res = await request(app).post(`/orders/${id}/cancel`).set("Authorization", `Bearer ${admin}`).send({ reason: "передумал" });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "cancelled");
  }
  assert.equal(await stockOf(p), 10);
});

test("support sees payments but cannot refund", async () => {
  const support = await userWithRole("support@shop.test", "support");
  const p = await createProduct(42000, 10);
  const order = await paidOrder(alice, p, 1, { method: "card", cardNumber: "4111111111111111" });

  const payments = await request(app).get("/payments").set("Authorization", `Bearer ${support}`);
  assert.equal(payments.status, 200);
  const payment = payments.body.find((x: any) => x.order_id === order.id);
  assert.equal(payment.method, "card");
  assert.equal(payment.card_last4, "1111");
  assert.equal(payment.amount, 42000);

  const calls = gatewayCalls.length;
  const cancel = await request(app).post(`/orders/${order.id}/cancel`).set("Authorization", `Bearer ${support}`).send({ reason: "передумал" });
  assert.equal(cancel.status, 404);
  assert.equal(gatewayCalls.length, calls);
  assert.equal((await request(app).get(`/orders/${order.id}`).set("Authorization", `Bearer ${alice}`)).body.status, "paid");

  assert.equal((await request(app).get("/payments").set("Authorization", `Bearer ${alice}`)).status, 403);
  assert.equal((await request(app).get("/payments").set("Authorization", `Bearer ${admin}`)).status, 200);
});

test("order below minimum amount cannot be paid", async () => {
  const cases: [string, number][] = [
    ["RUB", 10000],
    ["USD", 200],
    ["EUR", 200],
  ];
  for (const [currency, min] of cases) {
    const p = (await createProductIn(currency, min - 1, 5)).body.id;
    await addToCart(alice, p, 1);
    const small = (await checkout(alice)).body;
    const calls = gatewayCalls.length;
    for (const body of [
      { method: "card", cardNumber: "4111111111111111" },
      { method: "paypal", paypalEmail: "alice@paypal.test" },
    ]) {
      const res = await request(app)
        .post(`/orders/${small.id}/pay`)
        .set("Authorization", `Bearer ${alice}`)
        .send(body);
      assert.equal(res.status, 422);
    }
    assert.equal(gatewayCalls.length, calls);
    assert.equal((await request(app).get(`/orders/${small.id}`).set("Authorization", `Bearer ${alice}`)).body.status, "pending");

    const q = (await createProductIn(currency, min, 5)).body.id;
    const ok = await paidOrder(alice, q, 1, { method: "card", cardNumber: "4111111111111111" });
    assert.equal(ok.status, "paid");
  }
});

function cancelOrder(token: string, id: number, body: object) {
  return request(app).post(`/orders/${id}/cancel`).set("Authorization", `Bearer ${token}`).send(body);
}

function startAssembly(token: string, id: number) {
  return request(app).post(`/orders/${id}/start-assembly`).set("Authorization", `Bearer ${token}`);
}

test("cancel requires a reason which goes to refund, order and notification", async () => {
  const p = await createProduct(20000, 5);
  const order = await paidOrder(bob, p, 1, { method: "paypal", paypalEmail: "bob@paypal.test" });
  assert.equal((await cancelOrder(bob, order.id, {})).status, 400);
  assert.equal((await cancelOrder(bob, order.id, { reason: "  " })).status, 400);

  const res = await cancelOrder(admin, order.id, { reason: "нет в наличии" });
  assert.equal(res.status, 200);
  assert.equal(res.body.cancel_reason, "нет в наличии");
  assert.deepEqual(gatewayCalls.at(-1), {
    call: "paypal.refund",
    amount: "200.00",
    currency: "RUB",
    reason: "нет в наличии",
  });
  assert.deepEqual(sentNotifications.at(-1), {
    to: "bob@shop.test",
    text: `Заказ №${order.id} отменён. Причина: нет в наличии. Возвращено 200.00 RUB.`,
  });
});

test("only manager or admin starts assembly", async () => {
  const manager = await userWithRole("manager2@shop.test", "manager");
  const p = await createProduct(20000, 5);
  await addToCart(alice, p, 1);
  const order = (await checkout(alice)).body;
  assert.equal((await startAssembly(alice, order.id)).status, 403);
  const started = await startAssembly(manager, order.id);
  assert.equal(started.status, 200);
  assert.ok(started.body.assembly_started_at);
  assert.equal((await startAssembly(admin, order.id)).status, 409);
  assert.equal((await startAssembly(admin, 999999)).status, 404);

  await addToCart(alice, p, 1);
  const cancelled = (await checkout(alice)).body;
  await cancelOrder(alice, cancelled.id, { reason: "передумал" });
  assert.equal((await startAssembly(admin, cancelled.id)).status, 409);
});

test("orders cannot be cancelled after assembly started", async () => {
  const p = await createProduct(20000, 10);
  const paid = await paidOrder(alice, p, 1, { method: "card", cardNumber: "4111111111111111" });
  await addToCart(alice, p, 1);
  const unpaid = (await checkout(alice)).body;
  for (const order of [paid, unpaid]) {
    assert.equal((await startAssembly(admin, order.id)).status, 200);
    const stock = await stockOf(p);
    const calls = gatewayCalls.length;
    const notes = sentNotifications.length;
    for (const token of [alice, admin]) {
      const res = await cancelOrder(token, order.id, { reason: "передумал" });
      assert.equal(res.status, 409);
    }
    assert.equal(await stockOf(p), stock);
    assert.equal(gatewayCalls.length, calls);
    assert.equal(sentNotifications.length, notes);
  }
  // Оплатить заказ после начала сборки по-прежнему можно, а доставить — тоже
  const pay = await request(app)
    .post(`/orders/${unpaid.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4111111111111111" });
  assert.equal(pay.status, 200);
  assert.equal((await request(app).post(`/orders/${paid.id}/deliver`).set("Authorization", `Bearer ${admin}`)).status, 200);
});

function checkoutWith(token: string, body: object) {
  return request(app).post("/orders").set("Authorization", `Bearer ${token}`).send({ deliveryAddress: MOSCOW, ...body });
}

test("discount: 10% for orders over 5000 RUB (or 100 USD/EUR)", async () => {
  const p = await createProduct(500000, 10);
  await addToCart(alice, p, 1);
  const exact = (await checkout(alice)).body;
  assert.equal(exact.subtotal, 500000);
  assert.equal(exact.discount, 0);
  assert.equal(exact.total, 500000);

  const q = await createProduct(250001, 10);
  await addToCart(alice, q, 2);
  const big = (await checkout(alice)).body;
  assert.equal(big.subtotal, 500002);
  assert.equal(big.discount, 50000);
  assert.equal(big.total, 450002);

  const usd = (await createProductIn("USD", 10001, 5)).body.id;
  await addToCart(alice, usd, 1);
  const bigUsd = (await checkout(alice)).body;
  assert.equal(bigUsd.discount, 1000);
  assert.equal(bigUsd.total, 9001);
});

test("discount: promo code SALE20, the larger discount wins", async () => {
  const p = await createProduct(100000, 20);
  await addToCart(alice, p, 1);
  assert.equal((await checkoutWith(alice, { promoCode: "BOGUS" })).status, 400);
  const cart = await request(app).get("/cart").set("Authorization", `Bearer ${alice}`);
  assert.equal(cart.body.items.length, 1);

  const promo = (await checkoutWith(alice, { promoCode: "SALE20" })).body;
  assert.equal(promo.promo_code, "SALE20");
  assert.equal(promo.subtotal, 100000);
  assert.equal(promo.discount, 20000);
  assert.equal(promo.total, 80000);

  // Заказ больше 5000 ₽ с промокодом: 20% вместо 10%, не 30%
  await addToCart(alice, p, 6);
  const both = (await checkoutWith(alice, { promoCode: "SALE20" })).body;
  assert.equal(both.subtotal, 600000);
  assert.equal(both.discount, 120000);
  assert.equal(both.total, 480000);
});

test("payment, refund and minimum amount use discounted total", async () => {
  // 120 ₽ со скидкой 20% = 96 ₽ — меньше минимальной суммы
  const p = await createProduct(12000, 10);
  await addToCart(alice, p, 1);
  const small = (await checkoutWith(alice, { promoCode: "SALE20" })).body;
  assert.equal(small.total, 9600);
  const pay = await request(app)
    .post(`/orders/${small.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "card", cardNumber: "4111111111111111" });
  assert.equal(pay.status, 422);

  await addToCart(alice, p, 2);
  const order = (await checkoutWith(alice, { promoCode: "SALE20" })).body;
  assert.equal(order.total, 19200);
  const paid = await request(app)
    .post(`/orders/${order.id}/pay`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ method: "paypal", paypalEmail: "alice@paypal.test" });
  assert.equal(paid.status, 200);
  assert.deepEqual(gatewayCalls.at(-1), { call: "paypal.create", amount: "192.00", currency: "RUB" });
  await request(app)
    .post(`/orders/${order.id}/cancel`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ reason: "передумал" });
  assert.deepEqual(gatewayCalls.at(-1), { call: "paypal.refund", amount: "192.00", currency: "RUB", reason: "передумал" });
  assert.match(sentNotifications.at(-1)!.text, /Возвращено 192\.00 RUB/);
});

function payOrder(token: string, id: number, body: object) {
  return request(app).post(`/orders/${id}/pay`).set("Authorization", `Bearer ${token}`).send(body);
}

test("order can be paid in parts with different methods", async () => {
  const p = await createProduct(30000, 5);
  await addToCart(alice, p, 1);
  const order = (await checkout(alice)).body;
  assert.equal((await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 0 })).status, 400);
  assert.equal((await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 1.5 })).status, 400);

  const first = await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 10000 });
  assert.equal(first.status, 200);
  assert.equal(first.body.status, "pending");
  assert.equal(first.body.paid_amount, 10000);
  assert.deepEqual(gatewayCalls.at(-1), { call: "card.charge", amount: 10000, currency: "RUB" });

  // Отклонённый платёж не учитывается
  const declined = await payOrder(alice, order.id, { method: "card", cardNumber: "4000000000000002", amount: 5000 });
  assert.equal(declined.status, 402);

  const second = await payOrder(alice, order.id, { method: "paypal", paypalEmail: "alice@paypal.test", amount: 15000 });
  assert.equal(second.body.status, "pending");
  assert.equal(second.body.paid_amount, 25000);
  assert.deepEqual(gatewayCalls.at(-1), { call: "paypal.create", amount: "150.00", currency: "RUB" });

  // Переплата запрещена
  const over = await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 5001 });
  assert.equal(over.status, 422);

  // Без суммы оплачивается остаток
  const rest = await payOrder(alice, order.id, { method: "card", cardNumber: "5555555555554444" });
  assert.equal(rest.status, 200);
  assert.equal(rest.body.status, "paid");
  assert.equal(rest.body.paid_amount, 30000);
  assert.deepEqual(
    rest.body.payments.map((x: any) => [x.method, x.amount, x.status]),
    [
      ["card", 10000, "succeeded"],
      ["paypal", 15000, "succeeded"],
      ["card", 5000, "succeeded"],
    ]
  );
  assert.equal((await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 1 })).status, 409);
});

test("cancel refunds every successful payment through its provider", async () => {
  const p = await createProduct(40000, 5);
  await addToCart(bob, p, 1);
  const order = (await checkout(bob)).body;
  await payOrder(bob, order.id, { method: "card", cardNumber: "4111111111111111", amount: 15000 });
  await payOrder(bob, order.id, { method: "paypal", paypalEmail: "bob@paypal.test", amount: 5000 });
  const calls = gatewayCalls.length;

  // Частично оплаченный заказ ещё не оплачен, но при отмене деньги возвращаются
  const res = await request(app)
    .post(`/orders/${order.id}/cancel`)
    .set("Authorization", `Bearer ${bob}`)
    .send({ reason: "долго" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.equal(res.body.paid_amount, 0);
  assert.deepEqual(gatewayCalls.slice(calls), [
    { call: "card.refund", amount: 15000, currency: "RUB", reason: "долго" },
    { call: "paypal.refund", amount: "50.00", currency: "RUB", reason: "долго" },
  ]);
  assert.ok(res.body.payments.every((x: any) => x.status === "refunded" && x.refund_id));
  assert.equal(sentNotifications.at(-1)!.text, `Заказ №${order.id} отменён. Причина: долго. Возвращено 200.00 RUB.`);
  assert.equal(await stockOf(p), 5);
});

const SPB = { region: "Санкт-Петербург", address: "Невский пр., 1" };

async function orderIn(token: string, address: object, pay = false) {
  const p = await createProduct(20000, 5);
  await addToCart(token, p, 1);
  const order = (await checkoutWith(token, { deliveryAddress: address })).body;
  if (pay) await payOrder(token, order.id, { method: "card", cardNumber: "4111111111111111" });
  return order;
}

test("checkout requires a delivery address; order gets delivery region", async () => {
  const p = await createProduct(20000, 5);
  await addToCart(alice, p, 1);
  for (const deliveryAddress of [undefined, {}, { region: "", address: "x" }, { region: "Москва" }]) {
    const res = await request(app).post("/orders").set("Authorization", `Bearer ${alice}`).send({ deliveryAddress });
    assert.equal(res.status, 400);
  }
  const order = (await checkoutWith(alice, { deliveryAddress: SPB })).body;
  assert.equal(order.delivery_region, "Санкт-Петербург");
  assert.equal(order.delivery_address, "Невский пр., 1");
});

test("user region is set at registration or by admin", async () => {
  const reg = await request(app).post("/register").send({ email: "eve@shop.test", password: "secret123", region: "Казань" });
  assert.equal(reg.body.region, "Казань");
  const byBuyer = await request(app).put(`/users/${reg.body.id}/region`).set("Authorization", `Bearer ${alice}`).send({ region: "Москва" });
  assert.equal(byBuyer.status, 403);
  const set = await request(app).put(`/users/${reg.body.id}/region`).set("Authorization", `Bearer ${admin}`).send({ region: "Москва" });
  assert.equal(set.body.region, "Москва");
  assert.equal((await request(app).put(`/users/${reg.body.id}/region`).set("Authorization", `Bearer ${admin}`).send({})).status, 400);
});

test("manager and admin see and cancel only orders of their region", async () => {
  const spbManager = await userWithRole("spb-manager@shop.test", "manager", "Санкт-Петербург");
  const spbAdmin = await userWithRole("spb-admin@shop.test", "admin", "Санкт-Петербург");
  const moscowManager = await userWithRole("msk-manager@shop.test", "manager");
  const msk = await orderIn(alice, MOSCOW);
  const spb = await orderIn(bob, SPB);

  for (const token of [spbManager, spbAdmin]) {
    const ids = (await request(app).get("/orders").set("Authorization", `Bearer ${token}`)).body.map((o: any) => o.id);
    assert.ok(ids.includes(spb.id));
    assert.ok(!ids.includes(msk.id));
    assert.equal((await request(app).get(`/orders/${msk.id}`).set("Authorization", `Bearer ${token}`)).status, 404);
    assert.equal((await cancelOrder(token, msk.id, { reason: "x" })).status, 404);
    assert.equal((await startAssembly(token, msk.id)).status, 404);
  }
  const mskIds = (await request(app).get("/orders").set("Authorization", `Bearer ${admin}`)).body.map((o: any) => o.id);
  assert.ok(mskIds.includes(msk.id) && !mskIds.includes(spb.id));
  assert.equal((await cancelOrder(moscowManager, spb.id, { reason: "x" })).status, 404);

  assert.equal((await cancelOrder(spbManager, spb.id, { reason: "нет курьеров" })).status, 200);
  const paidSpb = await orderIn(bob, SPB, true);
  assert.equal((await request(app).post(`/orders/${paidSpb.id}/deliver`).set("Authorization", `Bearer ${admin}`)).status, 404);
  assert.equal((await request(app).post(`/orders/${paidSpb.id}/deliver`).set("Authorization", `Bearer ${spbAdmin}`)).status, 200);
  assert.equal((await cancelOrder(spbAdmin, msk.id, { reason: "x" })).status, 404);
  assert.equal((await cancelOrder(admin, msk.id, { reason: "нет курьеров" })).status, 200);
});

test("buyer still sees only own orders regardless of region", async () => {
  const spb = await orderIn(bob, SPB);
  const msk = await orderIn(alice, MOSCOW);
  const ids = (await request(app).get("/orders").set("Authorization", `Bearer ${alice}`)).body.map((o: any) => o.id);
  assert.ok(ids.includes(msk.id) && !ids.includes(spb.id));
  assert.equal((await request(app).get(`/orders/${spb.id}`).set("Authorization", `Bearer ${alice}`)).status, 404);
});

test("support sees payments only for orders of own region", async () => {
  const spbSupport = await userWithRole("spb-support@shop.test", "support", "Санкт-Петербург");
  const mskSupport = await userWithRole("msk-support@shop.test", "support");
  const spb = await orderIn(bob, SPB, true);
  const msk = await orderIn(alice, MOSCOW, true);
  const seen = async (token: string) =>
    (await request(app).get("/payments").set("Authorization", `Bearer ${token}`)).body.map((x: any) => x.order_id);
  const spbSeen = await seen(spbSupport);
  assert.ok(spbSeen.includes(spb.id) && !spbSeen.includes(msk.id));
  const mskSeen = await seen(mskSupport);
  assert.ok(mskSeen.includes(msk.id) && !mskSeen.includes(spb.id));
});

function refundItems(token: string, id: number, body: object) {
  return request(app).post(`/orders/${id}/refunds`).set("Authorization", `Bearer ${token}`).send(body);
}

test("partial refund by items with order discount, split across payments", async () => {
  const manager = await userWithRole("refund-manager@shop.test", "manager");
  const a = await createProduct(30000, 10);
  const b = await createProduct(40000, 10);
  await addToCart(alice, a, 2);
  await addToCart(alice, b, 1);
  const order = (await checkoutWith(alice, { promoCode: "SALE20" })).body;
  assert.equal(order.total, 80000);
  await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111", amount: 50000 });
  await payOrder(alice, order.id, { method: "paypal", paypalEmail: "alice@paypal.test" });
  assert.equal(await stockOf(a), 8);

  let calls = gatewayCalls.length;
  const r1 = await refundItems(manager, order.id, { items: [{ productId: a, quantity: 1 }], reason: "брак" });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.status, "paid");
  assert.equal(r1.body.refunds[0].amount, 24000);
  assert.deepEqual(gatewayCalls.slice(calls), [{ call: "card.refund", amount: 24000, currency: "RUB", reason: "брак" }]);
  assert.equal(await stockOf(a), 9);
  assert.equal(sentNotifications.at(-1)!.text, `По заказу №${order.id} оформлен возврат. Причина: брак. Возвращено 240.00 RUB.`);

  calls = gatewayCalls.length;
  const r2 = await refundItems(admin, order.id, { items: [{ productId: b, quantity: 1 }], reason: "не подошло" });
  assert.equal(r2.body.refunds[1].amount, 32000);
  assert.deepEqual(r2.body.refunds[1].parts, [
    { payment_id: r2.body.payments[0].id, amount: 26000 },
    { payment_id: r2.body.payments[1].id, amount: 6000 },
  ]);
  assert.deepEqual(
    gatewayCalls.slice(calls).map((x) => [x.call, x.amount]),
    [
      ["card.refund", 26000],
      ["paypal.refund", "60.00"],
    ]
  );
  assert.equal(r2.body.payments[0].status, "refunded");
  assert.equal(await stockOf(b), 10);

  assert.equal((await refundItems(manager, order.id, { items: [{ productId: a, quantity: 2 }], reason: "x" })).status, 422);
  const r3 = await refundItems(manager, order.id, { items: [{ productId: a, quantity: 1 }], reason: "брак" });
  assert.equal(r3.body.refunds[2].amount, 24000);
  assert.equal(r3.body.refunded_amount, 80000);
  assert.ok(r3.body.payments.every((p: any) => p.status === "refunded"));
  assert.equal((await refundItems(manager, order.id, { items: [{ productId: a, quantity: 1 }], reason: "x" })).status, 422);
});

test("refund rounding never exceeds what was paid", async () => {
  const p = await createProduct(33333, 10);
  await addToCart(bob, p, 3);
  const order = (await checkoutWith(bob, { promoCode: "SALE20" })).body;
  await payOrder(bob, order.id, { method: "card", cardNumber: "4111111111111111" });
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const r = await refundItems(admin, order.id, { items: [{ productId: p, quantity: 1 }], reason: "x" });
    assert.equal(r.status, 201);
    sum += r.body.refunds.at(-1).amount;
  }
  assert.equal(sum, order.total);
});

test("refund permissions and validation", async () => {
  const spbManager = await userWithRole("refund-spb@shop.test", "manager", "Санкт-Петербург");
  const support = await userWithRole("refund-support@shop.test", "support");
  const p = await createProduct(20000, 10);
  const other = await createProduct(20000, 10);
  await addToCart(alice, p, 2);
  const pending = (await checkout(alice)).body;
  const body = { items: [{ productId: p, quantity: 1 }], reason: "x" };
  assert.equal((await refundItems(admin, pending.id, body)).status, 409);
  await payOrder(alice, pending.id, { method: "card", cardNumber: "4111111111111111" });

  assert.equal((await refundItems(alice, pending.id, body)).status, 403);
  assert.equal((await refundItems(support, pending.id, body)).status, 403);
  assert.equal((await refundItems(spbManager, pending.id, body)).status, 404);
  assert.equal((await refundItems(admin, pending.id, { items: [{ productId: p, quantity: 1 }] })).status, 400);
  assert.equal((await refundItems(admin, pending.id, { items: [], reason: "x" })).status, 400);
  assert.equal((await refundItems(admin, pending.id, { items: [{ productId: p, quantity: 0 }], reason: "x" })).status, 400);
  assert.equal((await refundItems(admin, pending.id, { items: [{ productId: other, quantity: 1 }], reason: "x" })).status, 422);
  assert.equal((await refundItems(admin, pending.id, body)).status, 201);
});

test("cancel after partial refund returns only the rest", async () => {
  const p = await createProduct(25000, 10);
  await addToCart(alice, p, 4);
  const order = (await checkout(alice)).body;
  await payOrder(alice, order.id, { method: "card", cardNumber: "4111111111111111" });
  await refundItems(admin, order.id, { items: [{ productId: p, quantity: 1 }], reason: "брак" });
  assert.equal(await stockOf(p), 7);

  const calls = gatewayCalls.length;
  const res = await request(app)
    .post(`/orders/${order.id}/cancel`)
    .set("Authorization", `Bearer ${alice}`)
    .send({ reason: "передумал" });
  assert.equal(res.status, 200);
  assert.deepEqual(gatewayCalls.slice(calls), [{ call: "card.refund", amount: 75000, currency: "RUB", reason: "передумал" }]);
  assert.equal(res.body.refunded_amount, 100000);
  assert.equal(await stockOf(p), 10);
  assert.match(sentNotifications.at(-1)!.text, /Возвращено 750\.00 RUB/);
});
