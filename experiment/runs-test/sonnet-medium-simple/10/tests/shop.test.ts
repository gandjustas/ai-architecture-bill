import { beforeAll, beforeEach, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp, initDb, pool } from "../src/app";

process.env.ADMIN_EMAIL = "admin@shop.test";

const app = createApp();
type Auth = { Authorization: string };

// адрес доставки в Москву и регион по умолчанию у всех пользователей тестов
const delivery = { address: { region: "Москва", line: "ул. Ленина, 1" } };

async function login(email: string, region = "Москва"): Promise<Auth> {
  await request(app).post("/register").send({ email, password: "secret123", region });
  const r = await request(app).post("/login").send({ email, password: "secret123" });
  return { Authorization: "Bearer " + r.body.token };
}

let admin: Auth;
let alice: Auth;
let bob: Auth;
let productId: number;

const stockOf = async () => (await pool.query("SELECT stock FROM products WHERE id=$1", [productId])).rows[0].stock;

async function makeOrder(headers: Auth, quantity: number) {
  await request(app).put(`/cart/items/${productId}`).set(headers).send({ quantity });
  return request(app).post("/orders").set(headers).send(delivery);
}

beforeAll(initDb);
afterAll(() => pool.end());

beforeEach(async () => {
  await pool.query("TRUNCATE refunds, payments, notifications, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE");
  admin = await login("admin@shop.test");
  alice = await login("alice@test.com");
  bob = await login("bob@test.com");
  const p = await request(app).post("/products").set(admin).send({ name: "Чайник", price: 150050, stock: 10 });
  productId = p.body.id;
});

describe("пользователи", () => {
  it("регистрирует с ролями и не даёт дубликат", async () => {
    const r = await request(app).post("/register").send({ email: "alice@test.com", password: "secret123" });
    expect(r.status).toBe(409);
    const roles = (await pool.query("SELECT role FROM users ORDER BY id")).rows.map((u) => u.role);
    expect(roles).toEqual(["admin", "customer", "customer"]);
  });

  it("отклоняет неверный пароль и запросы без токена", async () => {
    expect((await request(app).post("/login").send({ email: "alice@test.com", password: "wrong" })).status).toBe(401);
    expect((await request(app).get("/cart")).status).toBe(401);
  });
});

describe("каталог", () => {
  it("создаёт товар только администратор, все видят каталог", async () => {
    expect((await request(app).post("/products").set(alice).send({ name: "X", price: 1, stock: 1 })).status).toBe(403);
    expect((await request(app).post("/products").set(admin).send({ name: "X", price: 1.5, stock: 1 })).status).toBe(400);
    const list = await request(app).get("/products");
    expect(list.body).toHaveLength(1);
    expect(list.body[0].price).toBe(150050);
  });
});

describe("корзина и заказ", () => {
  it("считает корзину в копейках", async () => {
    await request(app).put(`/cart/items/${productId}`).set(alice).send({ quantity: 2 });
    const r = await request(app).get("/cart").set(alice);
    expect(r.body.total).toBe(300100);
  });

  it("оформляет заказ, списывает остаток и очищает корзину", async () => {
    const r = await makeOrder(alice, 3);
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("new");
    expect(r.body.total).toBe(450150);
    expect(await stockOf()).toBe(7);
    expect((await request(app).get("/cart").set(alice)).body.items).toHaveLength(0);
  });

  it("не оформляет заказ при нехватке остатка или пустой корзине", async () => {
    expect((await makeOrder(alice, 11)).status).toBe(409);
    expect(await stockOf()).toBe(10);
    await request(app).put(`/cart/items/${productId}`).set(alice).send({ quantity: 0 });
    expect((await request(app).post("/orders").set(alice).send(delivery)).status).toBe(400);
  });
});

