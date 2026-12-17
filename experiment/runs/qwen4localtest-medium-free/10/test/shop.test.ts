import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { migrate, truncateAll } from "../src/schema";
import { pool } from "../src/db";
import { cappedDiscountCents, calculateDiscount } from "../src/pricing";

const app = createApp();

// стандартный адрес доставки (регион MSK) для чекаутов в тестах
const SHIP_ADDRESS = { region: "MSK", city: "Moscow", street: "Tverskaya 1" };
const SHIP = { shipping_address: SHIP_ADDRESS };

let counter = 0;
function unique(prefix: string) {
  counter += 1;
  return `${prefix}-${counter}-${Date.now()}`;
}

interface Session {
  token: string;
  userId: number;
  email: string;
  role: string;
}

async function register(email: string, password = "secret123", adminSecret?: string, region?: string): Promise<Session> {
  const body: Record<string, string> = { email, password };
  if (adminSecret) body.adminSecret = adminSecret;
  if (region) body.region = region;
  const res = await request(app).post("/api/auth/register").send(body);
  expect(res.status).toBe(201);
  return { token: res.body.token, userId: res.body.user.id, email, role: res.body.user.role };
}

async function login(email: string, password: string) {
  const res = await request(app).post("/api/auth/login").send({ email, password });
  return res;
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function createProduct(token: string, opts: { price: number; stock: number; name?: string; currency?: string }) {
  const body: Record<string, unknown> = { name: opts.name ?? unique("product"), price_cents: opts.price, stock: opts.stock };
  if (opts.currency) body.currency = opts.currency;
  const res = await request(app)
    .post("/api/products")
    .set(auth(token))
    .send(body);
  expect(res.status).toBe(201);
  return res.body.product as { id: number; price_cents: number; stock: number; currency: string };
}

async function getProductStock(productId: number): Promise<number> {
  const { rows } = await pool.query("SELECT stock FROM products WHERE id = $1", [productId]);
  return rows[0].stock;
}

beforeAll(async () => {
  await migrate();
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("registers a buyer and logs in", async () => {
    const email = unique("buyer") + "@example.com";
    const session = await register(email);
    expect(session.role).toBe("buyer");

    const res = await login(email, "secret123");
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe(email);
  });

  it("rejects login with wrong password", async () => {
    const email = unique("buyer") + "@example.com";
    await register(email);
    const res = await login(email, "wrong-pass");
    expect(res.status).toBe(401);
  });

  it("rejects duplicate email", async () => {
    const email = unique("buyer") + "@example.com";
    await register(email);
    const res = await request(app).post("/api/auth/register").send({ email, password: "secret123" });
    expect(res.status).toBe(409);
  });

  it("registers admin with admin secret", async () => {
    const email = unique("admin") + "@example.com";
    const session = await register(email, "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    expect(session.role).toBe("admin");
  });

  it("requires token for protected endpoints", async () => {
    const res = await request(app).get("/api/products");
    expect(res.status).toBe(401);
    const res2 = await request(app).get("/api/products").set(auth("garbage.token"));
    expect(res2.status).toBe(401);
  });
});

describe("catalog", () => {
  it("admin creates product, buyer cannot", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");

    const created = await createProduct(admin.token, { price: 199900, stock: 10, name: unique("widget") });
    expect(created.price_cents).toBe(199900);
    expect(created.stock).toBe(10);

    const forbidden = await request(app)
      .post("/api/products")
      .set(auth(buyer.token))
      .send({ name: "nope", price_cents: 100, stock: 1 });
    expect(forbidden.status).toBe(403);

    const list = await request(app).get("/api/products").set(auth(buyer.token));
    expect(list.status).toBe(200);
    expect(list.body.products.some((p: any) => p.id === created.id)).toBe(true);
  });

  it("validates product payload", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const res = await request(app)
      .post("/api/products")
      .set(auth(admin.token))
      .send({ name: "bad", price_cents: -5, stock: 1 });
    expect(res.status).toBe(400);
  });
});

describe("cart", () => {
  it("add, update and remove items", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 25000, stock: 5 });

    const add = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 2 });
    expect(add.status).toBe(201);
    expect(add.body.total_cents).toBe(50000);
    expect(add.body.items).toHaveLength(1);

    // повторное добавление суммируется
    const add2 = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });
    expect(add2.body.items[0].quantity).toBe(3);

    const patch = await request(app).patch(`/api/cart/${product.id}`).set(auth(buyer.token)).send({ quantity: 2 });
    expect(patch.body.items[0].quantity).toBe(2);

    const del = await request(app).delete(`/api/cart/${product.id}`).set(auth(buyer.token));
    expect(del.body.items).toHaveLength(0);
    expect(del.body.total_cents).toBe(0);
  });

  it("rejects quantity above stock", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 1000, stock: 2 });

    const res = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 3 });
    expect(res.status).toBe(409);
  });
});

