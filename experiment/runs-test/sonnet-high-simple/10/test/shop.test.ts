import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";

process.env.DATABASE_URL ??= "postgres://postgres@127.0.0.1:54329/ct_sonnet_high_simple";
process.env.ADMIN_EMAIL = "admin@shop.test";

let server: Server;
let base: string;
let pool: typeof import("../src/db").pool;

before(async () => {
  const db = await import("../src/db");
  const { app } = await import("../src/app");
  pool = db.pool;
  await db.initDb();
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(async () => {
  server.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE notifications, refunds, payments, order_items, orders, cart_items, products, sessions, users RESTART IDENTITY CASCADE`
  );
});

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function signUp(email: string): Promise<string> {
  await call("POST", "/register", undefined, { email, password: "secret123" });
  const res = await call("POST", "/login", undefined, { email, password: "secret123" });
  return res.body.token;
}

// Адрес доставки по умолчанию; регион заказа берётся из address.region.
const deliveryTo = { address: { region: "Москва", city: "Москва", street: "Тверская, 1" } };

// Администратор из ADMIN_EMAIL сразу получает регион "Москва" (регион по умолчанию во всех тестах).
async function admin() {
  const token = await signUp("admin@shop.test");
  await pool.query(`UPDATE users SET region = 'Москва' WHERE email = 'admin@shop.test'`);
  return token;
}
const buyer = (n = 1) => signUp(`buyer${n}@shop.test`);

async function addProduct(adminToken: string, name: string, price: number, stock: number, currency?: string) {
  const res = await call("POST", "/products", adminToken, { name, price, stock, currency });
  assert.equal(res.status, 201);
  return res.body.id as number;
}

async function stockOf(productId: number) {
  const res = await call("GET", "/products");
  return res.body.find((p: any) => p.id === productId).stock;
}

// ---------- users ----------

test("registration creates a buyer, admin email creates an admin", async () => {
  const buyerRes = await call("POST", "/register", undefined, { email: "a@b.c", password: "secret123" });
  assert.equal(buyerRes.status, 201);
  assert.equal(buyerRes.body.role, "buyer");
  const adminRes = await call("POST", "/register", undefined, { email: "admin@shop.test", password: "secret123" });
  assert.equal(adminRes.body.role, "admin");
});

test("registration rejects duplicate email and bad input", async () => {
  await call("POST", "/register", undefined, { email: "a@b.c", password: "secret123" });
  assert.equal((await call("POST", "/register", undefined, { email: "a@b.c", password: "secret123" })).status, 409);
  assert.equal((await call("POST", "/register", undefined, { email: "nope", password: "secret123" })).status, 400);
  assert.equal((await call("POST", "/register", undefined, { email: "x@b.c", password: "123" })).status, 400);
});

test("login works with right password only", async () => {
  await call("POST", "/register", undefined, { email: "a@b.c", password: "secret123" });
  const ok = await call("POST", "/login", undefined, { email: "a@b.c", password: "secret123" });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  assert.equal((await call("POST", "/login", undefined, { email: "a@b.c", password: "wrong-pass" })).status, 401);
  assert.equal((await call("POST", "/login", undefined, { email: "no@b.c", password: "secret123" })).status, 401);
});

test("protected routes need a valid token", async () => {
  assert.equal((await call("GET", "/cart")).status, 401);
  assert.equal((await call("GET", "/orders", "bad-token")).status, 401);
});

// ---------- catalog ----------

test("only admin manages products; catalog is public", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "Чайник", 150050, 10);

  assert.equal((await call("POST", "/products", buyerToken, { name: "X", price: 1, stock: 1 })).status, 403);
  assert.equal((await call("PATCH", `/products/${id}`, buyerToken, { stock: 5 })).status, 403);

  const patched = await call("PATCH", `/products/${id}`, adminToken, { price: 99900, stock: 7 });
  assert.equal(patched.status, 200);

  const list = await call("GET", "/products");
  assert.deepEqual(list.body, [{ id, name: "Чайник", price: 99900, currency: "RUB", stock: 7 }]);
});

test("prices must be whole kopecks, stock non-negative", async () => {
  const adminToken = await admin();
  assert.equal((await call("POST", "/products", adminToken, { name: "X", price: 10.5, stock: 1 })).status, 400);
  assert.equal((await call("POST", "/products", adminToken, { name: "X", price: -1, stock: 1 })).status, 400);
  assert.equal((await call("POST", "/products", adminToken, { name: "X", price: 100, stock: -1 })).status, 400);
  assert.equal((await call("PATCH", "/products/9999", adminToken, { stock: 1 })).status, 404);
  assert.equal((await call("PATCH", "/products/abc", adminToken, { stock: 1 })).status, 404);
});

// ---------- cart ----------

test("cart: add, change, remove, total in kopecks", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await addProduct(adminToken, "A", 1000, 10);
  const b = await addProduct(adminToken, "B", 250, 10);

  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 2 });
  await call("PUT", `/cart/items/${b}`, buyerToken, { quantity: 3 });
  let cart = await call("GET", "/cart", buyerToken);
  assert.equal(cart.body.total, 2 * 1000 + 3 * 250);
  assert.equal(cart.body.items.length, 2);

  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 1 });
  cart = await call("PUT", `/cart/items/${b}`, buyerToken, { quantity: 0 });
  assert.equal(cart.body.total, 1000);
  assert.equal(cart.body.items.length, 1);

  assert.equal((await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: -1 })).status, 400);
  assert.equal((await call("PUT", "/cart/items/9999", buyerToken, { quantity: 1 })).status, 404);

  await call("DELETE", "/cart", buyerToken);
  assert.equal((await call("GET", "/cart", buyerToken)).body.items.length, 0);
});

test("carts of different buyers are separate", async () => {
  const adminToken = await admin();
  const b1 = await buyer(1);
  const b2 = await buyer(2);
  const id = await addProduct(adminToken, "A", 1000, 10);
  await call("PUT", `/cart/items/${id}`, b1, { quantity: 2 });
  assert.equal((await call("GET", "/cart", b2)).body.items.length, 0);
});

// ---------- checkout ----------

test("checkout creates order, decreases stock and empties cart", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await addProduct(adminToken, "A", 1000, 10);
  const b = await addProduct(adminToken, "B", 250, 5);
  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 2 });
  await call("PUT", `/cart/items/${b}`, buyerToken, { quantity: 5 });

  const res = await call("POST", "/orders", buyerToken, deliveryTo);
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "new");
  assert.equal(res.body.total, 2 * 1000 + 5 * 250);
  assert.deepEqual(res.body.items, [
    { product_id: a, quantity: 2, price: 1000, returned_quantity: 0 },
    { product_id: b, quantity: 5, price: 250, returned_quantity: 0 },
  ]);
  assert.equal(await stockOf(a), 8);
  assert.equal(await stockOf(b), 0);
  assert.equal((await call("GET", "/cart", buyerToken)).body.items.length, 0);
});

test("order keeps the price from checkout time", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await addProduct(adminToken, "A", 1000, 10);
  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 1 });
  const order = await call("POST", "/orders", buyerToken, deliveryTo);
  await call("PATCH", `/products/${a}`, adminToken, { price: 5000 });
  const again = await call("GET", `/orders/${order.body.id}`, buyerToken);
  assert.equal(again.body.total, 1000);
  assert.equal(again.body.items[0].price, 1000);
});

test("checkout fails on empty cart", async () => {
  const buyerToken = await buyer();
  assert.equal((await call("POST", "/orders", buyerToken, deliveryTo)).status, 400);
});

test("checkout fails when stock is not enough and changes nothing", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await addProduct(adminToken, "A", 1000, 10);
  const b = await addProduct(adminToken, "B", 250, 2);
  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 3 });
  await call("PUT", `/cart/items/${b}`, buyerToken, { quantity: 3 });

  assert.equal((await call("POST", "/orders", buyerToken, deliveryTo)).status, 409);
  assert.equal(await stockOf(a), 10);
  assert.equal(await stockOf(b), 2);
  assert.equal((await call("GET", "/cart", buyerToken)).body.items.length, 2);
  assert.equal((await call("GET", "/orders", buyerToken)).body.length, 0);
});

test("two buyers racing for the last item: only one gets it", async () => {
  const adminToken = await admin();
  const b1 = await buyer(1);
  const b2 = await buyer(2);
  const id = await addProduct(adminToken, "Last", 1000, 1);
  await call("PUT", `/cart/items/${id}`, b1, { quantity: 1 });
  await call("PUT", `/cart/items/${id}`, b2, { quantity: 1 });

  const results = await Promise.all([call("POST", "/orders", b1, deliveryTo), call("POST", "/orders", b2, deliveryTo)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await stockOf(id), 0);
});

// ---------- payment ----------

async function newOrder(adminToken: string, buyerToken: string, price = 10000, qty = 2, stock = 10) {
  const id = await addProduct(adminToken, "P", price, stock);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: qty });
  const res = await call("POST", "/orders", buyerToken, deliveryTo);
  return { productId: id, orderId: res.body.id as number };
}

test("payment by card marks the order as paid", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  const res = await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "paid");
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "paid");
});

test("declined card keeps the order unpaid; bad card number is rejected", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4000000000000002" })).status, 402);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "123" })).status, 400);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, {})).status, 400);
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "new");
  // после отказа можно заплатить другой картой
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" })).status, 200);
});

test("order can be paid with PayPal", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  const res = await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "paid");
  assert.equal(res.body.payments[0].method, "paypal");
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" })).status, 409);
});

test("card payment is recorded as card", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  const res = await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "card", cardNumber: "4111111111111111" });
  assert.equal(res.body.payments[0].method, "card");
});

test("declined or invalid PayPal payment keeps the order unpaid", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "denied@pay.test" })).status, 402);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal" })).status, 400);
  // номер карты не заменяет данные PayPal
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", cardNumber: "4111111111111111" })).status, 400);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "bitcoin" })).status, 400);
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "new");
});

test("order cannot be paid twice or by someone else", async () => {
  const adminToken = await admin();
  const owner = await buyer(1);
  const other = await buyer(2);
  const { orderId } = await newOrder(adminToken, owner);
  const card = { cardNumber: "4111111111111111" };
  assert.equal((await call("POST", `/orders/${orderId}/pay`, other, card)).status, 404);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, owner, card)).status, 200);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, owner, card)).status, 409);
});

// ---------- cancel ----------

test("cancelling an unpaid order returns stock", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken, 10000, 4, 10);
  assert.equal(await stockOf(productId), 6);

  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.equal(await stockOf(productId), 10);

  // повторная отмена не возвращает остатки второй раз
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" })).status, 409);
  assert.equal(await stockOf(productId), 10);
});

test("cancelled order cannot be paid", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const cancelled = await newOrder(adminToken, buyerToken, 10000, 1, 10);
  await call("POST", `/orders/${cancelled.orderId}/cancel`, buyerToken, { reason: "передумал" });
  const res = await call("POST", `/orders/${cancelled.orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  assert.equal(res.status, 409);
});

test("cancelling a card-paid order refunds to the card and returns stock", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken, 10000, 3, 10);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  assert.equal(await stockOf(productId), 7);

  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.equal(res.body.refunds[0].amount, 30000);
  assert.equal(res.body.refunds[0].method, "card");
  assert.equal(await stockOf(productId), 10);

  // повторная отмена не делает второй возврат и не возвращает остатки второй раз
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" })).status, 409);
  assert.equal(await stockOf(productId), 10);
});

test("cancelling a PayPal-paid order refunds via PayPal", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken, 15000, 2, 10);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" });
  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.refunds[0].method, "paypal");
  assert.equal(res.body.refunds[0].amount, 30000);
  assert.equal(await stockOf(productId), 10);
});