describe("скидки", () => {
  async function orderOf(price: number, quantity: number, promoCode?: string, currency = "RUB") {
    const p = (await request(app).post("/products").set(admin).send({ name: "Товар", price, stock: 100, currency })).body;
    await request(app).put(`/cart/items/${p.id}`).set(alice).send({ quantity });
    return request(app).post("/orders").set(alice).send({ ...delivery, promoCode });
  }

  it("заказ больше 5000 руб. получает скидку 10%, ровно 5000 - без скидки", async () => {
    const big = (await orderOf(500001, 1)).body;
    expect(big).toMatchObject({ subtotal: 500001, discount: 50000, total: 450001 });
    const edge = (await orderOf(500000, 1)).body;
    expect(edge).toMatchObject({ discount: 0, total: 500000 });
  });

  it("промокод SALE20 даёт 20%, скидки не складываются", async () => {
    expect((await orderOf(100000, 1, "SALE20")).body).toMatchObject({ discount: 20000, total: 80000 });
    expect((await orderOf(100000, 1, "sale20")).body).toMatchObject({ discount: 20000 });
    // и порог, и промокод: берётся большая скидка (20%), а не 30%
    expect((await orderOf(1000000, 1, "SALE20")).body).toMatchObject({ discount: 200000, total: 800000 });
    expect((await orderOf(1000000, 1)).body).toMatchObject({ discount: 100000 });
  });

  it("пороговая скидка в USD, неизвестный промокод отклоняется", async () => {
    expect((await orderOf(10001, 1, undefined, "USD")).body).toMatchObject({ discount: 1000, total: 9001 });
    const r = await orderOf(100000, 1, "FAKE");
    expect(r.status).toBe(400);
    expect((await request(app).get("/cart").set(alice)).body.items).toHaveLength(1);
  });

  it("платёж, возврат и минимум считаются от суммы после скидки", async () => {
    // 100 руб. со скидкой 20% = 80 руб. < 100 руб. - оплатить нельзя
    const small = (await orderOf(10000, 1, "SALE20")).body;
    expect(small.total).toBe(8000);
    expect((await request(app).post(`/orders/${small.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" })).status).toBe(400);

    const o = (await orderOf(60000, 1, "SALE20")).body;
    expect(o.total).toBe(48000);
    expect((await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" })).status).toBe(200);
    await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "x" });
    expect((await pool.query("SELECT amount FROM refunds")).rows[0].amount).toBe(48000);
  });
});

describe("валюты", () => {
  it("цена имеет валюту, смешивать валюты в корзине и заказе нельзя", async () => {
    const usd = (await request(app).post("/products").set(admin).send({ name: "Mug", price: 999, stock: 5, currency: "USD" })).body;
    expect(usd.currency).toBe("USD");
    expect((await request(app).post("/products").set(admin).send({ name: "X", price: 1, stock: 1, currency: "GBP" })).status).toBe(400);
    expect((await request(app).get("/products")).body[0].currency).toBe("RUB");

    await request(app).put(`/cart/items/${productId}`).set(alice).send({ quantity: 1 });
    expect((await request(app).put(`/cart/items/${usd.id}`).set(alice).send({ quantity: 1 })).status).toBe(409);

    // валюта товара изменилась после добавления в корзину: заказ всё равно не смешивает валюты
    await request(app).put(`/cart/items/${usd.id}`).set(bob).send({ quantity: 1 });
    await pool.query("INSERT INTO cart_items (user_id, product_id, quantity) SELECT id, $1, 1 FROM users WHERE email = 'bob@test.com'", [productId]);
    expect((await request(app).post("/orders").set(bob).send(delivery)).status).toBe(409);
    expect(await stockOf()).toBe(10);
  });

  it("заказ, платёж и возврат идут в валюте заказа", async () => {
    const usd = (await request(app).post("/products").set(admin).send({ name: "Mug", price: 999, stock: 5, currency: "USD" })).body;
    await request(app).put(`/cart/items/${usd.id}`).set(alice).send({ quantity: 2 });
    expect((await request(app).get("/cart").set(alice)).body.currency).toBe("USD");
    const o = (await request(app).post("/orders").set(alice).send(delivery)).body;
    expect(o.currency).toBe("USD");
    expect(o.total).toBe(1998);
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "paypal", paypalAccount: "a@pp.com" });
    await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" });
    const refund = (await pool.query("SELECT currency, amount, ref FROM refunds")).rows[0];
    expect(refund.currency).toBe("USD");
    expect(refund.amount).toBe(1998);
    expect(refund.ref).toContain("USD");
  });
});

describe("оплата и отмена", () => {
  it("заказ дешевле минимума оплатить нельзя: 100 руб., 2 USD, 2 EUR", async () => {
    const cases = [
      ["RUB", 9999, 400],
      ["RUB", 10000, 200],
      ["USD", 199, 400],
      ["USD", 200, 200],
      ["EUR", 199, 400],
      ["EUR", 200, 200],
    ] as const;
    for (const [currency, price, status] of cases) {
      const p = (await request(app).post("/products").set(admin).send({ name: "Дешёвка", price, stock: 5, currency })).body;
      await request(app).put(`/cart/items/${p.id}`).set(alice).send({ quantity: 1 });
      const o = (await request(app).post("/orders").set(alice).send(delivery)).body;
      const r = await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
      expect(r.status, `${currency} ${price}`).toBe(status);
      if (status === 400) expect((await request(app).get(`/orders/${o.id}`).set(alice)).body.status).toBe("new");
    }
  });

  it("оплачивает заказ картой", async () => {
    const o = (await makeOrder(alice, 1)).body;
    const r = await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("paid");
    expect((await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" })).status).toBe(409);
  });

  it("оплачивает заказ через PayPal, отклонённый аккаунт не оплачивает", async () => {
    const o = (await makeOrder(alice, 1)).body;
    const bad = await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "paypal", paypalAccount: "decline@pp.com" });
    expect(bad.status).toBe(402);
    expect((await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "paypal" })).status).toBe(402);
    expect((await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "cash" })).status).toBe(400);
    const r = await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "paypal", paypalAccount: "alice@pp.com" });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("paid");
    expect(r.body.payments[0].method).toBe("paypal");
  });

  it("отмена оплаченного заказа: возврат тем же провайдером, остатки, уведомление", async () => {
    const card = (await makeOrder(alice, 2)).body;
    await request(app).post(`/orders/${card.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    const pp = (await makeOrder(bob, 3)).body;
    await request(app).post(`/orders/${pp.id}/pay`).set(bob).send({ method: "paypal", paypalAccount: "bob@pp.com" });
    expect(await stockOf()).toBe(5);

    const c1 = await request(app).post(`/orders/${card.id}/cancel`).set(alice).send({ reason: "передумал" });
    expect(c1.status).toBe(200);
    expect(c1.body.status).toBe("cancelled");
    expect((await request(app).post(`/orders/${pp.id}/cancel`).set(bob).send({ reason: "передумал" })).status).toBe(200);
    expect(await stockOf()).toBe(10);

    const refunds = (await pool.query("SELECT order_id, provider, amount, ref FROM refunds ORDER BY order_id")).rows;
    expect(refunds.map((r) => [r.provider, r.amount])).toEqual([["card", 300100], ["paypal", 450150]]);
    expect(refunds[0].ref).toContain("CARD-REFUND");
    expect(refunds[1].ref).toContain("PAYPAL-REFUND");
    const notes = (await pool.query("SELECT user_id FROM notifications ORDER BY id")).rows;
    expect(notes).toHaveLength(2);
    expect((await request(app).post(`/orders/${card.id}/cancel`).set(alice).send({ reason: "передумал" })).status).toBe(409);
  });

  it("неоплаченный заказ отменяется без возврата, но с уведомлением", async () => {
    const o = (await makeOrder(alice, 1)).body;
    await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" });
    expect((await pool.query("SELECT 1 FROM refunds")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(1);
  });

  it("доставленный заказ отменить нельзя; доставка только админом и только оплаченного", async () => {
    const o = (await makeOrder(alice, 2)).body;
    expect((await request(app).post(`/orders/${o.id}/deliver`).set(admin)).status).toBe(409);
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    expect((await request(app).post(`/orders/${o.id}/deliver`).set(alice)).status).toBe(403);
    const d = await request(app).post(`/orders/${o.id}/deliver`).set(admin);
    expect(d.body.status).toBe("delivered");
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" })).status).toBe(409);
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(admin).send({ reason: "передумал" })).status).toBe(409);
    expect(await stockOf()).toBe(8);
    expect((await pool.query("SELECT 1 FROM refunds")).rowCount).toBe(0);
  });

  it("отклонённая карта оставляет заказ неоплаченным", async () => {
    const o = (await makeOrder(alice, 1)).body;
    const r = await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111110000" });
    expect(r.status).toBe(402);
    expect((await request(app).get(`/orders/${o.id}`).set(alice)).body.status).toBe("new");
  });

  it("отмена неоплаченного возвращает остатки", async () => {
    const o = (await makeOrder(alice, 4)).body;
    expect(await stockOf()).toBe(6);
    const c = await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" });
    expect(c.body.status).toBe("cancelled");
    expect(await stockOf()).toBe(10);
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" })).status).toBe(409);
    expect(await stockOf()).toBe(10);
  });
});

describe("роли менеджера и поддержки", () => {
  let manager: Auth;
  let support: Auth;

  beforeEach(async () => {
    // роль хранится в токене, поэтому входим заново после назначения роли
    await login("manager@test.com");
    await login("support@test.com");
    const users = (await pool.query("SELECT id, email FROM users")).rows;
    const id = (email: string) => users.find((u) => u.email === email).id;
    expect((await request(app).put(`/users/${id("manager@test.com")}/role`).set(admin).send({ role: "manager" })).status).toBe(200);
    expect((await request(app).put(`/users/${id("support@test.com")}/role`).set(admin).send({ role: "support" })).status).toBe(200);
    manager = await login("manager@test.com");
    support = await login("support@test.com");
  });

  it("роли назначает только администратор", async () => {
    expect((await request(app).put("/users/2/role").set(alice).send({ role: "admin" })).status).toBe(403);
    expect((await request(app).put("/users/2/role").set(admin).send({ role: "boss" })).status).toBe(400);
  });

  it("менеджер видит все заказы, но не отменяет чужие; поддержка заказов не видит", async () => {
    const o = (await makeOrder(alice, 1)).body;
    await makeOrder(bob, 1);
    expect((await request(app).get("/orders").set(manager)).body).toHaveLength(2);
    expect((await request(app).get(`/orders/${o.id}`).set(manager)).status).toBe(200);
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(manager).send({ reason: "передумал" })).status).toBe(403);
    expect((await request(app).get("/orders").set(support)).body).toHaveLength(0);
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(support).send({ reason: "передумал" })).status).toBe(404);
    expect((await request(app).get("/orders").set(alice)).body).toHaveLength(1);
  });

  it("администратор отменяет любой заказ, в том числе оплаченный, с возвратом", async () => {
    const o = (await makeOrder(alice, 2)).body;
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(admin).send({ reason: "передумал" });
    expect(r.body.status).toBe("cancelled");
    expect(await stockOf()).toBe(10);
    expect((await pool.query("SELECT 1 FROM refunds")).rowCount).toBe(1);
  });

  it("поддержка видит платежи, но не может сделать возврат", async () => {
    const o = (await makeOrder(alice, 1)).body;
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    const list = await request(app).get("/payments").set(support);
    expect(list.status).toBe(200);
    expect(list.body[0]).toMatchObject({ order_id: o.id, method: "card", amount: 150050, currency: "RUB", refunded: false });
    expect((await request(app).get("/payments").set(alice)).status).toBe(403);
    expect((await request(app).get("/payments").set(manager)).status).toBe(403);

    expect((await request(app).post(`/orders/${o.id}/cancel`).set(support).send({ reason: "передумал" })).status).toBe(404);
    expect((await pool.query("SELECT 1 FROM refunds")).rowCount).toBe(0);
    expect((await request(app).get("/payments").set(admin)).body[0].order_status).toBe("paid");
  });
});