describe("multi-currency", () => {
  async function adminAndBuyer() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    return { admin, buyer };
  }

  it("products carry currency; invalid currency rejected", async () => {
    const { admin } = await adminAndBuyer();

    const usd = await createProduct(admin.token, { price: 1999, stock: 5, currency: "USD" });
    expect(usd.currency).toBe("USD");
    const eur = await createProduct(admin.token, { price: 2499, stock: 5, currency: "EUR" });
    expect(eur.currency).toBe("EUR");
    const rubDefault = await createProduct(admin.token, { price: 1000, stock: 5 });
    expect(rubDefault.currency).toBe("RUB");

    const bad = await request(app)
      .post("/api/products")
      .set(auth(admin.token))
      .send({ name: "bad", price_cents: 100, stock: 1, currency: "GBP" });
    expect(bad.status).toBe(400);

    const list = await request(app).get("/api/products").set(auth(admin.token));
    const byId = Object.fromEntries(list.body.products.map((p: any) => [p.id, p]));
    expect(byId[usd.id].currency).toBe("USD");
    expect(byId[eur.id].currency).toBe("EUR");
  });

  it("cart rejects mixing products in different currencies", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const rub = await createProduct(admin.token, { price: 10000, stock: 5, currency: "RUB" });
    const usd = await createProduct(admin.token, { price: 1000, stock: 5, currency: "USD" });

    const addRub = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: rub.id, quantity: 1 });
    expect(addRub.status).toBe(201);
    expect(addRub.body.currency).toBe("RUB");

    const addUsd = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: usd.id, quantity: 1 });
    expect(addUsd.status).toBe(409);

    // тот же валюта — можно
    const rub2 = await createProduct(admin.token, { price: 5000, stock: 5, currency: "RUB" });
    const addRub2 = await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: rub2.id, quantity: 1 });
    expect(addRub2.status).toBe(201);
    expect(addRub2.body.currency).toBe("RUB");
    expect(addRub2.body.total_cents).toBe(15000);
  });

  it("order, payment and refund run in the order currency (USD, card)", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const usd = await createProduct(admin.token, { price: 250000, stock: 4, currency: "USD" });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: usd.id, quantity: 2 });

    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    expect(order.currency).toBe("USD");
    expect(order.total_cents).toBe(500000);

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(pay.status).toBe(200);

    const payment = await pool.query("SELECT currency, amount_cents FROM payments WHERE order_id = $1", [order.id]);
    expect(payment.rows[0].currency).toBe("USD");
    expect(payment.rows[0].amount_cents).toBe(500000);

    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds[0].currency).toBe("USD");
    const refundRow = await pool.query("SELECT currency, amount_cents FROM refunds WHERE order_id = $1", [order.id]);
    expect(refundRow.rows[0].currency).toBe("USD");
    expect(refundRow.rows[0].amount_cents).toBe(500000);
    expect(await getProductStock(usd.id)).toBe(4);
  });

  it("paypal payment runs in the order currency (EUR)", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const eur = await createProduct(admin.token, { price: 9900, stock: 3, currency: "EUR" });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: eur.id, quantity: 1 });
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    expect(order.currency).toBe("EUR");

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com" });
    expect(pay.status).toBe(200);

    const payment = await pool.query("SELECT currency FROM payments WHERE order_id = $1", [order.id]);
    expect(payment.rows[0].currency).toBe("EUR");
  });
});

describe("orders", () => {
  async function setupBuyerWithProduct() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 3 });
    return { admin, buyer, product };
  }

  it("checkout creates order, deducts stock and empties cart", async () => {
    const { buyer, product } = await setupBuyerWithProduct();

    const res = await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP);
    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe("awaiting_payment");
    expect(res.body.order.currency).toBe("RUB");
    expect(res.body.order.total_cents).toBe(30000);
    expect(res.body.order.items[0].quantity).toBe(3);

    expect(await getProductStock(product.id)).toBe(7);

    const cart = await request(app).get("/api/cart").set(auth(buyer.token));
    expect(cart.body.items).toHaveLength(0);
  });

  it("checkout with empty cart fails", async () => {
    const buyer = await register(unique("buyer") + "@example.com");
    const res = await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP);
    expect(res.status).toBe(400);
  });

  it("checkout fails when stock is insufficient", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const other0 = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 1000, stock: 1 });

    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });
    await request(app).post("/api/cart").set(auth(other0.token)).send({ product_id: product.id, quantity: 1 });

    // первый покупатель успевает оформить заказ и забирает единственный экземпляр
    const first = await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP);
    expect(first.status).toBe(201);
    // у второго покупателя в корзине 1 шт., но остаток уже 0 — его чек-аут падает
    const second = await request(app).post("/api/orders").set(auth(other0.token)).send(SHIP);
    expect(second.status).toBe(409);
    expect(await getProductStock(product.id)).toBe(0);
  });

  it("pays order with card through gateway stub", async () => {
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(pay.status).toBe(200);
    expect(pay.body.order.status).toBe("paid");
    expect(pay.body.payment.status).toBe("success");

    // повторная оплата невозможна
    const again = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(again.status).toBe(409);

    expect(await getProductStock(product.id)).toBe(7);
  });

  it("declined card leaves order unpaid", async () => {
    const { buyer } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111110002" });
    expect(pay.status).toBe(402);

    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe("awaiting_payment");
  });

  it("pays order via PayPal when buyer chooses paypal", async () => {
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com" });
    expect(pay.status).toBe(200);
    expect(pay.body.order.status).toBe("paid");
    expect(pay.body.payment.method).toBe("paypal");
    expect(pay.body.payment.status).toBe("success");
    expect(await getProductStock(product.id)).toBe(7);
  });

  it("declined PayPal payment leaves order unpaid", async () => {
    const { buyer } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    const pay = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "someone@rejected.example.com" });
    expect(pay.status).toBe(402);

    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe("awaiting_payment");
  });

  it("validates payment method selection", async () => {
    const { buyer } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    const badMethod = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "bitcoin" });
    expect(badMethod.status).toBe(400);

    const noEmail = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal" });
    expect(noEmail.status).toBe(400);

    // явный выбор карты работает как раньше
    const card = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "card", card_number: "4111111111111111" });
    expect(card.status).toBe(200);
    expect(card.body.payment.method).toBe("card");
  });

  it("cancels unpaid order and returns stock", async () => {
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    expect(await getProductStock(product.id)).toBe(7);

    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe("cancelled");
    expect(await getProductStock(product.id)).toBe(10);

    // повторная отмена невозможна
    const again = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(again.status).toBe(409);
  });

  it("cancels paid order: refund via same provider, stock returned, buyer notified", async () => {
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "customer changed mind" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe("cancelled");

    // деньги возвращены через карточного провайдера, с указанием причины
    expect(cancel.body.refunds).toHaveLength(1);
    expect(cancel.body.refunds[0].method).toBe("card");
    expect(cancel.body.refunds[0].amount_cents).toBe(30000);
    expect(cancel.body.refunds[0].reason).toBe("customer changed mind");

    // остатки возвращены на склад
    expect(await getProductStock(product.id)).toBe(10);

    // уведомление покупателю отправлено (заглушка), причина видна в тексте
    expect(cancel.body.notification.sent).toBe(true);
    const notices = await pool.query(
      "SELECT user_id, order_id, type, message FROM notifications WHERE order_id = $1",
      [order.id]
    );
    expect(notices.rowCount).toBe(1);
    expect(notices.rows[0].user_id).toBe(buyer.userId);
    expect(notices.rows[0].type).toBe("order_cancelled");
    expect(notices.rows[0].message).toContain("customer changed mind");

    // повторная отмена невозможна
    const again = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(again.status).toBe(409);
  });

  it("refund for paypal-paid order goes through paypal provider", async () => {
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com" });

    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe("cancelled");
    expect(cancel.body.refunds[0].method).toBe("paypal");
    expect(cancel.body.refunds[0].gateway_ref).toMatch(/^pprf-/);
    expect(await getProductStock(product.id)).toBe(10);
    expect(cancel.body.notification.sent).toBe(true);
  });

  it("delivered order cannot be cancelled; delivery set by admin only", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const { buyer, product } = await setupBuyerWithProduct();
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;

    // покупатель не может сам отметить доставку
    const buyerDeliver = await request(app).post(`/api/orders/${order.id}/deliver`).set(auth(buyer.token));
    expect(buyerDeliver.status).toBe(403);

    // неоплаченный заказ нельзя доставить
    const earlyDeliver = await request(app).post(`/api/orders/${order.id}/deliver`).set(auth(admin.token));
    expect(earlyDeliver.status).toBe(409);

    // оплачиваем и доставляем
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    const deliver = await request(app).post(`/api/orders/${order.id}/deliver`).set(auth(admin.token));
    expect(deliver.status).toBe(200);
    expect(deliver.body.order.status).toBe("delivered");

    // доставленный заказ отменить нельзя
    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token)).send({ reason: "test cancellation" });
    expect(cancel.status).toBe(409);
    const adminCancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(admin.token)).send({ reason: "test cancellation" });
    expect(adminCancel.status).toBe(409);

    // остатки не возвращались
    expect(await getProductStock(product.id)).toBe(7);
  });

  it("buyer sees only own orders, admin sees all", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer1 = await register(unique("buyer") + "@example.com");
    const buyer2 = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 5000, stock: 20 });

    for (const buyer of [buyer1, buyer2]) {
      await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });
    }
    const order1 = (await request(app).post("/api/orders").set(auth(buyer1.token)).send(SHIP)).body.order;
    const order2 = (await request(app).post("/api/orders").set(auth(buyer2.token)).send(SHIP)).body.order;

    const list1 = await request(app).get("/api/orders").set(auth(buyer1.token));
    expect(list1.status).toBe(200);
    const ids1 = list1.body.orders.map((o: any) => o.id);
    expect(ids1).toContain(order1.id);
    expect(ids1).not.toContain(order2.id);

    // чужой заказ-view закрыт
    const forbidden = await request(app).get(`/api/orders/${order2.id}`).set(auth(buyer1.token));
    expect(forbidden.status).toBe(403);

    const listAdmin = await request(app).get("/api/orders").set(auth(admin.token));
    const idsAdmin = listAdmin.body.orders.map((o: any) => o.id);
    expect(idsAdmin).toContain(order1.id);
    expect(idsAdmin).toContain(order2.id);

    const viewOther = await request(app).get(`/api/orders/${order2.id}`).set(auth(admin.token));
    expect(viewOther.status).toBe(200);
  });
});