test("unpaid order is cancelled without a refund", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.deepEqual(res.body.refunds, []);
});

test("failed refund leaves the order paid and stock untouched", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const card = await newOrder(adminToken, buyerToken, 10000, 2, 10);
  await call("POST", `/orders/${card.orderId}/pay`, buyerToken, { cardNumber: "4111111111110003" });
  assert.equal((await call("POST", `/orders/${card.orderId}/cancel`, buyerToken, { reason: "передумал" })).status, 502);
  assert.equal((await call("GET", `/orders/${card.orderId}`, buyerToken)).body.status, "paid");
  assert.equal(await stockOf(card.productId), 8);

  const pp = await newOrder(adminToken, buyerToken, 10000, 2, 10);
  await call("POST", `/orders/${pp.orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "norefund@pay.test" });
  assert.equal((await call("POST", `/orders/${pp.orderId}/cancel`, buyerToken, { reason: "передумал" })).status, 502);
  assert.equal((await call("GET", `/orders/${pp.orderId}`, buyerToken)).body.status, "paid");
  assert.equal(await stockOf(pp.productId), 8);
  assert.equal((await call("GET", "/notifications", buyerToken)).body.length, 0);
});

test("delivery: only admin, only paid orders; delivered order cannot be cancelled", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken, 10000, 2, 10);

  assert.equal((await call("POST", `/orders/${orderId}/deliver`, buyerToken)).status, 403);
  assert.equal((await call("POST", `/orders/${orderId}/deliver`, adminToken)).status, 409); // не оплачен
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  assert.equal((await call("POST", `/orders/9999/deliver`, adminToken)).status, 404);

  const delivered = await call("POST", `/orders/${orderId}/deliver`, adminToken);
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.status, "delivered");

  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" })).status, 409);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, adminToken, { reason: "передумал" })).status, 409);
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "delivered");
  assert.equal(await stockOf(productId), 8);
  assert.equal((await call("POST", `/orders/${orderId}/deliver`, adminToken)).status, 409);
});

test("buyer is notified about cancellation, also when admin cancels", async () => {
  const adminToken = await admin();
  const owner = await buyer(1);
  const other = await buyer(2);
  const a = await newOrder(adminToken, owner);
  const b = await newOrder(adminToken, owner);
  await call("POST", `/orders/${a.orderId}/cancel`, owner, { reason: "передумал" });
  await call("POST", `/orders/${b.orderId}/pay`, owner, { cardNumber: "4111111111111111" });
  await call("POST", `/orders/${b.orderId}/cancel`, adminToken, { reason: "передумал" });

  const notes = await call("GET", "/notifications", owner);
  assert.equal(notes.body.length, 2);
  assert.match(notes.body[0].text, new RegExp(`${a.orderId}`));
  assert.match(notes.body[1].text, new RegExp(`${b.orderId}`));
  assert.equal((await call("GET", "/notifications", other)).body.length, 0);
  assert.equal((await call("GET", "/notifications")).status, 401);
});

test("a buyer cannot cancel someone else's order", async () => {
  const adminToken = await admin();
  const owner = await buyer(1);
  const other = await buyer(2);
  const { orderId } = await newOrder(adminToken, owner);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, other, { reason: "передумал" })).status, 404);
});

// ---------- visibility ----------

test("buyer sees only own orders, admin sees all", async () => {
  const adminToken = await admin();
  const b1 = await buyer(1);
  const b2 = await buyer(2);
  const o1 = await newOrder(adminToken, b1);
  const o2 = await newOrder(adminToken, b2);

  const mine = await call("GET", "/orders", b1);
  assert.deepEqual(mine.body.map((o: any) => o.id), [o1.orderId]);

  const all = await call("GET", "/orders", adminToken);
  assert.deepEqual(all.body.map((o: any) => o.id), [o1.orderId, o2.orderId]);

  assert.equal((await call("GET", `/orders/${o2.orderId}`, b1)).status, 404);
  assert.equal((await call("GET", `/orders/${o2.orderId}`, adminToken)).status, 200);
  assert.equal((await call("GET", "/orders/abc", b1)).status, 404);
});

// ---------- currencies ----------

test("product has a currency: RUB by default, only RUB/USD/EUR allowed", async () => {
  const adminToken = await admin();
  const rub = await call("POST", "/products", adminToken, { name: "A", price: 100, stock: 1 });
  assert.equal(rub.body.currency, "RUB");
  const usd = await call("POST", "/products", adminToken, { name: "B", price: 100, stock: 1, currency: "USD" });
  assert.equal(usd.body.currency, "USD");
  assert.equal((await call("POST", "/products", adminToken, { name: "C", price: 100, stock: 1, currency: "GBP" })).status, 400);
  assert.equal((await call("PATCH", `/products/${rub.body.id}`, adminToken, { currency: "EUR" })).body.currency, "EUR");
  assert.equal((await call("PATCH", `/products/${rub.body.id}`, adminToken, { currency: "XXX" })).status, 400);
});

test("cart and order cannot mix currencies", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const rub = await addProduct(adminToken, "R", 1000, 10, "RUB");
  const usd1 = await addProduct(adminToken, "U1", 500, 10, "USD");
  const usd2 = await addProduct(adminToken, "U2", 700, 10, "USD");

  await call("PUT", `/cart/items/${usd1}`, buyerToken, { quantity: 1 });
  assert.equal((await call("PUT", `/cart/items/${rub}`, buyerToken, { quantity: 1 })).status, 409);
  const cart = await call("PUT", `/cart/items/${usd2}`, buyerToken, { quantity: 2 });
  assert.equal(cart.status, 200);
  assert.equal(cart.body.currency, "USD");
  assert.equal(cart.body.total, 500 + 1400);

  // после очистки корзины можно купить в другой валюте
  await call("DELETE", "/cart", buyerToken);
  assert.equal((await call("PUT", `/cart/items/${rub}`, buyerToken, { quantity: 1 })).status, 200);
});

test("checkout refuses a cart that became mixed after a currency change", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await addProduct(adminToken, "A", 1000, 10, "RUB");
  const b = await addProduct(adminToken, "B", 1000, 10, "RUB");
  await call("PUT", `/cart/items/${a}`, buyerToken, { quantity: 1 });
  await call("PUT", `/cart/items/${b}`, buyerToken, { quantity: 1 });
  await call("PATCH", `/products/${b}`, adminToken, { currency: "EUR" });

  assert.equal((await call("POST", "/orders", buyerToken, deliveryTo)).status, 409);
  assert.equal(await stockOf(a), 10);
  assert.equal(await stockOf(b), 10);
});

test("order gets the currency of its products and keeps it", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "U", 1999, 10, "USD");
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 2 });
  const order = await call("POST", "/orders", buyerToken, deliveryTo);
  assert.equal(order.body.currency, "USD");
  assert.equal(order.body.total, 3998);

  await call("PATCH", `/products/${id}`, adminToken, { currency: "EUR" });
  const again = await call("GET", `/orders/${order.body.id}`, buyerToken);
  assert.equal(again.body.currency, "USD");
  assert.equal((await call("GET", "/orders", buyerToken)).body[0].currency, "USD");
});

test("refund is made in the order currency, for card and PayPal", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();

  const eur = await addProduct(adminToken, "E", 1000, 10, "EUR");
  await call("PUT", `/cart/items/${eur}`, buyerToken, { quantity: 2 });
  const o1 = (await call("POST", "/orders", buyerToken, deliveryTo)).body.id;
  assert.equal((await call("POST", `/orders/${o1}/pay`, buyerToken, { cardNumber: "4111111111111111" })).status, 200);
  // цена товара и валюта меняются после оплаты - возврат остаётся в валюте заказа
  await call("PATCH", `/products/${eur}`, adminToken, { currency: "USD", price: 1 });
  const r1 = await call("POST", `/orders/${o1}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(r1.body.refunds[0].currency, "EUR");
  assert.equal(r1.body.refunds[0].amount, 2000);

  const usd = await addProduct(adminToken, "U", 250, 10, "USD");
  await call("PUT", `/cart/items/${usd}`, buyerToken, { quantity: 4 });
  const o2 = (await call("POST", "/orders", buyerToken, deliveryTo)).body.id;
  await call("POST", `/orders/${o2}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" });
  const r2 = await call("POST", `/orders/${o2}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(r2.body.refunds[0].currency, "USD");
  assert.equal(r2.body.refunds[0].amount, 1000);
  assert.equal(r2.body.refunds[0].method, "paypal");
});

test("unpaid order has no refund and RUB orders still work as before", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);
  const res = await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  assert.equal(res.body.currency, "RUB");
  assert.equal(res.body.status, "paid");
});