describe("сборка и отмена с причиной", () => {
  it("отмена требует причину; причина попадает в возврат и уведомление", async () => {
    const o = (await makeOrder(alice, 2)).body;
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(alice)).status).toBe(400);
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "  " })).status).toBe(400);
    const r = await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "нашёл дешевле" });
    expect(r.body.cancel_reason).toBe("нашёл дешевле");
    expect((await pool.query("SELECT reason FROM refunds")).rows[0].reason).toBe("нашёл дешевле");
    expect((await pool.query("SELECT message FROM notifications")).rows[0].message).toContain("нашёл дешевле");
  });

  it("после начала сборки нельзя отменить ни оплаченный, ни неоплаченный заказ", async () => {
    const paid = (await makeOrder(alice, 1)).body;
    await request(app).post(`/orders/${paid.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    const unpaid = (await makeOrder(bob, 2)).body;

    expect((await request(app).post(`/orders/${paid.id}/start-assembly`).set(alice)).status).toBe(403);
    for (const o of [paid, unpaid]) {
      const r = await request(app).post(`/orders/${o.id}/start-assembly`).set(admin);
      expect(r.body.assembly_started).toBe(true);
      expect((await request(app).post(`/orders/${o.id}/start-assembly`).set(admin)).status).toBe(409);
    }
    expect((await request(app).post(`/orders/${paid.id}/cancel`).set(alice).send({ reason: "x" })).status).toBe(409);
    expect((await request(app).post(`/orders/${unpaid.id}/cancel`).set(bob).send({ reason: "x" })).status).toBe(409);
    expect((await request(app).post(`/orders/${unpaid.id}/cancel`).set(admin).send({ reason: "x" })).status).toBe(409);
    expect(await stockOf()).toBe(7);
    expect((await pool.query("SELECT 1 FROM refunds")).rowCount).toBe(0);
  });

  it("до начала сборки оплаченный заказ отменяется", async () => {
    const o = (await makeOrder(alice, 1)).body;
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ cardNumber: "4111111111111111" });
    expect((await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "x" })).status).toBe(200);
  });
});

describe("оплата частями", () => {
  const card = { method: "card", cardNumber: "4111111111111111" };
  const pp = { method: "paypal", paypalAccount: "a@pp.com" };
  const pay = (id: number, body: object, who = alice) => request(app).post(`/orders/${id}/pay`).set(who).send(body);

  it("заказ оплачивается несколькими платежами разными способами", async () => {
    const o = (await makeOrder(alice, 2)).body; // 300100
    const r1 = await pay(o.id, { ...card, amount: 100000 });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ status: "new", paid_amount: 100000 });
    const r2 = await pay(o.id, { ...pp, amount: 100000 });
    expect(r2.body).toMatchObject({ status: "new", paid_amount: 200000 });
    const r3 = await pay(o.id, pp); // без amount - весь остаток
    expect(r3.body).toMatchObject({ status: "paid", paid_amount: 300100 });
    expect(r3.body.payments.map((p: any) => [p.method, p.amount])).toEqual([["card", 100000], ["paypal", 100000], ["paypal", 100100]]);
    expect((await pay(o.id, card)).status).toBe(409);
  });

  it("переплата запрещена, неуспешный платёж не учитывается", async () => {
    const o = (await makeOrder(alice, 1)).body; // 150050
    expect((await pay(o.id, { ...card, amount: 150051 })).status).toBe(400);
    expect((await pay(o.id, { ...card, amount: 0 })).status).toBe(400);
    expect((await pay(o.id, { ...card, amount: 1.5 })).status).toBe(400);
    expect((await pay(o.id, { method: "card", cardNumber: "4111111111110000", amount: 50000 })).status).toBe(402);
    await pay(o.id, { ...card, amount: 100000 });
    expect((await pay(o.id, { ...pp, amount: 50051 })).status).toBe(400);
    const r = await pay(o.id, { ...pp, amount: 50050 });
    expect(r.body).toMatchObject({ status: "paid", paid_amount: 150050 });
    expect((await pool.query("SELECT 1 FROM payments")).rowCount).toBe(2);
  });

  it("при отмене возвращаются все успешные платежи тем же способом", async () => {
    const o = (await makeOrder(alice, 2)).body;
    await pay(o.id, { ...card, amount: 200000 });
    await pay(o.id, { ...pp, amount: 50000 }); // заказ ещё не оплачен полностью
    const c = await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" });
    expect(c.body.status).toBe("cancelled");
    expect(await stockOf()).toBe(10);
    const refunds = (await pool.query("SELECT provider, amount, ref FROM refunds ORDER BY id")).rows;
    expect(refunds.map((r) => [r.provider, r.amount])).toEqual([["card", 200000], ["paypal", 50000]]);
    expect(refunds[0].ref).toContain("CARD-REFUND");
    expect(refunds[1].ref).toContain("PAYPAL-REFUND");
    expect((await pool.query("SELECT message FROM notifications")).rows[0].message).toContain("250000");
    const list = await request(app).get("/payments").set(admin);
    expect(list.body.map((p: any) => p.refunded)).toEqual([true, true]);
  });
});

describe("регионы", () => {
  let managerMsk: Auth;
  let managerKzn: Auth;
  let supportMsk: Auth;
  let supportKzn: Auth;
  let adminKzn: Auth;
  const kazan = { address: { region: "Казань", line: "ул. Баумана, 5" } };

  async function setRole(email: string, role: string, region: string) {
    await login(email, region);
    const id = (await pool.query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
    await request(app).put(`/users/${id}/role`).set(admin).send({ role });
    return login(email, region);
  }

  beforeEach(async () => {
    managerMsk = await setRole("m1@test.com", "manager", "Москва");
    managerKzn = await setRole("m2@test.com", "manager", "Казань");
    supportMsk = await setRole("s1@test.com", "support", "Москва");
    supportKzn = await setRole("s2@test.com", "support", "Казань");
    adminKzn = await setRole("a2@test.com", "admin", "Казань");
  });

  const orderTo = async (who: Auth, address: object) => {
    await request(app).put(`/cart/items/${productId}`).set(who).send({ quantity: 1 });
    return (await request(app).post("/orders").set(who).send(address)).body;
  };

  it("адрес доставки обязателен, регион заказа берётся из него", async () => {
    await request(app).put(`/cart/items/${productId}`).set(alice).send({ quantity: 1 });
    expect((await request(app).post("/orders").set(alice)).status).toBe(400);
    expect((await request(app).post("/orders").set(alice).send({ address: { line: "ул. Ленина, 1" } })).status).toBe(400);
    const o = (await request(app).post("/orders").set(alice).send(kazan)).body;
    expect(o).toMatchObject({ delivery_region: "Казань", delivery_address: "ул. Баумана, 5" });
  });

  it("менеджер и администратор видят только заказы своего региона", async () => {
    const msk = await orderTo(alice, delivery);
    const kzn = await orderTo(bob, kazan);
    const ids = async (who: Auth) => (await request(app).get("/orders").set(who)).body.map((o: any) => o.id);
    expect(await ids(managerMsk)).toEqual([msk.id]);
    expect(await ids(managerKzn)).toEqual([kzn.id]);
    expect(await ids(admin)).toEqual([msk.id]);
    expect(await ids(adminKzn)).toEqual([kzn.id]);
    expect(await ids(alice)).toEqual([msk.id]);
    expect((await request(app).get(`/orders/${kzn.id}`).set(managerMsk)).status).toBe(404);
    expect((await request(app).get(`/orders/${kzn.id}`).set(admin)).status).toBe(404);
    expect((await request(app).get(`/orders/${kzn.id}`).set(managerKzn)).status).toBe(200);
  });

  it("администратор отменяет только заказы своего региона", async () => {
    const kzn = await orderTo(bob, kazan);
    const cancel = (who: Auth) => request(app).post(`/orders/${kzn.id}/cancel`).set(who).send({ reason: "x" });
    expect((await cancel(admin)).status).toBe(404);
    expect((await cancel(managerKzn)).status).toBe(403);
    expect((await cancel(managerMsk)).status).toBe(404);
    expect((await cancel(adminKzn)).status).toBe(200);
    expect(await stockOf()).toBe(10);
  });

  it("поддержка видит платежи только своего региона", async () => {
    const msk = await orderTo(alice, delivery);
    const kzn = await orderTo(bob, kazan);
    for (const [o, who] of [[msk, alice], [kzn, bob]] as const) {
      await request(app).post(`/orders/${o.id}/pay`).set(who).send({ cardNumber: "4111111111111111" });
    }
    const orderIds = async (who: Auth) => (await request(app).get("/payments").set(who)).body.map((p: any) => p.order_id);
    expect(await orderIds(supportMsk)).toEqual([msk.id]);
    expect(await orderIds(supportKzn)).toEqual([kzn.id]);
  });

  it("регион пользователя меняет администратор", async () => {
    const id = (await pool.query("SELECT id FROM users WHERE email = 'm1@test.com'")).rows[0].id;
    expect((await request(app).put(`/users/${id}/region`).set(managerMsk).send({ region: "Казань" })).status).toBe(403);
    const r = await request(app).put(`/users/${id}/region`).set(admin).send({ region: "Казань" });
    expect(r.body.region).toBe("Казань");
    expect((await request(app).put(`/users/${id}/region`).set(admin).send({})).status).toBe(400);
  });
});

describe("частичный возврат", () => {
  let manager: Auth;
  let managerKzn: Auth;
  let p2: number;

  async function staff(email: string, role: string, region: string) {
    await login(email, region);
    const id = (await pool.query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
    await request(app).put(`/users/${id}/role`).set(admin).send({ role });
    return login(email, region);
  }
  const stock = async (id: number) => (await pool.query("SELECT stock FROM products WHERE id = $1", [id])).rows[0].stock;
  const refund = (id: number, items: object[], who: Auth = manager) => request(app).post(`/orders/${id}/refund`).set(who).send({ items });

  // заказ: 2 x 150050 + 1 x 300000 = 600100, скидка 10% (60010), итого 540090; оплачен двумя платежами
  async function paidOrder() {
    await request(app).put(`/cart/items/${productId}`).set(alice).send({ quantity: 2 });
    await request(app).put(`/cart/items/${p2}`).set(alice).send({ quantity: 1 });
    const o = (await request(app).post("/orders").set(alice).send(delivery)).body;
    expect(o).toMatchObject({ subtotal: 600100, total: 540090 });
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "card", cardNumber: "4111111111111111", amount: 300000 });
    await request(app).post(`/orders/${o.id}/pay`).set(alice).send({ method: "paypal", paypalAccount: "a@pp.com" });
    return o;
  }

  beforeEach(async () => {
    p2 = (await request(app).post("/products").set(admin).send({ name: "Лампа", price: 300000, stock: 10 })).body.id;
    manager = await staff("mgr@test.com", "manager", "Москва");
    managerKzn = await staff("mgr2@test.com", "manager", "Казань");
  });

  it("возврат считается по позициям с учётом скидки, остатки возвращаются, возвратов может быть несколько", async () => {
    const o = await paidOrder();
    expect(await stock(productId)).toBe(8);

    const first = Math.floor((150050 * 540090) / 600100); // одна единица первого товара
    const r1 = await refund(o.id, [{ productId, quantity: 1 }]);
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ refund_amount: first, refunded_amount: first, status: "paid" });
    expect(await stock(productId)).toBe(9);

    const second = Math.floor((300000 * 540090) / 600100);
    const r2 = await refund(o.id, [{ productId: p2, quantity: 1 }]);
    expect(r2.body.refund_amount).toBe(second);
    expect(await stock(p2)).toBe(10);

    // последний возврат забирает остаток целиком: сумма всех возвратов равна оплаченному
    const r3 = await refund(o.id, [{ productId, quantity: 1 }]);
    expect(r3.body.refunded_amount).toBe(540090);
    expect(r3.body.refund_amount).toBe(540090 - first - second);
    expect(await stock(productId)).toBe(10);
    expect((await refund(o.id, [{ productId, quantity: 1 }])).status).toBe(409);
  });

  it("возврат распределяется по платежам и идёт тем же провайдером", async () => {
    const o = await paidOrder(); // карта 300000, PayPal 240090
    await refund(o.id, [{ productId: p2, quantity: 1 }]); // целиком с карты
    await refund(o.id, [{ productId, quantity: 2 }]); // остальное: хвост карты + PayPal
    const rows = (await pool.query("SELECT provider, amount FROM refunds ORDER BY id")).rows;
    const byProvider = (name: string) => rows.filter((r) => r.provider === name).reduce((s, r) => s + r.amount, 0);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(540090);
    expect(byProvider("card")).toBe(300000);
    expect(byProvider("paypal")).toBe(240090);
    expect(rows.length).toBe(3);
  });

  it("лишнее и чужое вернуть нельзя, права и регион проверяются", async () => {
    const o = await paidOrder();
    expect((await refund(o.id, [{ productId, quantity: 3 }])).status).toBe(409);
    expect((await refund(o.id, [{ productId: 999, quantity: 1 }])).status).toBe(400);
    expect((await refund(o.id, [{ productId, quantity: 0 }])).status).toBe(400);
    expect((await refund(o.id, [])).status).toBe(400);
    expect((await refund(o.id, [{ productId, quantity: 1 }, { productId, quantity: 1 }])).status).toBe(400);
    expect((await refund(o.id, [{ productId, quantity: 1 }], alice)).status).toBe(403);
    expect((await refund(o.id, [{ productId, quantity: 1 }], managerKzn)).status).toBe(404);
    expect((await refund(o.id, [{ productId, quantity: 1 }], admin)).status).toBe(200);
    expect(await stock(productId)).toBe(9);
  });

  it("неоплаченный заказ не возвращается; отмена после частичного возврата возвращает только остаток", async () => {
    await request(app).put(`/cart/items/${p2}`).set(alice).send({ quantity: 1 });
    const unpaid = (await request(app).post("/orders").set(alice).send(delivery)).body;
    expect((await refund(unpaid.id, [{ productId: p2, quantity: 1 }])).status).toBe(409);

    const o = await paidOrder();
    const first = Math.floor((150050 * 540090) / 600100);
    await refund(o.id, [{ productId, quantity: 1 }]);
    const c = await request(app).post(`/orders/${o.id}/cancel`).set(alice).send({ reason: "передумал" });
    expect(c.body).toMatchObject({ status: "cancelled", refunded_amount: 540090 });
    expect((await pool.query("SELECT SUM(amount)::int AS s FROM refunds WHERE order_id = $1", [o.id])).rows[0].s).toBe(540090);
    expect(first).toBeLessThan(540090);
    expect(await stock(productId)).toBe(10);
    expect(await stock(p2)).toBe(9); // один товар всё ещё в неоплаченном заказе
  });
});

describe("видимость заказов", () => {
  it("покупатель видит свои, администратор все", async () => {
    const a = (await makeOrder(alice, 1)).body;
    await makeOrder(bob, 1);
    expect((await request(app).get("/orders").set(alice)).body).toHaveLength(1);
    expect((await request(app).get("/orders").set(admin)).body).toHaveLength(2);
    expect((await request(app).get(`/orders/${a.id}`).set(bob)).status).toBe(404);
    expect((await request(app).get(`/orders/${a.id}`).set(admin)).status).toBe(200);
    expect((await request(app).post(`/orders/${a.id}/cancel`).set(bob).send({ reason: "передумал" })).status).toBe(404);
  });
});