describe("roles: manager and support", () => {
  const MANAGER_SECRET = process.env.MANAGER_SECRET ?? "manager-secret";
  const SUPPORT_SECRET = process.env.SUPPORT_SECRET ?? "support-secret";

  async function registerManager() {
    const email = unique("manager") + "@example.com";
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email, password: "secret123", role: "manager", managerSecret: MANAGER_SECRET, region: "MSK" });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("manager");
    return { token: res.body.token, userId: res.body.user.id } as Session;
  }

  async function registerSupport() {
    const email = unique("support") + "@example.com";
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email, password: "secret123", role: "support", supportSecret: SUPPORT_SECRET, region: "MSK" });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("support");
    return { token: res.body.token, userId: res.body.user.id } as Session;
  }

  async function setupOrdersWithPayment() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 7700, stock: 5, currency: "USD" });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 2 });
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    return { admin, buyer, product, order };
  }

  it("registers manager and support with secrets; wrong secret gives buyer", async () => {
    await registerManager();
    await registerSupport();

    const email = unique("buyer") + "@example.com";
    const wrongSecret = await request(app)
      .post("/api/auth/register")
      .send({ email, password: "secret123", role: "manager", managerSecret: "wrong" });
    expect(wrongSecret.status).toBe(201);
    expect(wrongSecret.body.user.role).toBe("buyer");
  });

  it("manager sees all orders and details of any order", async () => {
    const manager = await registerManager();
    const { buyer, order } = await setupOrdersWithPayment();

    const listManager = await request(app).get("/api/orders").set(auth(manager.token));
    expect(listManager.status).toBe(200);
    expect(listManager.body.orders.map((o: any) => o.id)).toContain(order.id);

    const listBuyer = await request(app).get("/api/orders").set(auth(buyer.token));
    expect(listBuyer.body.orders.map((o: any) => o.id)).toContain(order.id);

    // менеджер видит чужой заказ детально
    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(manager.token));
    expect(view.status).toBe(200);
    expect(view.body.order.user_email).toBe(buyer.email);
  });

  it("admin can cancel any order; manager cannot", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const manager = await registerManager();
    const { buyer, product, order } = await setupOrdersWithPayment();
    expect(await getProductStock(product.id)).toBe(3);

    // менеджер отменить чужой заказ не может
    const managerCancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(manager.token)).send({ reason: "test cancellation" });
    expect(managerCancel.status).toBe(403);

    // администратор отменяет любой заказ
    const adminCancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(admin.token)).send({ reason: "test cancellation" });
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.order.status).toBe("cancelled");
    expect(await getProductStock(product.id)).toBe(5);
  });

  it("support sees payments but cannot refund or access orders", async () => {
    const support = await registerSupport();
    const { buyer, order } = await setupOrdersWithPayment();

    // оплачиваем заказ покупателем
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    // поддержка видит платежи
    const payments = await request(app).get("/api/payments").set(auth(support.token));
    expect(payments.status).toBe(200);
    const payment = payments.body.payments.find((p: any) => p.order_id === order.id);
    expect(payment).toBeTruthy();
    expect(payment.amount_cents).toBe(15400);
    expect(payment.currency).toBe("USD");
    expect(payment.method).toBe("card");
    expect(payment.status).toBe("success");
    expect(payment.user_email).toBe(buyer.email);

    // поддержка не видит заказы
    const ordersList = await request(app).get("/api/orders").set(auth(support.token));
    expect(ordersList.status).toBe(403);
    const orderView = await request(app).get(`/api/orders/${order.id}`).set(auth(support.token));
    expect(orderView.status).toBe(403);

    // поддержка не может отменить/сделать возврат чужого заказа
    const cancel = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(support.token)).send({ reason: "test cancellation" });
    expect(cancel.status).toBe(403);

    // покупатель платежи не видит
    const buyerPayments = await request(app).get("/api/payments").set(auth(buyer.token));
    expect(buyerPayments.status).toBe(403);
  });
});