// ---------- manager and support ----------

// Регистрирует пользователя и назначает ему роль от имени администратора.
async function staff(adminToken: string, email: string, role: string, region = "Москва") {
  const reg = await call("POST", "/register", undefined, { email, password: "secret123" });
  const res = await call("PATCH", `/users/${reg.body.id}`, adminToken, { role, region });
  assert.equal(res.status, 200);
  const login = await call("POST", "/login", undefined, { email, password: "secret123" });
  return login.body.token as string;
}

test("only admin assigns roles", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const other = await call("POST", "/register", undefined, { email: "x@shop.test", password: "secret123" });

  assert.equal((await call("PATCH", `/users/${other.body.id}`, buyerToken, { role: "admin" })).status, 403);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, adminToken, { role: "king" })).status, 400);
  assert.equal((await call("PATCH", `/users/9999`, adminToken, { role: "manager" })).status, 404);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, adminToken, { role: "manager" })).body.role, "manager");
  const login = await call("POST", "/login", undefined, { email: "x@shop.test", password: "secret123" });
  assert.equal(login.body.role, "manager");
});

test("manager sees all orders, buyer only own", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager");
  const b1 = await buyer(1);
  const b2 = await buyer(2);
  const o1 = await newOrder(adminToken, b1);
  const o2 = await newOrder(adminToken, b2);

  assert.deepEqual((await call("GET", "/orders", manager)).body.map((o: any) => o.id), [o1.orderId, o2.orderId]);
  assert.equal((await call("GET", `/orders/${o2.orderId}`, manager)).status, 200);
  assert.deepEqual((await call("GET", "/orders", b1)).body.map((o: any) => o.id), [o1.orderId]);
  assert.equal((await call("GET", `/orders/${o2.orderId}`, b1)).status, 404);
});

test("manager cannot cancel other people's orders, admin can cancel any", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager");
  const owner = await buyer(1);
  const unpaid = await newOrder(adminToken, owner);
  const paid = await newOrder(adminToken, owner);
  await call("POST", `/orders/${paid.orderId}/pay`, owner, { cardNumber: "4111111111111111" });

  assert.equal((await call("POST", `/orders/${unpaid.orderId}/cancel`, manager, { reason: "передумал" })).status, 403);
  assert.equal((await call("POST", `/orders/${paid.orderId}/cancel`, manager, { reason: "передумал" })).status, 403);
  assert.equal((await call("GET", `/orders/${paid.orderId}`, owner)).body.status, "paid");

  assert.equal((await call("POST", `/orders/${unpaid.orderId}/cancel`, adminToken, { reason: "передумал" })).body.status, "cancelled");
  const refunded = await call("POST", `/orders/${paid.orderId}/cancel`, adminToken, { reason: "передумал" });
  assert.equal(refunded.body.status, "cancelled");
  assert.equal(refunded.body.refunds[0].amount, 20000);
  assert.equal(await stockOf(paid.productId), 10);
});

test("support sees payments but cannot refund", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support");
  const owner = await buyer(1);
  const paid = await newOrder(adminToken, owner, 10000, 2, 10);
  await newOrder(adminToken, owner); // неоплаченный заказ - не платёж
  await call("POST", `/orders/${paid.orderId}/pay`, owner, { method: "paypal", paypalEmail: "me@pay.test" });

  const ownerId = (await call("GET", `/orders/${paid.orderId}`, owner)).body.user_id;
  const payments = await call("GET", "/payments", support);
  assert.equal(payments.status, 200);
  assert.deepEqual(payments.body, [
    { id: 1, order_id: paid.orderId, user_id: ownerId, amount: 20000, refunded_amount: 0, currency: "RUB", method: "paypal", refunded: false },
  ]);

  // возврат (отмена оплаченного заказа) для поддержки закрыт: чужой заказ ей даже не виден
  assert.equal((await call("POST", `/orders/${paid.orderId}/cancel`, support, { reason: "передумал" })).status, 404);
  assert.equal((await call("GET", `/orders/${paid.orderId}`, owner)).body.status, "paid");
  assert.equal(await stockOf(paid.productId), 8);

  // после возврата, сделанного администратором, платёж помечен как возвращённый
  await call("POST", `/orders/${paid.orderId}/cancel`, adminToken, { reason: "передумал" });
  assert.equal((await call("GET", "/payments", support)).body[0].refunded, true);
});

test("payments are visible to support and admin only; support has no access to others' orders", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support");
  const manager = await staff(adminToken, "manager@shop.test", "manager");
  const owner = await buyer(1);
  const order = await newOrder(adminToken, owner);

  assert.equal((await call("GET", "/payments", owner)).status, 403);
  assert.equal((await call("GET", "/payments", manager)).status, 403);
  assert.equal((await call("GET", "/payments")).status, 401);
  assert.equal((await call("GET", "/payments", adminToken)).status, 200);

  assert.deepEqual((await call("GET", "/orders", support)).body, []);
  assert.equal((await call("GET", `/orders/${order.orderId}`, support)).status, 404);
  assert.equal((await call("POST", `/orders/${order.orderId}/cancel`, support, { reason: "передумал" })).status, 404);
});

test("support cannot cancel even own paid order (refund)", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support");
  const id = await addProduct(adminToken, "P", 10000, 10);
  await call("PUT", `/cart/items/${id}`, support, { quantity: 1 });
  const order = (await call("POST", "/orders", support, deliveryTo)).body.id;
  await call("POST", `/orders/${order}/pay`, support, { cardNumber: "4111111111111111" });
  assert.equal((await call("POST", `/orders/${order}/cancel`, support, { reason: "передумал" })).status, 403);
  assert.equal((await call("GET", `/orders/${order}`, support)).body.status, "paid");
});

// ---------- minimum payment amount ----------

async function orderOf(adminToken: string, buyerToken: string, price: number, currency: string) {
  const id = await addProduct(adminToken, "M", price, 10, currency);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 1 });
  const res = await call("POST", "/orders", buyerToken, deliveryTo);
  return { productId: id, orderId: res.body.id as number };
}

const card = { cardNumber: "4111111111111111" };

test("order below 100 RUB cannot be paid, 100 RUB can", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const small = await orderOf(adminToken, buyerToken, 9999, "RUB");
  assert.equal((await call("POST", `/orders/${small.orderId}/pay`, buyerToken, card)).status, 422);
  assert.equal((await call("POST", `/orders/${small.orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" })).status, 422);
  assert.equal((await call("GET", `/orders/${small.orderId}`, buyerToken)).body.status, "new");

  const edge = await orderOf(adminToken, buyerToken, 10000, "RUB");
  assert.equal((await call("POST", `/orders/${edge.orderId}/pay`, buyerToken, card)).status, 200);
});

test("minimum is 2 USD and 2 EUR", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  for (const currency of ["USD", "EUR"]) {
    const small = await orderOf(adminToken, buyerToken, 199, currency);
    assert.equal((await call("POST", `/orders/${small.orderId}/pay`, buyerToken, card)).status, 422);
    const edge = await orderOf(adminToken, buyerToken, 200, currency);
    const res = await call("POST", `/orders/${edge.orderId}/pay`, buyerToken, card);
    assert.equal(res.status, 200);
    assert.equal(res.body.currency, currency);
  }
});

test("minimum applies to the order total, not to a single item", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "Cheap", 5000, 10);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 2 });
  const order = (await call("POST", "/orders", buyerToken, deliveryTo)).body.id;
  assert.equal((await call("POST", `/orders/${order}/pay`, buyerToken, card)).status, 200);
});

test("order below the minimum can still be cancelled and stock returns", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const small = await orderOf(adminToken, buyerToken, 5000, "RUB");
  assert.equal(await stockOf(small.productId), 9);
  const res = await call("POST", `/orders/${small.orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.body.status, "cancelled");
  assert.equal(await stockOf(small.productId), 10);
});

// ---------- assembly and cancellation reason ----------

test("cancel requires a reason, which goes to the refund, the order and the notification", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });

  for (const body of [undefined, {}, { reason: "" }, { reason: "   " }, { reason: 5 }, { reason: "x".repeat(501) }]) {
    assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, body)).status, 400);
  }
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "paid");
  assert.equal(await stockOf(productId), 8);

  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "нашёл дешевле" });
  assert.equal(res.status, 200);
  assert.equal(res.body.refunds[0].reason, "нашёл дешевле");
  assert.equal(res.body.cancel_reason, "нашёл дешевле");

  const notes = await call("GET", "/notifications", buyerToken);
  assert.equal(notes.body.length, 1);
  assert.match(notes.body[0].text, /нашёл дешевле/);
});

test("reason of an unpaid order cancellation and of an admin cancellation", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const a = await newOrder(adminToken, buyerToken);
  const b = await newOrder(adminToken, buyerToken);
  const ra = await call("POST", `/orders/${a.orderId}/cancel`, buyerToken, { reason: "ошибся" });
  assert.equal(ra.body.cancel_reason, "ошибся");
  assert.deepEqual(ra.body.refunds, []);
  await call("POST", `/orders/${b.orderId}/cancel`, adminToken, { reason: "нет в наличии у поставщика" });

  const notes = (await call("GET", "/notifications", buyerToken)).body;
  assert.match(notes[0].text, /ошибся/);
  assert.match(notes[1].text, /нет в наличии у поставщика/);
});

test("only admin starts assembly; not for cancelled, delivered or already started orders", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager");
  const buyerToken = await buyer();
  const { orderId } = await newOrder(adminToken, buyerToken);

  assert.equal((await call("POST", `/orders/${orderId}/start-assembly`, buyerToken)).status, 403);
  assert.equal((await call("POST", `/orders/${orderId}/start-assembly`, manager)).status, 403);
  assert.equal((await call("POST", `/orders/9999/start-assembly`, adminToken)).status, 404);
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.assembly_started, false);

  const res = await call("POST", `/orders/${orderId}/start-assembly`, adminToken);
  assert.equal(res.status, 200);
  assert.equal(res.body.assembly_started, true);
  assert.equal((await call("POST", `/orders/${orderId}/start-assembly`, adminToken)).status, 409);

  const cancelled = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${cancelled.orderId}/cancel`, buyerToken, { reason: "r" });
  assert.equal((await call("POST", `/orders/${cancelled.orderId}/start-assembly`, adminToken)).status, 409);

  const delivered = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${delivered.orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  await call("POST", `/orders/${delivered.orderId}/deliver`, adminToken);
  assert.equal((await call("POST", `/orders/${delivered.orderId}/start-assembly`, adminToken)).status, 409);
});

test("paid order cannot be cancelled after assembly started: no refund, stock stays", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  await call("POST", `/orders/${orderId}/start-assembly`, adminToken);

  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "r" })).status, 409);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, adminToken, { reason: "r" })).status, 409);
  const order = (await call("GET", `/orders/${orderId}`, buyerToken)).body;
  assert.equal(order.status, "paid");
  assert.deepEqual(order.refunds, []);
  assert.equal(await stockOf(productId), 8);
  assert.equal((await call("GET", "/notifications", buyerToken)).body.length, 0);
});

test("unpaid order cannot be cancelled after assembly started either", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/start-assembly`, adminToken);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "r" })).status, 409);
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "new");
  assert.equal(await stockOf(productId), 8);
  // оплатить такой заказ по-прежнему можно, отменить - нет
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" })).status, 200);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "r" })).status, 409);
});