describe("minimum payable amount", () => {
  async function adminAndBuyer() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    return { admin, buyer };
  }

  async function orderWithTotal(adminToken: string, buyerToken: string, price: number, quantity: number, currency?: string) {
    const product = await createProduct(adminToken, { price, stock: 10, currency });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: product.id, quantity });
    const order = (await request(app).post("/api/orders").set(auth(buyerToken)).send(SHIP)).body.order;
    expect(order.total_cents).toBe(price * quantity);
    return order;
  }

  it("rejects payment below 100 RUB but allows exactly 100 RUB", async () => {
    const { admin, buyer } = await adminAndBuyer();

    // 99.99 RUB — меньше минимума
    const small = await orderWithTotal(admin.token, buyer.token, 3333, 3); // 9999 копеек
    const paySmall = await request(app)
      .post(`/api/orders/${small.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(paySmall.status).toBe(422);
    const viewSmall = await request(app).get(`/api/orders/${small.id}`).set(auth(buyer.token));
    expect(viewSmall.body.order.status).toBe("awaiting_payment");

    // 100.00 RUB — граница, оплата проходит
    const exact = await orderWithTotal(admin.token, buyer.token, 10000, 1);
    const payExact = await request(app)
      .post(`/api/orders/${exact.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(payExact.status).toBe(200);
    expect(payExact.body.order.status).toBe("paid");
  });

  it("rejects payment below 2 USD equivalent", async () => {
    const { admin, buyer } = await adminAndBuyer();

    const small = await orderWithTotal(admin.token, buyer.token, 199, 1, "USD");
    const paySmall = await request(app)
      .post(`/api/orders/${small.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(paySmall.status).toBe(422);

    const exact = await orderWithTotal(admin.token, buyer.token, 200, 1, "USD");
    const payExact = await request(app)
      .post(`/api/orders/${exact.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com" });
    expect(payExact.status).toBe(200);
  });

  it("rejects payment below 2 EUR equivalent", async () => {
    const { admin, buyer } = await adminAndBuyer();

    const small = await orderWithTotal(admin.token, buyer.token, 199, 1, "EUR");
    const paySmall = await request(app)
      .post(`/api/orders/${small.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(paySmall.status).toBe(422);

    const exact = await orderWithTotal(admin.token, buyer.token, 200, 1, "EUR");
    const payExact = await request(app)
      .post(`/api/orders/${exact.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(payExact.status).toBe(200);
  });

  it("minimum applies to both card and paypal", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const order = await orderWithTotal(admin.token, buyer.token, 5000, 1); // 50 RUB

    const payCard = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(payCard.status).toBe(422);

    const payPaypal = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com" });
    expect(payPaypal.status).toBe(422);
  });
});

describe("cancellation rules with assembly", () => {
  const MANAGER_SECRET = process.env.MANAGER_SECRET ?? "manager-secret";

  async function adminManagerBuyer() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const managerEmail = unique("manager") + "@example.com";
    const managerRes = await request(app)
      .post("/api/auth/register")
      .send({ email: managerEmail, password: "secret123", role: "manager", managerSecret: MANAGER_SECRET, region: "MSK" });
    const buyer = await register(unique("buyer") + "@example.com");
    return { admin, manager: { token: managerRes.body.token }, buyer };
  }

  async function makeOrder(adminToken: string, buyerToken: string) {
    const product = await createProduct(adminToken, { price: 15000, stock: 5 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: product.id, quantity: 1 });
    const order = (await request(app).post("/api/orders").set(auth(buyerToken)).send(SHIP)).body.order;
    return { product, order };
  }

  it("requires a cancellation reason", async () => {
    const { admin, buyer } = await adminManagerBuyer();
    const { order } = await makeOrder(admin.token, buyer.token);

    const noReason = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(buyer.token));
    expect(noReason.status).toBe(400);
    const emptyReason = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "   " });
    expect(emptyReason.status).toBe(400);

    const ok = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "out of stock at warehouse" });
    expect(ok.status).toBe(200);
  });

  it("only admin or manager can start assembly", async () => {
    const { admin, manager, buyer } = await adminManagerBuyer();
    const { order } = await makeOrder(admin.token, buyer.token);

    const buyerStart = await request(app).post(`/api/orders/${order.id}/start-assembly`).set(auth(buyer.token));
    expect(buyerStart.status).toBe(403);

    const managerStart = await request(app).post(`/api/orders/${order.id}/start-assembly`).set(auth(manager.token));
    expect(managerStart.status).toBe(200);
    expect(managerStart.body.order.assembly_started).toBe(true);

    // повторный запуск невозможен
    const again = await request(app).post(`/api/orders/${order.id}/start-assembly`).set(auth(manager.token));
    expect(again.status).toBe(409);
  });

  it("paid order cannot be cancelled after assembly started", async () => {
    const { admin, manager, buyer, } = await adminManagerBuyer();
    const { product, order } = await makeOrder(admin.token, buyer.token);
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(await getProductStock(product.id)).toBe(4);

    await request(app).post(`/api/orders/${order.id}/start-assembly`).set(auth(manager.token));

    const cancel = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "changed mind" });
    expect(cancel.status).toBe(409);

    // деньги не возвращены, остатки не вернулись
    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe("paid");
    expect(await getProductStock(product.id)).toBe(4);
  });

  it("unpaid order cannot be cancelled after assembly started either", async () => {
    const { admin, manager, buyer } = await adminManagerBuyer();
    const { product, order } = await makeOrder(admin.token, buyer.token);

    await request(app).post(`/api/orders/${order.id}/start-assembly`).set(auth(manager.token));

    const cancel = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "changed mind" });
    expect(cancel.status).toBe(409);
    expect(await getProductStock(product.id)).toBe(4);
  });

  it("paid order can still be cancelled before assembly starts", async () => {
    const { admin, buyer } = await adminManagerBuyer();
    const { product, order } = await makeOrder(admin.token, buyer.token);
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    const cancel = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "found a cheaper price" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe("cancelled");
    expect(cancel.body.refunds[0].reason).toBe("found a cheaper price");
    expect(await getProductStock(product.id)).toBe(5);
  });
});