test("before assembly a paid order is still cancelled with a refund", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await newOrder(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4111111111111111" });
  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "r" });
  assert.equal(res.body.status, "cancelled");
  assert.equal(res.body.refunds[0].amount, 20000);
  assert.equal(await stockOf(productId), 10);
});

// ---------- discounts ----------

async function checkout(adminToken: string, buyerToken: string, price: number, qty: number, currency: string, promoCode?: string) {
  const id = await addProduct(adminToken, "D", price, 100, currency);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: qty });
  const res = await call("POST", "/orders", buyerToken, { ...deliveryTo, promoCode });
  assert.equal(res.status, 201);
  return res.body;
}

test("no discount up to and including 5000 RUB", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const order = await checkout(adminToken, buyerToken, 250000, 2, "RUB"); // ровно 5000 руб
  assert.equal(order.subtotal, 500000);
  assert.equal(order.discount, 0);
  assert.equal(order.total, 500000);
});

test("10% discount for an order over 5000 RUB", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const order = await checkout(adminToken, buyerToken, 300000, 2, "RUB"); // 6000 руб
  assert.equal(order.subtotal, 600000);
  assert.equal(order.discount, 60000);
  assert.equal(order.total, 540000);
  assert.equal(order.items[0].price, 300000); // цена позиции без изменений

  const edge = await checkout(adminToken, buyerToken, 500001, 1, "RUB"); // на копейку выше порога
  assert.equal(edge.discount, 50000); // дробная часть скидки отбрасывается
  assert.equal(edge.total, 450001);
});

test("SALE20 gives 20% on any amount", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const order = await checkout(adminToken, buyerToken, 10000, 2, "RUB", "SALE20");
  assert.equal(order.promo_code, "SALE20");
  assert.equal(order.discount, 4000);
  assert.equal(order.total, 16000);
});

test("discounts do not add up: the bigger one applies", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const order = await checkout(adminToken, buyerToken, 600000, 1, "RUB", "SALE20"); // и 10%, и 20%
  assert.equal(order.discount, 120000); // 20%, не 30%
  assert.equal(order.total, 480000);
});

test("unknown promo code is rejected and nothing changes", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "D", 10000, 10);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 1 });
  for (const promoCode of ["SALE50", "sale20", ""]) {
    assert.equal((await call("POST", "/orders", buyerToken, { ...deliveryTo, promoCode })).status, 400);
  }
  assert.equal(await stockOf(id), 10);
  assert.equal((await call("GET", "/cart", buyerToken)).body.items.length, 1);
  assert.equal((await call("POST", "/orders", buyerToken, deliveryTo)).status, 201); // без промокода - обычный заказ
});

test("USD and EUR have their own thresholds (100)", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const noDiscount = await checkout(adminToken, buyerToken, 10000, 1, "USD");
  assert.equal(noDiscount.discount, 0);
  const discounted = await checkout(adminToken, buyerToken, 10000, 2, "EUR");
  assert.equal(discounted.discount, 2000);
  assert.equal(discounted.total, 18000);
});

test("minimum payment rule uses the amount after discount", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const plain = await checkout(adminToken, buyerToken, 12000, 1, "RUB"); // 120 руб
  assert.equal((await call("POST", `/orders/${plain.id}/pay`, buyerToken, card)).status, 200);
  const promo = await checkout(adminToken, buyerToken, 12000, 1, "RUB", "SALE20"); // 96 руб после скидки
  assert.equal(promo.total, 9600);
  assert.equal((await call("POST", `/orders/${promo.id}/pay`, buyerToken, card)).status, 422);
  assert.equal((await call("GET", `/orders/${promo.id}`, buyerToken)).body.status, "new");
});

test("payment and refund use the discounted total", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const order = await checkout(adminToken, buyerToken, 300000, 2, "RUB", "SALE20"); // 6000 руб, скидка 20%
  assert.equal(order.total, 480000);
  const paid = await call("POST", `/orders/${order.id}/pay`, buyerToken, { method: "paypal", paypalEmail: "me@pay.test" });
  assert.equal(paid.body.total, 480000);
  assert.equal((await call("GET", "/payments", adminToken)).body[0].amount, 480000);

  const cancelled = await call("POST", `/orders/${order.id}/cancel`, buyerToken, { reason: "r" });
  assert.equal(cancelled.body.refunds[0].amount, 480000);
  assert.equal(cancelled.body.refunds[0].currency, "RUB");
});

// ---------- partial payments ----------

// Заказ на 300 руб (30000 копеек).
async function order30000(adminToken: string, buyerToken: string) {
  return newOrder(adminToken, buyerToken, 15000, 2, 10);
}

const paypal = { method: "paypal", paypalEmail: "me@pay.test" };

test("order is paid in parts, also with different methods", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);

  const first = await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  assert.equal(first.status, 200);
  assert.equal(first.body.status, "new");
  assert.equal(first.body.paid_amount, 10000);

  const second = await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...paypal, amount: 12000 });
  assert.equal(second.body.status, "new");
  assert.equal(second.body.paid_amount, 22000);

  // без amount платится весь остаток
  const last = await call("POST", `/orders/${orderId}/pay`, buyerToken, card);
  assert.equal(last.body.status, "paid");
  assert.equal(last.body.paid_amount, 30000);
  assert.deepEqual(
    last.body.payments.map((p: any) => [p.amount, p.method, p.status]),
    [[10000, "card", "succeeded"], [12000, "paypal", "succeeded"], [8000, "card", "succeeded"]]
  );
});

test("order becomes paid exactly when payments reach its total", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 29999 });
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.status, "new");
  const res = await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 1 });
  assert.equal(res.body.status, "paid");
});

test("overpayment is forbidden", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);

  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 30001 })).status, 422);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 20000 });
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...paypal, amount: 10001 })).status, 422);
  const order = (await call("GET", `/orders/${orderId}`, buyerToken)).body;
  assert.equal(order.paid_amount, 20000);
  assert.equal(order.payments.length, 1);

  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  // полностью оплаченный заказ больше платить нельзя
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 1 })).status, 409);
});

test("invalid part amounts are rejected", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);
  for (const amount of [0, -5, 10.5, "100"]) {
    assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount })).status, 400);
  }
  assert.equal((await call("GET", `/orders/${orderId}`, buyerToken)).body.paid_amount, 0);
});

test("declined part payment is not counted", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  const declined = await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4000000000000002", amount: 20000 });
  assert.equal(declined.status, 402);
  const order = (await call("GET", `/orders/${orderId}`, buyerToken)).body;
  assert.equal(order.paid_amount, 10000);
  assert.equal(order.status, "new");
  // остаток можно доплатить другим способом
  assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, paypal)).body.status, "paid");
});

test("part payments are made in the order currency and respect the discount", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "U", 60000, 10, "USD"); // 600 USD, скидка 10% -> 540
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 1 });
  const order = (await call("POST", "/orders", buyerToken, deliveryTo)).body;
  assert.equal(order.total, 54000);
  const res = await call("POST", `/orders/${order.id}/pay`, buyerToken, { ...card, amount: 50000 });
  assert.equal(res.body.payments[0].currency, "USD");
  assert.equal((await call("POST", `/orders/${order.id}/pay`, buyerToken, { ...card, amount: 4001 })).status, 422);
  assert.equal((await call("POST", `/orders/${order.id}/pay`, buyerToken, { ...card, amount: 4000 })).body.status, "paid");
});

test("only the owner pays, and the minimum order total still applies", async () => {
  const adminToken = await admin();
  const owner = await buyer(1);
  const other = await buyer(2);
  const { orderId } = await order30000(adminToken, owner);
  assert.equal((await call("POST", `/orders/${orderId}/pay`, other, { ...card, amount: 100 })).status, 404);

  const small = await newOrder(adminToken, owner, 5000, 1, 10);
  assert.equal((await call("POST", `/orders/${small.orderId}/pay`, owner, { ...card, amount: 100 })).status, 422);
});