describe("order discounts", () => {
  async function adminAndBuyer() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    return { admin, buyer };
  }

  async function orderWith(adminToken: string, buyerToken: string, price: number, quantity: number, promoCode?: string) {
    const product = await createProduct(adminToken, { price, stock: 10 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: product.id, quantity });
    const body: Record<string, unknown> = { shipping_address: SHIP_ADDRESS };
    if (promoCode) body.promo_code = promoCode;
    const res = await request(app).post("/api/orders").set(auth(buyerToken)).send(body);
    expect(res.status).toBe(201);
    return res.body.order;
  }

  it("discount helper: larger discount wins, cap 50%", () => {
    // чистые юнит-тесты расчёта
    expect(calculateDiscount(400000, null).discount_cents).toBe(0); // <= 5000 RUB
    expect(calculateDiscount(600000, null).discount_cents).toBe(60000); // 10% от 6000 RUB
    expect(calculateDiscount(600000, "SALE20").discount_cents).toBe(120000); // 20% > 10%, не складываются
    expect(calculateDiscount(30000, "sale20").discount_cents).toBe(6000); // регистр не важен
    expect(cappedDiscountCents(100000, 75)).toBe(50000); // не более 50% суммы
  });

  it("applies 10% discount for orders above 5000 RUB", async () => {
    const { admin, buyer } = await adminAndBuyer();

    const big = await orderWith(admin.token, buyer.token, 600000, 1); // 6000 RUB
    expect(big.discount_cents).toBe(60000);
    expect(big.total_cents).toBe(540000);

    const exact = await orderWith(admin.token, buyer.token, 500000, 1); // ровно 5000 RUB — не "больше"
    expect(exact.discount_cents).toBe(0);
    expect(exact.total_cents).toBe(500000);
  });

  it("applies SALE20 promo code (20%)", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const order = await orderWith(admin.token, buyer.token, 30000, 1, "SALE20");
    expect(order.promo_code).toBe("SALE20");
    expect(order.discount_cents).toBe(6000);
    expect(order.total_cents).toBe(24000);
  });

  it("does not stack discounts: larger one applies", async () => {
    const { admin, buyer } = await adminAndBuyer();
    // база > 5000 RUB (10%) и промокод (20%) -> применяется 20%, а не 30%
    const order = await orderWith(admin.token, buyer.token, 600000, 1, "SALE20");
    expect(order.discount_cents).toBe(120000);
    expect(order.total_cents).toBe(480000);
  });

  it("rejects unknown promo code", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const product = await createProduct(admin.token, { price: 1000, stock: 5 });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });
    const res = await request(app)
      .post("/api/orders")
      .set(auth(buyer.token))
      .send({ promo_code: "GIVE50", shipping_address: SHIP_ADDRESS });
    expect(res.status).toBe(400);
  });

  it("payment, minimum-amount rule and refund work with discounted total", async () => {
    const { admin, buyer } = await adminAndBuyer();

    // база 110 RUB, SALE20 -> 88 RUB после скидки: меньше минимума 100 RUB
    const small = await orderWith(admin.token, buyer.token, 11000, 1, "SALE20");
    expect(small.total_cents).toBe(8800);
    const paySmall = await request(app)
      .post(`/api/orders/${small.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(paySmall.status).toBe(422);

    // база 6000 RUB, скидка 10% -> 5400 RUB: оплата проходит на сумму со скидкой
    const big = await orderWith(admin.token, buyer.token, 600000, 1);
    const pay = await request(app)
      .post(`/api/orders/${big.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(pay.status).toBe(200);

    const payment = await pool.query("SELECT amount_cents FROM payments WHERE order_id = $1", [big.id]);
    expect(payment.rows[0].amount_cents).toBe(540000);

    // возврат — на сумму после скидки
    const cancel = await request(app)
      .post(`/api/orders/${big.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "discounted order cancel" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds[0].amount_cents).toBe(540000);
    const refundRow = await pool.query("SELECT amount_cents FROM refunds WHERE order_id = $1", [big.id]);
    expect(refundRow.rows[0].amount_cents).toBe(540000);
  });
});

describe("partial payments", () => {
  async function adminAndBuyer() {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    return { admin, buyer };
  }

  // заказ на 30000 (3 x 10000), остаток на складе 10
  async function order30k(adminToken: string, buyerToken: string) {
    const product = await createProduct(adminToken, { price: 10000, stock: 10 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: product.id, quantity: 3 });
    const order = (await request(app).post("/api/orders").set(auth(buyerToken)).send(SHIP)).body.order;
    expect(order.total_cents).toBe(30000);
    return { product, order };
  }

  it("order becomes paid only after successful payments cover the total", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    // первая часть — картой
    const p1 = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 10000 });
    expect(p1.status).toBe(200);
    expect(p1.body.fully_paid).toBe(false);
    expect(p1.body.remaining_cents).toBe(20000);
    expect(p1.body.order.status).toBe("awaiting_payment");

    // вторая часть — через PayPal, разным способом
    const p2 = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com", amount_cents: 20000 });
    expect(p2.status).toBe(200);
    expect(p2.body.fully_paid).toBe(true);
    expect(p2.body.remaining_cents).toBe(0);
    expect(p2.body.order.status).toBe("paid");

    const payments = await pool.query(
      "SELECT amount_cents, method, status FROM payments WHERE order_id = $1 ORDER BY id",
      [order.id]
    );
    expect(payments.rowCount).toBe(2);
    expect(payments.rows.map((r: any) => r.amount_cents)).toEqual([10000, 20000]);
    expect(payments.rows.map((r: any) => r.method)).toEqual(["card", "paypal"]);
  });

  it("forbids overpayment", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 10000 });

    // остаток 20000, пробуем заплатить 25000
    const over = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 25000 });
    expect(over.status).toBe(400);
    expect(over.body.remaining_cents).toBe(20000);

    // заказ остаётся неоплаченным
    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe("awaiting_payment");
  });

  it("rejects non-positive amount_cents", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    const zero = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 0 });
    expect(zero.status).toBe(400);
  });

  it("paying without amount_cents charges the remaining balance", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 12000 });

    // без amount — списывается остаток 18000
    const rest = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(rest.status).toBe(200);
    expect(rest.body.payment.amount_cents).toBe(18000);
    expect(rest.body.fully_paid).toBe(true);
  });

  it("cannot pay an already fully paid order again", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    const again = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });
    expect(again.status).toBe(409);
  });

  it("declined partial payment leaves remaining unchanged", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { order } = await order30k(admin.token, buyer.token);

    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 10000 });

    // отклонённая карта (оканчивается на 0002)
    const declined = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111110002", amount_cents: 20000 });
    expect(declined.status).toBe(402);

    const view = await request(app).get(`/api/orders/${order.id}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe("awaiting_payment");

    // успешный платёж на остаток всё ещё возможен
    const ok = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 20000 });
    expect(ok.status).toBe(200);
    expect(ok.body.fully_paid).toBe(true);
  });

  it("cancelling a partially paid order refunds all successful payments", async () => {
    const { admin, buyer } = await adminAndBuyer();
    const { product, order } = await order30k(admin.token, buyer.token);

    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 10000 });
    await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: "paypal", paypal_email: "buyer@example.com", amount_cents: 15000 });

    const cancel = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "partial order cancel" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe("cancelled");

    // возвращены оба успешных платежа, через своих провайдеров
    expect(cancel.body.refunds).toHaveLength(2);
    const byMethod = Object.fromEntries(cancel.body.refunds.map((r: any) => [r.method, r]));
    expect(byMethod.card.amount_cents).toBe(10000);
    expect(byMethod.paypal.amount_cents).toBe(15000);
    expect(byMethod.paypal.gateway_ref).toMatch(/^pprf-/);
    expect(cancel.body.refunds[0].reason).toBe("partial order cancel");

    // остатки возвращены на склад
    expect(await getProductStock(product.id)).toBe(10);

    const refundRows = await pool.query("SELECT amount_cents FROM refunds WHERE order_id = $1 ORDER BY id", [order.id]);
    expect(refundRows.rows.map((r: any) => r.amount_cents)).toEqual([10000, 15000]);
  });

  it("partial payments respect currency and minimum-amount rule", async () => {
    const { admin, buyer } = await adminAndBuyer();
    // USD заказ на 200 (= 2 USD, минимум) — минимальная сумма проверяется по сумме заказа
    const product = await createProduct(admin.token, { price: 20000, stock: 5, currency: "USD" });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });
    const order = (await request(app).post("/api/orders").set(auth(buyer.token)).send(SHIP)).body.order;
    expect(order.total_cents).toBe(20000);

    const p1 = await request(app)
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111", amount_cents: 12000 });
    expect(p1.status).toBe(200);
    const pay = await pool.query("SELECT currency, amount_cents FROM payments WHERE order_id = $1 AND status = 'success'", [order.id]);
    expect(pay.rows[0].currency).toBe("USD");
    expect(pay.rows[0].amount_cents).toBe(12000);
  });
});