test("cancelling a partly paid order refunds every successful payment", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { cardNumber: "4000000000000002", amount: 5000 }); // отказ
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...paypal, amount: 7000 });

  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.deepEqual(
    res.body.refunds.map((r: any) => [r.amount, r.method, r.currency, r.reason]),
    [[10000, "card", "RUB", "передумал"], [7000, "paypal", "RUB", "передумал"]]
  );
  assert.deepEqual(res.body.payments.map((p: any) => p.status), ["refunded", "refunded"]);
  assert.equal(res.body.paid_amount, 0);
  assert.equal(await stockOf(productId), 10);
});

test("cancelling a fully paid multi-payment order refunds all of them", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 20000 });
  await call("POST", `/orders/${orderId}/pay`, buyerToken, paypal);
  const res = await call("POST", `/orders/${orderId}/cancel`, adminToken, { reason: "r" });
  assert.deepEqual(res.body.refunds.map((r: any) => [r.amount, r.method]), [[20000, "card"], [10000, "paypal"]]);
  const payments = await call("GET", "/payments", adminToken);
  assert.deepEqual(payments.body.map((p: any) => [p.amount, p.refunded]), [[20000, true], [10000, true]]);
});

test("if one refund fails, nothing is cancelled", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { method: "paypal", paypalEmail: "norefund@pay.test" });

  assert.equal((await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "r" })).status, 502);
  const order = (await call("GET", `/orders/${orderId}`, buyerToken)).body;
  assert.equal(order.status, "paid");
  assert.deepEqual(order.refunds, []);
  assert.deepEqual(order.payments.map((p: any) => p.status), ["succeeded", "succeeded"]);
  assert.equal(await stockOf(productId), 8);
  assert.equal((await call("GET", "/notifications", buyerToken)).body.length, 0);
});

test("support sees every part payment", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support");
  const buyerToken = await buyer();
  const { orderId } = await order30000(adminToken, buyerToken);
  await call("POST", `/orders/${orderId}/pay`, buyerToken, { ...card, amount: 10000 });
  await call("POST", `/orders/${orderId}/pay`, buyerToken, paypal);
  const payments = await call("GET", "/payments", support);
  assert.deepEqual(payments.body.map((p: any) => [p.order_id, p.amount, p.method, p.refunded]), [
    [orderId, 10000, "card", false],
    [orderId, 20000, "paypal", false],
  ]);
});

// ---------- regions ----------

// Заказ на 200 руб с доставкой в указанный регион.
async function orderIn(adminToken: string, buyerToken: string, region: string) {
  const productId = await addProduct(adminToken, "R", 20000, 100);
  await call("PUT", `/cart/items/${productId}`, buyerToken, { quantity: 1 });
  const res = await call("POST", "/orders", buyerToken, { address: { region, city: "Город", street: "Улица, 1" } });
  assert.equal(res.status, 201);
  return { orderId: res.body.id as number, productId };
}

test("admin assigns a region to a user", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const other = await call("POST", "/register", undefined, { email: "x@shop.test", password: "secret123" });

  assert.equal(other.body.region ?? null, null);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, buyerToken, { region: "Казань" })).status, 403);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, adminToken, {})).status, 400);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, adminToken, { region: "  " })).status, 400);
  assert.equal((await call("PATCH", `/users/${other.body.id}`, adminToken, { region: 5 })).status, 400);
  const res = await call("PATCH", `/users/${other.body.id}`, adminToken, { region: " Казань " });
  assert.equal(res.body.region, "Казань");
  assert.equal(res.body.role, "buyer"); // роль не изменилась
});

test("checkout needs a delivery address; the order region comes from it", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const id = await addProduct(adminToken, "A", 20000, 10);
  await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: 1 });

  const bad = [
    undefined,
    {},
    { address: "Москва" },
    { address: { city: "Казань", street: "Баумана, 1" } },
    { address: { region: "Татарстан", city: "", street: "Баумана, 1" } },
    { address: { region: "Татарстан", city: "Казань" } },
  ];
  for (const body of bad) {
    assert.equal((await call("POST", "/orders", buyerToken, body)).status, 400);
  }
  assert.equal(await stockOf(id), 10); // ничего не списано
  assert.equal((await call("GET", "/cart", buyerToken)).body.items.length, 1);

  const ok = await call("POST", "/orders", buyerToken, {
    address: { region: " Татарстан ", city: "Казань", street: "Баумана, 1" },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.delivery_region, "Татарстан");
  assert.deepEqual(ok.body.delivery_address, { region: "Татарстан", city: "Казань", street: "Баумана, 1" });
});

test("manager sees only orders of own region", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager", "Татарстан");
  const owner = await buyer(1);
  const moscow = await orderIn(adminToken, owner, "Москва");
  const kazan = await orderIn(adminToken, owner, "Татарстан");

  assert.deepEqual((await call("GET", "/orders", manager)).body.map((o: any) => o.id), [kazan.orderId]);
  assert.equal((await call("GET", `/orders/${kazan.orderId}`, manager)).status, 200);
  assert.equal((await call("GET", `/orders/${moscow.orderId}`, manager)).status, 404);
  // покупатель по-прежнему видит все свои заказы, в любых регионах
  assert.deepEqual((await call("GET", "/orders", owner)).body.map((o: any) => o.id), [moscow.orderId, kazan.orderId]);
});

test("admin sees and cancels only orders of own region", async () => {
  const adminToken = await admin(); // регион Москва
  const owner = await buyer(1);
  const moscow = await orderIn(adminToken, owner, "Москва");
  const kazan = await orderIn(adminToken, owner, "Татарстан");

  assert.deepEqual((await call("GET", "/orders", adminToken)).body.map((o: any) => o.id), [moscow.orderId]);
  assert.equal((await call("GET", `/orders/${kazan.orderId}`, adminToken)).status, 404);
  assert.equal((await call("POST", `/orders/${kazan.orderId}/cancel`, adminToken, { reason: "r" })).status, 404);
  assert.equal((await call("POST", `/orders/${kazan.orderId}/start-assembly`, adminToken)).status, 404);
  assert.equal((await call("POST", `/orders/${kazan.orderId}/deliver`, adminToken)).status, 404);
  assert.equal((await call("GET", `/orders/${kazan.orderId}`, owner)).body.status, "new");
  assert.equal(await stockOf(kazan.productId), 99);

  assert.equal((await call("POST", `/orders/${moscow.orderId}/cancel`, adminToken, { reason: "r" })).body.status, "cancelled");
  assert.equal(await stockOf(moscow.productId), 100);
});

test("admin of another region can be appointed and works in that region", async () => {
  const adminToken = await admin();
  const kazanAdmin = await staff(adminToken, "kazan-admin@shop.test", "admin", "Татарстан");
  const owner = await buyer(1);
  const moscow = await orderIn(adminToken, owner, "Москва");
  const kazan = await orderIn(adminToken, owner, "Татарстан");

  assert.deepEqual((await call("GET", "/orders", kazanAdmin)).body.map((o: any) => o.id), [kazan.orderId]);
  assert.equal((await call("POST", `/orders/${moscow.orderId}/cancel`, kazanAdmin, { reason: "r" })).status, 404);
  assert.equal((await call("POST", `/orders/${kazan.orderId}/start-assembly`, kazanAdmin)).status, 200);
});

test("manager of the right region still cannot cancel; of another region sees nothing", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager", "Москва");
  const kazanManager = await staff(adminToken, "kazan-manager@shop.test", "manager", "Татарстан");
  const owner = await buyer(1);
  const { orderId } = await orderIn(adminToken, owner, "Москва");

  assert.equal((await call("POST", `/orders/${orderId}/cancel`, manager, { reason: "r" })).status, 403);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, kazanManager, { reason: "r" })).status, 404);
  assert.equal((await call("GET", `/orders/${orderId}`, owner)).body.status, "new");
});

test("support and admin see payments only of orders of their region", async () => {
  const adminToken = await admin(); // Москва
  const support = await staff(adminToken, "support@shop.test", "support", "Татарстан");
  const owner = await buyer(1);
  const moscow = await orderIn(adminToken, owner, "Москва");
  const kazan = await orderIn(adminToken, owner, "Татарстан");
  await call("POST", `/orders/${moscow.orderId}/pay`, owner, { ...card, amount: 5000 });
  await call("POST", `/orders/${kazan.orderId}/pay`, owner, { ...card, amount: 7000 });
  await call("POST", `/orders/${kazan.orderId}/pay`, owner, paypal);

  const forSupport = await call("GET", "/payments", support);
  assert.deepEqual(forSupport.body.map((p: any) => [p.order_id, p.amount]), [
    [kazan.orderId, 7000],
    [kazan.orderId, 13000],
  ]);
  const forAdmin = await call("GET", "/payments", adminToken);
  assert.deepEqual(forAdmin.body.map((p: any) => [p.order_id, p.amount]), [[moscow.orderId, 5000]]);
});

test("a staff member without a region sees no foreign orders and no payments", async () => {
  const adminToken = await admin();
  const owner = await buyer(1);
  const { orderId } = await orderIn(adminToken, owner, "Москва");
  await call("POST", `/orders/${orderId}/pay`, owner, card);

  const reg = await call("POST", "/register", undefined, { email: "m@shop.test", password: "secret123" });
  await pool.query(`UPDATE users SET role = 'manager' WHERE id = $1`, [reg.body.id]);
  const manager = (await call("POST", "/login", undefined, { email: "m@shop.test", password: "secret123" })).body.token;
  assert.deepEqual((await call("GET", "/orders", manager)).body, []);
  assert.equal((await call("GET", `/orders/${orderId}`, manager)).status, 404);

  const reg2 = await call("POST", "/register", undefined, { email: "s@shop.test", password: "secret123" });
  await pool.query(`UPDATE users SET role = 'support' WHERE id = $1`, [reg2.body.id]);
  const support = (await call("POST", "/login", undefined, { email: "s@shop.test", password: "secret123" })).body.token;
  assert.deepEqual((await call("GET", "/payments", support)).body, []);
});

test("a manager sees own orders even when they are delivered to another region", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager", "Москва");
  const mine = await orderIn(adminToken, manager, "Татарстан");
  assert.deepEqual((await call("GET", "/orders", manager)).body.map((o: any) => o.id), [mine.orderId]);
  assert.equal((await call("POST", `/orders/${mine.orderId}/cancel`, manager, { reason: "r" })).status, 200);
});

test("support sees payments of own region but still cannot see orders of others", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support", "Москва");
  const owner = await buyer(1);
  const { orderId } = await orderIn(adminToken, owner, "Москва");
  await call("POST", `/orders/${orderId}/pay`, owner, card);
  assert.equal((await call("GET", "/payments", support)).body.length, 1);
  assert.equal((await call("GET", `/orders/${orderId}`, support)).status, 404);
  assert.equal((await call("POST", `/orders/${orderId}/cancel`, support, { reason: "r" })).status, 404);
});

// ---------- partial refunds ----------

// Заказ из позиций [{price, qty}] (остаток на складе 10), оплаченный платежами pays (если они заданы).
async function orderOf2(adminToken: string, buyerToken: string, lines: { price: number; qty: number }[], pays: object[] = [card], promoCode?: string) {
  const productIds: number[] = [];
  for (const line of lines) {
    const id = await addProduct(adminToken, "L", line.price, 10);
    await call("PUT", `/cart/items/${id}`, buyerToken, { quantity: line.qty });
    productIds.push(id);
  }
  const created = await call("POST", "/orders", buyerToken, { ...deliveryTo, promoCode });
  assert.equal(created.status, 201);
  const orderId = created.body.id as number;
  for (const pay of pays) {
    assert.equal((await call("POST", `/orders/${orderId}/pay`, buyerToken, pay)).status, 200);
  }
  return { orderId, productIds, total: created.body.total as number };
}

const item = (productId: number, quantity: number) => ({ productId, quantity });

test("manager refunds part of the items without cancelling the order", async () => {
  const adminToken = await admin();
  const manager = await staff(adminToken, "manager@shop.test", "manager");
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }, { price: 5000, qty: 2 }]);
  assert.equal(await stockOf(productIds[0]), 7);

  const res = await call("POST", `/orders/${orderId}/refund`, manager, { items: [item(productIds[0], 1)], reason: "брак" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "paid"); // заказ не отменён
  assert.equal(res.body.refunded_amount, 10000);
  assert.equal(res.body.paid_amount, 30000);
  assert.deepEqual(res.body.refunds.map((r: any) => [r.amount, r.method, r.currency, r.reason]), [[10000, "card", "RUB", "брак"]]);
  assert.deepEqual(res.body.items.map((i: any) => i.returned_quantity), [1, 0]);
  assert.equal(res.body.payments[0].refunded_amount, 10000);
  assert.equal(res.body.payments[0].status, "succeeded"); // платёж возвращён лишь частично
  assert.equal(await stockOf(productIds[0]), 8);
  assert.equal(await stockOf(productIds[1]), 8);
});

test("admin can refund items too, reason is optional", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }]);
  const res = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 2)] });
  assert.equal(res.status, 200);
  assert.equal(res.body.refunded_amount, 20000);
  assert.equal(res.body.refunds[0].reason, null);
});

test("refund amount takes the order discount into account", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  // A: 2 x 10000, B: 2 x 5000 = 30000, SALE20 -> 24000
  const { orderId, productIds, total } = await orderOf2(
    adminToken, buyerToken, [{ price: 10000, qty: 2 }, { price: 5000, qty: 2 }], [card], "SALE20"
  );
  assert.equal(total, 24000);
  const a = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] });
  assert.equal(a.body.refunded_amount, 8000); // 10000 минус 20%
  const b = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[1], 2)] });
  assert.equal(b.body.refunded_amount, 8000 + 8000);
});

test("several refunds never exceed the paid amount and add up exactly", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  // 3 x 5003 = 15009, скидка SALE20 = 3001, итого 12008 - на единицу товара приходится не целое число копеек
  const { orderId, productIds, total } = await orderOf2(adminToken, buyerToken, [{ price: 5003, qty: 3 }], [card], "SALE20");
  assert.equal(total, 12008);
  const amounts: number[] = [];
  for (let i = 0; i < 3; i++) {
    const res = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] });
    assert.equal(res.status, 200);
    amounts.push(res.body.refunds[i].amount);
  }
  assert.deepEqual(amounts, [4002, 4003, 4003]);
  const order = (await call("GET", `/orders/${orderId}`, adminToken)).body;
  assert.equal(order.refunded_amount, 12008);
  assert.equal(order.paid_amount, 0);

  // всё уже возвращено - больше возвращать нечего
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] })).status, 422);
  assert.equal((await call("GET", `/orders/${orderId}`, adminToken)).body.refunded_amount, 12008);
});

test("cannot return more units than were bought or returned already", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }]);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 4)] })).status, 422);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 2)] })).status, 200);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 2)] })).status, 422);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] })).status, 200);
  assert.equal(await stockOf(productIds[0]), 10);
});

test("the same product listed twice in one request is summed", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }]);
  const res = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1), item(productIds[0], 1)] });
  assert.equal(res.body.refunded_amount, 20000);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1), item(productIds[0], 1)] })).status, 422);
});