describe("regional access", () => {
  const MANAGER_SECRET = process.env.MANAGER_SECRET ?? "manager-secret";
  const SUPPORT_SECRET = process.env.SUPPORT_SECRET ?? "support-secret";

  async function registerStaff(role: "admin" | "manager" | "support", region?: string) {
    const email = unique(role) + "@example.com";
    const body: Record<string, string> = { email, password: "secret123", region };
    if (role === "admin") body.adminSecret = process.env.ADMIN_SECRET ?? "admin-secret";
    if (role === "manager") { body.role = "manager"; body.managerSecret = MANAGER_SECRET; }
    if (role === "support") { body.role = "support"; body.supportSecret = SUPPORT_SECRET; }
    if (!region) delete body.region;
    const res = await request(app).post("/api/auth/register").send(body);
    return res;
  }

  // заказ в указанном регионе
  async function orderInRegion(adminToken: string, buyerToken: string, region: string) {
    const product = await createProduct(adminToken, { price: 10000, stock: 10 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: product.id, quantity: 1 });
    const res = await request(app)
      .post("/api/orders")
      .set(auth(buyerToken))
      .send({ shipping_address: { region, city: "City", street: "Street 1" } });
    expect(res.status).toBe(201);
    return { product, order: res.body.order };
  }

  it("requires region for staff roles on registration", async () => {
    const noRegionAdmin = await registerStaff("admin");
    expect(noRegionAdmin.status).toBe(400);
    const noRegionManager = await registerStaff("manager");
    expect(noRegionManager.status).toBe(400);
    const noRegionSupport = await registerStaff("support");
    expect(noRegionSupport.status).toBe(400);

    const withRegion = await registerStaff("manager", "MSK");
    expect(withRegion.status).toBe(201);
    expect(withRegion.body.user.region).toBe("MSK");
  });

  it("requires shipping address with region at checkout", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 1 });

    const noAddress = await request(app).post("/api/orders").set(auth(buyer.token));
    expect(noAddress.status).toBe(400);

    const emptyRegion = await request(app)
      .post("/api/orders")
      .set(auth(buyer.token))
      .send({ shipping_address: { region: "  ", city: "X" } });
    expect(emptyRegion.status).toBe(400);
  });

  it("manager and admin see and cancel only orders of their region", async () => {
    const adminMsk = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const adminSpb = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "SPB");
    const managerMsk = await registerStaff("manager", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const { order: mskOrder } = await orderInRegion(adminMsk.token, buyer.token, "MSK");
    const { order: spbOrder } = await orderInRegion(adminMsk.token, buyer.token, "SPB");

    // менеджер MSK видит только MSK-заказы
    const listMsk = await request(app).get("/api/orders").set(auth(managerMsk.body.token));
    const mskIds = listMsk.body.orders.map((o: any) => o.id);
    expect(mskIds).toContain(mskOrder.id);
    expect(mskIds).not.toContain(spbOrder.id);

    // админ SPB видит только SPB-заказы
    const listSpb = await request(app).get("/api/orders").set(auth(adminSpb.token));
    const spbIds = listSpb.body.orders.map((o: any) => o.id);
    expect(spbIds).toContain(spbOrder.id);
    expect(spbIds).not.toContain(mskOrder.id);

    // детальный просмотр чужого региона закрыт
    const viewMskBySpb = await request(app).get(`/api/orders/${mskOrder.id}`).set(auth(adminSpb.token));
    expect(viewMskBySpb.status).toBe(403);

    // отменить чужой регион нельзя
    const cancelBySpb = await request(app)
      .post(`/api/orders/${mskOrder.id}/cancel`)
      .set(auth(adminSpb.token))
      .send({ reason: "wrong region" });
    expect(cancelBySpb.status).toBe(403);

    // свой регион — можно
    const cancelMsk = await request(app)
      .post(`/api/orders/${mskOrder.id}/cancel`)
      .set(auth(adminMsk.token))
      .send({ reason: "right region" });
    expect(cancelMsk.status).toBe(200);
  });

  it("support sees payments only for orders of their region", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const supportMsk = await registerStaff("support", "MSK");
    const supportSpb = await registerStaff("support", "SPB");
    const buyer = await register(unique("buyer") + "@example.com");

    const { order: mskOrder } = await orderInRegion(admin.token, buyer.token, "MSK");
    await request(app)
      .post(`/api/orders/${mskOrder.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    const { order: spbOrder } = await orderInRegion(admin.token, buyer.token, "SPB");
    await request(app)
      .post(`/api/orders/${spbOrder.id}/pay`)
      .set(auth(buyer.token))
      .send({ card_number: "4111111111111111" });

    const payMsk = await request(app).get("/api/payments").set(auth(supportMsk.body.token));
    expect(payMsk.status).toBe(200);
    const mskPaymentOrderIds = payMsk.body.payments.map((p: any) => p.order_id);
    expect(mskPaymentOrderIds).toContain(mskOrder.id);
    expect(mskPaymentOrderIds).not.toContain(spbOrder.id);

    const paySpb = await request(app).get("/api/payments").set(auth(supportSpb.body.token));
    const spbPaymentOrderIds = paySpb.body.payments.map((p: any) => p.order_id);
    expect(spbPaymentOrderIds).toContain(spbOrder.id);
    expect(spbPaymentOrderIds).not.toContain(mskOrder.id);
  });

  it("buyer still sees only own orders regardless of region", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer1 = await register(unique("buyer") + "@example.com");
    const buyer2 = await register(unique("buyer") + "@example.com");
    const { order: order1 } = await orderInRegion(admin.token, buyer1.token, "MSK");
    const { order: order2 } = await orderInRegion(admin.token, buyer2.token, "MSK");

    const list1 = await request(app).get("/api/orders").set(auth(buyer1.token));
    const ids1 = list1.body.orders.map((o: any) => o.id);
    expect(ids1).toContain(order1.id);
    expect(ids1).not.toContain(order2.id);
  });
});

describe("partial refunds by order items", () => {
  const MANAGER_SECRET = process.env.MANAGER_SECRET ?? "manager-secret";

  async function registerStaff(role: "admin" | "manager", region?: string) {
    const email = unique(role) + "@example.com";
    const body: Record<string, string> = { email, password: "secret123" };
    if (region) body.region = region;
    if (role === "admin") body.adminSecret = process.env.ADMIN_SECRET ?? "admin-secret";
    if (role === "manager") { body.role = "manager"; body.managerSecret = process.env.MANAGER_SECRET ?? "manager-secret"; }
    const res = await request(app).post("/api/auth/register").send(body);
    return res;
  }

  // заказ из нескольких позиций в указанном регионе
  async function orderWithItems(adminToken: string, buyerToken: string, region = "MSK", region2?: string) {
    const p1 = await createProduct(adminToken, { price: 10000, stock: 10 });
    const p2 = await createProduct(adminToken, { price: 20000, stock: 10 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: p1.id, quantity: 2 });
    await request(app).post("/api/cart").set(auth(buyerToken)).send({ product_id: p2.id, quantity: 1 });
    const res = await request(app)
      .post("/api/orders")
      .set(auth(buyerToken))
      .send({ shipping_address: { region, city: "City", street: "Street 1" } });
    expect(res.status).toBe(201);
    return { products: { p1, p2 }, order: res.body.order };
  }

  it("only admin or manager of the order region can refund items", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const { order } = await orderWithItems(admin.token, buyer.token);
    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ card_number: "4111111111111111" });

    // покупатель не может
    const byBuyer = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(buyer.token))
      .send({ items: [{ product_id: order.items[0].product_id, quantity: 1 }] });
    expect(byBuyer.status).toBe(403);

    // менеджер из другого региона не может
    const managerOther = await registerStaff("manager", "SPB");
    const byManagerOther = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(managerOther.body.token))
      .send({ items: [{ product_id: order.items[0].product_id, quantity: 1 }] });
    expect(byManagerOther.status).toBe(403);

    // админ своего региона может
    const ok = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: order.items[0].product_id, quantity: 1 }], reason: "damaged" });
    expect(ok.status).toBe(200);
  });

  it("refund restores stock and allows several refunds per order", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    // база 2*10000 + 1*20000 = 40000 копеек (400 RUB, скидки нет)
    const { products, order } = await orderWithItems(admin.token, buyer.token);
    expect(order.total_cents).toBe(40000);
    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ card_number: "4111111111111111" });
    expect(await getProductStock(products.p1.id)).toBe(8);

    // возврат одной позиции p1 (10000) — заказ НЕ отменяется
    const refund = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: products.p1.id, quantity: 1 }], reason: "wrong item" });
    expect(refund.status).toBe(200);
    expect(refund.body.refund.amount_cents).toBe(10000);
    expect(refund.body.refund.reason).toBe("wrong item");
    expect(refund.body.order.status).toBe("paid"); // не отменён

    // позиция вернулась на склад
    expect(await getProductStock(products.p1.id)).toBe(9);

    // второй возврат другой позиции по тому же заказу возможен
    const refund2 = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: products.p2.id, quantity: 1 }] });
    expect(refund2.status).toBe(200);
    expect(refund2.body.refund.amount_cents).toBe(20000);
    expect(await getProductStock(products.p2.id)).toBe(10);

    // больше, чем куплено, вернуть нельзя
    const tooMuch = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: products.p2.id, quantity: 1 }] });
    expect(tooMuch.status).toBe(400);
  });

  it("refund amount accounts for the order discount", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    // база 2 * 300000 = 600000 (6000 RUB > 5000) -> скидка 10%, total 540000
    const product = await createProduct(admin.token, { price: 300000, stock: 5 });
    await request(app).post("/api/cart").set(auth(buyer.token)).send({ product_id: product.id, quantity: 2 });
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth(buyer.token))
      .send({ shipping_address: { region: "MSK", city: "City" } });
    const order = orderRes.body.order;
    expect(order.total_cents).toBe(540000);

    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ card_number: "4111111111111111" });

    // возврат одной позиции (база 300000) с учётом скидки: 300000 * 540000 / 600000 = 270000
    const refund = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: product.id, quantity: 1 }] });
    expect(refund.status).toBe(200);
    expect(refund.body.refund.amount_cents).toBe(270000);
  });

  it("refund total cannot exceed paid amount", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const { order } = await orderWithItems(admin.token, buyer.token);
    // оплачена только часть: 30000 из 40000
    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ card_number: "4111111111111111", amount_cents: 30000 });

    // возврат всех позиций (40000) больше оплаченного (30000) -> отказ
    const over = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [
        { product_id: order.items[0].product_id, quantity: 2 },
        { product_id: order.items[1].product_id, quantity: 1 },
      ] });
    expect(over.status).toBe(409);

    // в пределах оплаченного — можно
    const first = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: order.items[0].product_id, quantity: 2 }] });
    expect(first.status).toBe(200);
    expect(first.body.refund.amount_cents).toBe(20000);

    // остаток возвратного лимита — только 10000, позиция за 20000 уже не пройдёт
    const second = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: order.items[1].product_id, quantity: 1 }] });
    expect(second.status).toBe(409);
  });

  it("refund is distributed across multiple payments", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");
    const { order } = await orderWithItems(admin.token, buyer.token);
    // оплата двумя платежами: 15000 картой + 25000 PayPal
    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ card_number: "4111111111111111", amount_cents: 15000 });
    await request(app).post(`/api/orders/${order.id}/pay`).set(auth(buyer.token)).send({ method: "paypal", paypal_email: "b@example.com", amount_cents: 25000 });

    // возврат позиции на 20000: сначала карта (15000), затем PayPal (5000)
    const refund = await request(app)
      .post(`/api/orders/${order.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: order.items[1].product_id, quantity: 1 }] });
    expect(refund.status).toBe(200);
    expect(refund.body.refund.amount_cents).toBe(20000);

    const portions = refund.body.refund.portions;
    expect(portions).toHaveLength(2);
    expect(portions[0].method).toBe("card");
    expect(portions[0].amount_cents).toBe(15000);
    expect(portions[1].method).toBe("paypal");
    expect(portions[1].amount_cents).toBe(5000);

    // refunded_cents по платежам обновлён
    const payments = await pool.query("SELECT method, amount_cents, refunded_cents FROM payments WHERE order_id = $1 ORDER BY id", [order.id]);
    expect(payments.rows[0].refunded_cents).toBe(15000);
    expect(payments.rows[1].refunded_cents).toBe(5000);

    // доли сохранены в refund_portions
    const portionRows = await pool.query(
      "SELECT rp.amount_cents FROM refund_portions rp JOIN refunds r ON r.id = rp.refund_id WHERE r.order_id = $1", [order.id]
    );
    expect(portionRows.rows.map((r: any) => r.amount_cents)).toEqual([15000, 5000]);
  });

  it("cannot refund items of a cancelled order or without payments", async () => {
    const admin = await register(unique("admin") + "@example.com", "secret123", process.env.ADMIN_SECRET ?? "admin-secret", "MSK");
    const buyer = await register(unique("buyer") + "@example.com");

    // без платежей
    const { order: unpaid } = await orderWithItems(admin.token, buyer.token);
    const noPay = await request(app)
      .post(`/api/orders/${unpaid.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: unpaid.items[0].product_id, quantity: 1 }] });
    expect(noPay.status).toBe(409);

    // отменённый заказ
    const { order: toCancel } = await orderWithItems(admin.token, buyer.token);
    await request(app)
      .post(`/api/orders/${toCancel.id}/cancel`)
      .set(auth(buyer.token))
      .send({ reason: "cancel first" });
    const onCancelled = await request(app)
      .post(`/api/orders/${toCancel.id}/refund-items`)
      .set(auth(admin.token))
      .send({ items: [{ product_id: toCancel.items[0].product_id, quantity: 1 }] });
    expect(onCancelled.status).toBe(409);
  });
});