test("refund is spread over several payments, newest first", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  // 6 x 50 руб = 300 руб: картой 100 руб, PayPal 200 руб
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 5000, qty: 6 }], [
    { ...card, amount: 10000 },
    { ...paypal, amount: 20000 },
  ]);

  const res = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 5)] }); // 250 руб
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.refunds.map((r: any) => [r.method, r.amount]), [["paypal", 20000], ["card", 5000]]);
  assert.deepEqual(res.body.payments.map((p: any) => [p.refunded_amount, p.status]), [[5000, "succeeded"], [20000, "refunded"]]);
  assert.equal(res.body.paid_amount, 5000);
  assert.equal(await stockOf(productIds[0]), 9);

  // следующий возврат добирает остаток по карте
  const last = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] });
  assert.deepEqual(last.body.refunds.map((r: any) => [r.method, r.amount]), [["paypal", 20000], ["card", 5000], ["card", 5000]]);
  assert.deepEqual(last.body.payments.map((p: any) => p.status), ["refunded", "refunded"]);
  assert.equal(last.body.paid_amount, 0);
});

test("cancelling after a partial refund returns only the rest, in money and in stock", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 5000, qty: 6 }], [
    { ...card, amount: 10000 },
    { ...paypal, amount: 20000 },
  ]);
  await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 4)] }); // 200 руб -> PayPal
  assert.equal(await stockOf(productIds[0]), 8);

  const res = await call("POST", `/orders/${orderId}/cancel`, buyerToken, { reason: "передумал" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  assert.equal(res.body.refunded_amount, 30000); // всего возвращено ровно оплаченное
  assert.equal(res.body.paid_amount, 0);
  assert.deepEqual(res.body.refunds.map((r: any) => [r.method, r.amount]), [["paypal", 20000], ["card", 10000]]);
  assert.equal(await stockOf(productIds[0]), 10); // 4 вернулись при возврате, ещё 2 при отмене
});

test("only manager or admin of the order region can refund items", async () => {
  const adminToken = await admin(); // Москва
  const manager = await staff(adminToken, "manager@shop.test", "manager", "Москва");
  const otherManager = await staff(adminToken, "kazan-manager@shop.test", "manager", "Татарстан");
  const support = await staff(adminToken, "support@shop.test", "support", "Москва");
  const kazanAdmin = await staff(adminToken, "kazan-admin@shop.test", "admin", "Татарстан");
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }]);
  const body = { items: [item(productIds[0], 1)] };

  assert.equal((await call("POST", `/orders/${orderId}/refund`, undefined, body)).status, 401);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, buyerToken, body)).status, 403); // владелец-покупатель
  assert.equal((await call("POST", `/orders/${orderId}/refund`, support, body)).status, 404); // поддержка заказ не видит
  assert.equal((await call("POST", `/orders/${orderId}/refund`, otherManager, body)).status, 404);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, kazanAdmin, body)).status, 404);
  const other = await buyer(2);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, other, body)).status, 404);
  assert.equal(await stockOf(productIds[0]), 7);

  assert.equal((await call("POST", `/orders/${orderId}/refund`, manager, body)).status, 200);
});

test("support cannot refund even its own order", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support", "Москва");
  const { orderId, productIds } = await orderOf2(adminToken, support, [{ price: 10000, qty: 2 }]);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, support, { items: [item(productIds[0], 1)] })).status, 403);
});

test("only paid or delivered orders can be refunded", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();

  const unpaid = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }], []);
  assert.equal((await call("POST", `/orders/${unpaid.orderId}/refund`, adminToken, { items: [item(unpaid.productIds[0], 1)] })).status, 409);

  const partly = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }], [{ ...card, amount: 5000 }]);
  assert.equal((await call("POST", `/orders/${partly.orderId}/refund`, adminToken, { items: [item(partly.productIds[0], 1)] })).status, 409);

  const cancelled = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }]);
  await call("POST", `/orders/${cancelled.orderId}/cancel`, buyerToken, { reason: "r" });
  assert.equal((await call("POST", `/orders/${cancelled.orderId}/refund`, adminToken, { items: [item(cancelled.productIds[0], 1)] })).status, 409);

  const delivered = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }]);
  await call("POST", `/orders/${delivered.orderId}/deliver`, adminToken);
  const res = await call("POST", `/orders/${delivered.orderId}/refund`, adminToken, { items: [item(delivered.productIds[0], 1)] });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "delivered");
  assert.equal(await stockOf(delivered.productIds[0]), 9);
});

test("refund works after the assembly has started", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }]);
  await call("POST", `/orders/${orderId}/start-assembly`, adminToken);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] })).status, 200);
});

test("invalid refund requests change nothing", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 2 }, { price: 5000, qty: 2 }]);
  const stockBefore = await stockOf(productIds[0]);

  const bad: unknown[] = [
    undefined,
    {},
    { items: [] },
    { items: "x" },
    { items: [{ productId: productIds[0] }] },
    { items: [item(productIds[0], 0)] },
    { items: [item(productIds[0], 1.5)] },
    { items: [item(9999, 1)] },
    { items: [item(productIds[0], 1)], reason: 5 },
    { items: [item(productIds[0], 1)], reason: "x".repeat(501) },
    { items: [item(productIds[0], 1), item(productIds[1], 3)] }, // вторая позиция превышает купленное
  ];
  for (const body of bad) {
    const status = (await call("POST", `/orders/${orderId}/refund`, adminToken, body)).status;
    assert.ok(status === 400 || status === 422, `status ${status} for ${JSON.stringify(body)}`);
  }
  assert.equal((await call("POST", "/orders/9999/refund", adminToken, { items: [item(1, 1)] })).status, 404);
  assert.equal((await call("POST", "/orders/abc/refund", adminToken, { items: [item(1, 1)] })).status, 404);

  const order = (await call("GET", `/orders/${orderId}`, adminToken)).body;
  assert.equal(order.refunded_amount, 0);
  assert.deepEqual(order.refunds, []);
  assert.deepEqual(order.items.map((i: any) => i.returned_quantity), [0, 0]);
  assert.equal(await stockOf(productIds[0]), stockBefore);
});

test("if the gateway refuses a refund, nothing changes", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  // последний платёж PayPal "norefund@" - возврат по нему шлюз не принимает
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 5000, qty: 6 }], [
    { ...card, amount: 10000 },
    { method: "paypal", paypalEmail: "norefund@pay.test", amount: 20000 },
  ]);
  assert.equal((await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] })).status, 502);
  const order = (await call("GET", `/orders/${orderId}`, adminToken)).body;
  assert.equal(order.refunded_amount, 0);
  assert.deepEqual(order.refunds, []);
  assert.equal(order.items[0].returned_quantity, 0);
  assert.equal(await stockOf(productIds[0]), 4);
});

test("a refund that spans payments is atomic: a later gateway refusal rolls back the earlier part", async () => {
  const adminToken = await admin();
  const buyerToken = await buyer();
  // сначала PayPal ("норефанд" - будет отказ), потом карта: возврат на 150 руб пойдёт сначала на карту (последний платёж), затем на PayPal
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 5000, qty: 6 }], [
    { method: "paypal", paypalEmail: "norefund@pay.test", amount: 20000 },
    { ...card, amount: 10000 },
  ]);
  const res = await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 3)] });
  assert.equal(res.status, 502);
  const order = (await call("GET", `/orders/${orderId}`, adminToken)).body;
  assert.equal(order.refunded_amount, 0);
  assert.deepEqual(order.payments.map((p: any) => p.refunded_amount), [0, 0]);
  assert.deepEqual(order.refunds, []);
  assert.equal(await stockOf(productIds[0]), 4);
});

test("support sees how much of each payment was refunded", async () => {
  const adminToken = await admin();
  const support = await staff(adminToken, "support@shop.test", "support");
  const buyerToken = await buyer();
  const { orderId, productIds } = await orderOf2(adminToken, buyerToken, [{ price: 10000, qty: 3 }]);
  await call("POST", `/orders/${orderId}/refund`, adminToken, { items: [item(productIds[0], 1)] });
  const payments = (await call("GET", "/payments", support)).body;
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount, 30000);
  assert.equal(payments[0].refunded_amount, 10000);
  assert.equal(payments[0].refunded, false);
});
