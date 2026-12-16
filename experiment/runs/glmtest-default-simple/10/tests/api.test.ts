import request from 'supertest';
import { app } from '../src/app';
import { pool, initDb } from '../src/db';
import { getSentNotifications, clearNotifications } from '../src/notifications';

const CARD = '4111111111111111';
const PAYER_ID = '8XER45909U7134044';

async function createUser(
  email: string,
  role: 'buyer' | 'admin' | 'manager' | 'support' = 'buyer',
  region?: string,
): Promise<string> {
  const body: Record<string, unknown> = { email, password: 'secret123', role };
  if (region !== undefined) body.region = region;
  const res = await request(app).post('/register').send(body);
  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token as string;
}

async function createProduct(
  token: string,
  name: string,
  priceCents: number,
  stock: number,
  currency = 'RUB',
): Promise<number> {
  const res = await request(app)
    .post('/products')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, price_cents: priceCents, stock, currency });
  if (res.status !== 201) {
    throw new Error(`product creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.id as number;
}

function addToCart(token: string, productId: number, qty: number) {
  return request(app)
    .post('/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({ product_id: productId, qty });
}

function checkout(token: string, region = 'Москва', address = 'ул. Тверская, 1') {
  return request(app)
    .post('/orders')
    .set('Authorization', `Bearer ${token}`)
    .send({ delivery_region: region, delivery_address: address });
}

function payOrder(token: string, orderId: number, card: string, amountCents?: number) {
  const body: Record<string, unknown> = { card_number: card };
  if (amountCents !== undefined) body.amount_cents = amountCents;
  return request(app)
    .post(`/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);
}

function cancelOrder(token: string, orderId: number, reason = 'buyer changed mind') {
  return request(app)
    .post(`/orders/${orderId}/cancel`)
    .set('Authorization', `Bearer ${token}`)
    .send({ reason });
}

function startPacking(token: string, orderId: number) {
  return request(app)
    .post(`/orders/${orderId}/packing`)
    .set('Authorization', `Bearer ${token}`);
}

function deliverOrder(token: string, orderId: number) {
  return request(app)
    .post(`/orders/${orderId}/deliver`)
    .set('Authorization', `Bearer ${token}`);
}

function createPayPalPayment(buyer: string, orderId: number, amountCents?: number) {
  const body: Record<string, unknown> = {};
  if (amountCents !== undefined) body.amount_cents = amountCents;
  return request(app)
    .post(`/orders/${orderId}/paypal`)
    .set('Authorization', `Bearer ${buyer}`)
    .send(body);
}

function executePayPal(buyer: string, orderId: number, body: object) {
  return request(app)
    .post(`/orders/${orderId}/paypal/execute`)
    .set('Authorization', `Bearer ${buyer}`)
    .send(body);
}

let seq = 0;

// Создаёт админа, покупателя, товар и заказ в статусе «new» на один товар.
// Заказ доставляется в указанный регион; админ для управления товаром — из Москвы.
async function createNewOrder(region = 'Москва'): Promise<{ admin: string; buyer: string; productId: number; orderId: number }> {
  const n = ++seq;
  const admin = await createUser(`admin${n}@test.ru`, 'admin', 'Москва');
  const buyer = await createUser(`buyer${n}@test.ru`);
  const productId = await createProduct(admin, 'Ноутбук', 5000000, 3);
  await addToCart(buyer, productId, 1);
  const res = await checkout(buyer, region);
  return { admin, buyer, productId, orderId: res.body.id };
}

// Достаём id пользователя из выданного ему JWT (нужно для проверки уведомлений).
function userIdFromToken(token: string): number {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8'));
  return payload.id as number;
}

beforeAll(async () => {
  await initDb();
});

beforeEach(async () => {
  await pool.query('TRUNCATE order_items, orders, cart_items, products, users, refunds, payments RESTART IDENTITY CASCADE');
  clearNotifications();
});

afterAll(async () => {
  await pool.end();
});

describe('auth', () => {
  test('registration returns token and buyer role', async () => {
    const res = await request(app)
      .post('/register')
      .send({ email: 'user1@test.ru', password: 'secret123' });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.role).toBe('buyer');
  });

  test('duplicate email is rejected', async () => {
    await createUser('user2@test.ru');
    const res = await request(app)
      .post('/register')
      .send({ email: 'user2@test.ru', password: 'secret123' });
    expect(res.status).toBe(409);
  });

  test('login works and wrong password fails', async () => {
    await createUser('user3@test.ru');
    const ok = await request(app)
      .post('/login')
      .send({ email: 'user3@test.ru', password: 'secret123' });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
    const bad = await request(app)
      .post('/login')
      .send({ email: 'user3@test.ru', password: 'nope' });
    expect(bad.status).toBe(401);
  });

  test('protected endpoints require token', async () => {
    const res = await request(app).get('/cart');
    expect(res.status).toBe(401);
  });
});

describe('products', () => {
  test('admin creates products, buyer and anonymous cannot', async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const buyer = await createUser('buyer@test.ru');

    const created = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'Кружка', price_cents: 50000, stock: 7 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Кружка', price_cents: 50000, stock: 7 });

    const asBuyer = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${buyer}`)
      .send({ name: 'X', price_cents: 1, stock: 1 });
    expect(asBuyer.status).toBe(403);

    const anonymous = await request(app)
      .post('/products')
      .send({ name: 'X', price_cents: 1, stock: 1 });
    expect(anonymous.status).toBe(401);

    const list = await request(app).get('/products');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].price_cents).toBe(50000);
  });
});

describe('cart', () => {
  test('add, merge, remove items and totals in kopecks', async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const buyer = await createUser('buyer@test.ru');
    const productId = await createProduct(admin, 'Чай', 15000, 10);

    const empty = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(empty.status).toBe(200);
    expect(empty.body.items).toHaveLength(0);
    expect(empty.body.total_cents).toBe(0);

    const add = await addToCart(buyer, productId, 2);
    expect(add.status).toBe(200);
    expect(add.body.items).toEqual([
      expect.objectContaining({ product_id: productId, qty: 2, price_cents: 15000 }),
    ]);
    expect(add.body.total_cents).toBe(30000);

    await addToCart(buyer, productId, 1);
    const cart = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(cart.body.items[0].qty).toBe(3);
    expect(cart.body.total_cents).toBe(45000);

    const tooMany = await addToCart(buyer, productId, 20);
    expect(tooMany.status).toBe(400);

    const remove = await request(app)
      .delete(`/cart/items/${productId}`)
      .set('Authorization', `Bearer ${buyer}`);
    expect(remove.status).toBe(200);
    const emptied = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(emptied.body.items).toHaveLength(0);
  });
});

describe('checkout', () => {
  test('creates order from cart, decrements stock, clears cart', async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const buyer = await createUser('buyer@test.ru');
    const chair = await createProduct(admin, 'Стул', 300000, 5);
    const table = await createProduct(admin, 'Стол', 1200000, 2);

    await addToCart(buyer, chair, 2);
    await addToCart(buyer, table, 1);

    const res = await checkout(buyer);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('new');
    // 1 800 000 коп. минус автоматическая скидка 10% (сумма больше 5000 RUB)
    expect(res.body.subtotal_cents).toBe(1800000);
    expect(res.body.discount_cents).toBe(180000);
    expect(res.body.total_cents).toBe(1620000);
    expect(res.body.items).toHaveLength(2);

    const products = await request(app).get('/products');
    const stocks = new Map(products.body.map((p: any) => [p.id, p.stock]));
    expect(stocks.get(chair)).toBe(3);
    expect(stocks.get(table)).toBe(1);

    const cart = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(cart.body.items).toHaveLength(0);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body).toHaveLength(1);
    expect(orders.body[0].id).toBe(res.body.id);
  });

  test('checkout with empty cart fails', async () => {
    const buyer = await createUser('buyer@test.ru');
    const res = await checkout(buyer);
    expect(res.status).toBe(400);
  });

  test('checkout fails when stock is not enough', async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const first = await createUser('first@test.ru');
    const second = await createUser('second@test.ru');
    const product = await createProduct(admin, 'Кофеварка', 890000, 2);

    await addToCart(first, product, 2);
    await addToCart(second, product, 2);

    expect((await checkout(first)).status).toBe(201);
    const res = await checkout(second);
    expect(res.status).toBe(400);
  });
});

describe('payment', () => {
  test('pay with valid card marks order as paid', async () => {
    const { buyer, orderId } = await createNewOrder();

    const res = await payOrder(buyer, orderId, CARD);
    expect(res.status).toBe(200);
    expect(res.body.order_status).toBe('paid');
    expect(res.body.provider).toBe('card');
    expect(res.body.amount_cents).toBe(4500000);
    expect(res.body.remaining_cents).toBe(0);

    const again = await payOrder(buyer, orderId, CARD);
    expect(again.status).toBe(400);
  });

  test('payment declined for bad card, order stays unpaid', async () => {
    const { buyer, orderId } = await createNewOrder();

    const res = await payOrder(buyer, orderId, '123');
    expect(res.status).toBe(402);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });
});

describe('paypal payment', () => {
  test('create returns payment to approve, execute marks order paid', async () => {
    const { buyer, orderId } = await createNewOrder();

    const created = await createPayPalPayment(buyer, orderId);
    expect(created.status).toBe(201);
    expect(created.body.payment_id).toBeTruthy();
    expect(created.body.approval_url).toContain(created.body.payment_id);
    expect(created.body.amount_cents).toBe(4500000);

    // сам по себе созданный платёж ещё не оплачивает заказ
    let orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');

    const res = await executePayPal(buyer, orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    });
    expect(res.status).toBe(200);
    expect(res.body.order_status).toBe('paid');
    expect(res.body.provider).toBe('paypal');
    expect(res.body.remaining_cents).toBe(0);

    orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('paid');
  });

  test('execute with unknown payment id declines, order stays unpaid', async () => {
    const { buyer, orderId } = await createNewOrder();
    expect((await createPayPalPayment(buyer, orderId)).status).toBe(201);

    const res = await executePayPal(buyer, orderId, { payment_id: 'PAY-999', payer_id: PAYER_ID });
    expect(res.status).toBe(402);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('execute without payer approval declines, order stays unpaid', async () => {
    const { buyer, orderId } = await createNewOrder();
    const created = await createPayPalPayment(buyer, orderId);

    const res = await executePayPal(buyer, orderId, { payment_id: created.body.payment_id, payer_id: '' });
    expect(res.status).toBe(402);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('payment session is bound to its own order', async () => {
    const first = await createNewOrder();
    const second = await createNewOrder();

    const created = await createPayPalPayment(first.buyer, first.orderId);
    const res = await executePayPal(second.buyer, second.orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    });
    expect(res.status).toBe(402);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${second.buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('cannot execute payment for cancelled order', async () => {
    const { buyer, orderId } = await createNewOrder();
    const created = await createPayPalPayment(buyer, orderId);
    await cancelOrder(buyer, orderId);

    const res = await executePayPal(buyer, orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    });
    expect(res.status).toBe(400);
  });
});

describe('cancel', () => {
  test('cancelling unpaid order restores stock and notifies buyer', async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const buyer = await createUser('buyer@test.ru');
    const product = await createProduct(admin, 'Монитор', 2500000, 4);

    await addToCart(buyer, product, 2);
    const order = await checkout(buyer);
    expect(order.body.status).toBe('new');

    const res = await cancelOrder(buyer, order.body.id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.reason).toBe('buyer changed mind');
    expect(res.body.refunds).toEqual([]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === product).stock).toBe(4);

    const again = await cancelOrder(buyer, order.body.id);
    expect(again.status).toBe(400);

    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications).toHaveLength(1);
    expect(notifications[0].text).toContain(`№${order.body.id}`);
    expect(notifications[0].text).toContain('причина: buyer changed mind');
  });

  test('cancelling paid card order refunds via card gateway, restores stock, notifies', async () => {
    const { buyer, productId, orderId } = await createNewOrder();
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(200);

    const res = await cancelOrder(buyer, orderId, 'передумал');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.reason).toBe('передумал');
    expect(res.body.refunds).toEqual([{ provider: 'card', amount_cents: 4500000, currency: 'RUB', reason: 'передумал' }]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(3);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].refunds).toEqual([{ provider: 'card', amount_cents: 4500000, currency: 'RUB', reason: 'передумал' }]);

    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications).toHaveLength(1);
    expect(notifications[0].text).toContain('Возврат 4500000 RUB');
    expect(notifications[0].text).toContain('причина: передумал');
    expect(notifications[0].text).toContain('карточный шлюз');
  });

  test('cancelling paid paypal order refunds via paypal', async () => {
    const { buyer, productId, orderId } = await createNewOrder();
    const created = await createPayPalPayment(buyer, orderId);
    expect((await executePayPal(buyer, orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    })).status).toBe(200);

    const res = await cancelOrder(buyer, orderId, 'не подошёл размер');
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([{ provider: 'paypal', amount_cents: 4500000, currency: 'RUB', reason: 'не подошёл размер' }]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(3);

    // повторная отмена невозможна, возврат не дублируется
    expect((await cancelOrder(buyer, orderId)).status).toBe(400);
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].refunds).toHaveLength(1);

    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications).toHaveLength(1);
    expect(notifications[0].text).toContain('PayPal');
  });

  test("buyer cannot cancel someone else's order", async () => {
    const admin = await createUser('admin@test.ru', 'admin');
    const first = await createUser('first@test.ru');
    const second = await createUser('second@test.ru');
    const product = await createProduct(admin, 'Мышь', 100000, 5);

    await addToCart(first, product, 1);
    const order = await checkout(first);

    const res = await cancelOrder(second, order.body.id);
    expect(res.status).toBe(404);
  });
});

describe('delivery', () => {
  test('admin marks paid order as delivered', async () => {
    const { admin, buyer, orderId } = await createNewOrder();
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(200);

    const res = await deliverOrder(admin, orderId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('delivered');

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('delivered');
  });

  test('only paid orders can be delivered, buyer cannot deliver', async () => {
    const { admin, buyer, orderId } = await createNewOrder();

    const asBuyer = await deliverOrder(buyer, orderId);
    expect(asBuyer.status).toBe(403);

    const unpaid = await deliverOrder(admin, orderId);
    expect(unpaid.status).toBe(400);
  });

  test('delivered order cannot be cancelled, stock and money untouched', async () => {
    const { admin, buyer, productId, orderId } = await createNewOrder();
    await payOrder(buyer, orderId, CARD);
    await deliverOrder(admin, orderId);

    const res = await cancelOrder(buyer, orderId);
    expect(res.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('delivered');
    expect(orders.body[0].refunds).toHaveLength(0);

    const products = await request(app).get('/products');
    // отмена отклонена — остатки не возвращаются, товар числится за оплаченным заказом
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(2);
  });
});

describe('currencies', () => {
  test('products support RUB, USD, EUR; other currencies are rejected', async () => {
    const admin = await createUser('cadmin@test.ru', 'admin');

    const rub = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'Чай', price_cents: 15000, stock: 5 });
    expect(rub.status).toBe(201);
    expect(rub.body.currency).toBe('RUB');

    const usd = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'Кофе', price_cents: 700, stock: 5, currency: 'USD' });
    expect(usd.status).toBe(201);
    expect(usd.body.currency).toBe('USD');

    const bad = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'X', price_cents: 100, stock: 1, currency: 'GBP' });
    expect(bad.status).toBe(400);
  });

  test('cart shows totals per currency, mixed cart has no single total', async () => {
    const admin = await createUser('cadmin2@test.ru', 'admin');
    const buyer = await createUser('cbuyer2@test.ru');
    const tea = await createProduct(admin, 'Чай', 15000, 5);
    const coffee = await createProduct(admin, 'Кофе', 700, 5, 'USD');

    await addToCart(buyer, tea, 2);
    await addToCart(buyer, coffee, 1);

    const cart = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(cart.status).toBe(200);
    expect(cart.body.total_cents).toBeNull();
    expect(cart.body.totals).toEqual([
      { currency: 'RUB', total_cents: 30000 },
      { currency: 'USD', total_cents: 700 },
    ]);
  });

  test('checkout with mixed currencies fails, nothing is written', async () => {
    const admin = await createUser('cadmin3@test.ru', 'admin');
    const buyer = await createUser('cbuyer3@test.ru');
    const tea = await createProduct(admin, 'Чай', 15000, 5);
    const coffee = await createProduct(admin, 'Кофе', 700, 5, 'USD');

    await addToCart(buyer, tea, 1);
    await addToCart(buyer, coffee, 1);

    const res = await checkout(buyer);
    expect(res.status).toBe(400);

    // транзакция откатилась: остатки на месте, заказ не создан
    const products = await request(app).get('/products');
    const stocks = new Map(products.body.map((p: any) => [p.id, p.stock]));
    expect(stocks.get(tea)).toBe(5);
    expect(stocks.get(coffee)).toBe(5);
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body).toHaveLength(0);
  });

  test('payment and refund go in the order currency (USD, card)', async () => {
    const admin = await createUser('cadmin4@test.ru', 'admin');
    const buyer = await createUser('cbuyer4@test.ru');
    const product = await createProduct(admin, 'Кофемолка', 4999, 5, 'USD');

    await addToCart(buyer, product, 2);
    const order = await checkout(buyer);
    expect(order.status).toBe(201);
    expect(order.body.currency).toBe('USD');
    expect(order.body.total_cents).toBe(9998);

    expect((await payOrder(buyer, order.body.id, CARD)).status).toBe(200);

    const res = await cancelOrder(buyer, order.body.id, 'передумал');
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([{ provider: 'card', amount_cents: 9998, currency: 'USD', reason: 'передумал' }]);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].currency).toBe('USD');
    expect(orders.body[0].refunds).toEqual([{ provider: 'card', amount_cents: 9998, currency: 'USD', reason: 'передумал' }]);

    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications[0].text).toContain('Возврат 9998 USD');
  });

  test('payment and refund go in the order currency (EUR, paypal)', async () => {
    const admin = await createUser('cadmin5@test.ru', 'admin');
    const buyer = await createUser('cbuyer5@test.ru');
    const product = await createProduct(admin, 'Свеча', 2500, 5, 'EUR');

    await addToCart(buyer, product, 1);
    const order = await checkout(buyer);
    expect(order.status).toBe(201);
    expect(order.body.currency).toBe('EUR');

    const created = await createPayPalPayment(buyer, order.body.id);
    expect((await executePayPal(buyer, order.body.id, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    })).status).toBe(200);

    const res = await cancelOrder(buyer, order.body.id, 'передумал');
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([{ provider: 'paypal', amount_cents: 2500, currency: 'EUR', reason: 'передумал' }]);
  });
});

describe('minimum payment', () => {
  async function createCheapOrder(priceCents: number, currency: string) {
    const n = ++seq;
    const admin = await createUser(`minadmin${n}@test.ru`, 'admin');
    const buyer = await createUser(`minbuyer${n}@test.ru`);
    const product = await createProduct(admin, 'Дешёвый товар', priceCents, 5, currency);
    await addToCart(buyer, product, 1);
    const res = await checkout(buyer);
    return { buyer, orderId: res.body.id };
  }

  test('RUB order below 100 RUB cannot be paid', async () => {
    const { buyer, orderId } = await createCheapOrder(9999, 'RUB');
    const res = await payOrder(buyer, orderId, CARD);
    expect(res.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('RUB order of exactly 100 RUB can be paid', async () => {
    const { buyer, orderId } = await createCheapOrder(10000, 'RUB');
    const res = await payOrder(buyer, orderId, CARD);
    expect(res.status).toBe(200);
    expect(res.body.order_status).toBe('paid');
  });

  test('USD order below 2 USD cannot be paid', async () => {
    const { buyer, orderId } = await createCheapOrder(199, 'USD');
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(400);
  });

  test('USD order of exactly 2 USD can be paid', async () => {
    const { buyer, orderId } = await createCheapOrder(200, 'USD');
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(200);
  });

  test('paypal payment of too cheap EUR order is rejected', async () => {
    const { buyer, orderId } = await createCheapOrder(199, 'EUR');
    const res = await createPayPalPayment(buyer, orderId);
    expect(res.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('minimum applies to order total, not a single item', async () => {
    const n = ++seq;
    const admin = await createUser(`minadmin${n}@test.ru`, 'admin');
    const buyer = await createUser(`minbuyer${n}@test.ru`);
    const product = await createProduct(admin, 'Мелочь', 6000, 5, 'RUB');

    await addToCart(buyer, product, 2);
    const order = await checkout(buyer);
    expect(order.body.total_cents).toBe(12000);

    expect((await payOrder(buyer, order.body.id, CARD)).status).toBe(200);
  });

  test('too cheap unpaid order can still be cancelled', async () => {
    const { buyer, orderId } = await createCheapOrder(5000, 'RUB');
    const res = await cancelOrder(buyer, orderId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });
});

describe('packing stage', () => {
  test('manager starts packing, buyer, support and anonymous cannot', async () => {
    const { buyer, orderId } = await createNewOrder();
    const manager = await createUser('packmgr@test.ru', 'manager', 'Москва');
    const support = await createUser('packsup@test.ru', 'support');

    const asBuyer = await startPacking(buyer, orderId);
    expect(asBuyer.status).toBe(403);

    const asSupport = await startPacking(support, orderId);
    expect(asSupport.status).toBe(403);

    const anon = await request(app).post(`/orders/${orderId}/packing`);
    expect(anon.status).toBe(401);

    const res = await startPacking(manager, orderId);
    expect(res.status).toBe(200);
    expect(res.body.packing_started).toBe(true);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${manager}`);
    expect(orders.body.find((o: any) => o.id === orderId).packing_started).toBe(true);
  });

  test('packing can start on unpaid order', async () => {
    const { orderId } = await createNewOrder();
    const manager = await createUser('packmgr2@test.ru', 'manager');
    const res = await startPacking(manager, orderId);
    expect(res.status).toBe(200);
  });

  test('paid order cannot be cancelled after packing started', async () => {
    const { buyer, productId, orderId } = await createNewOrder();
    await payOrder(buyer, orderId, CARD);
    const manager = await createUser('packmgr3@test.ru', 'manager');
    await startPacking(manager, orderId);

    const res = await cancelOrder(buyer, orderId, 'передумал');
    expect(res.status).toBe(400);

    // заказ остался оплаченным, деньги и остатки не тронуты
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('paid');
    expect(orders.body[0].refunds).toHaveLength(0);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(2);
  });

  test('unpaid order cannot be cancelled after packing started', async () => {
    const { buyer, orderId } = await createNewOrder();
    const manager = await createUser('packmgr4@test.ru', 'manager');
    await startPacking(manager, orderId);

    const res = await cancelOrder(buyer, orderId, 'передумал');
    expect(res.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });

  test('even admin cannot cancel after packing started', async () => {
    const { admin, orderId } = await createNewOrder();
    const manager = await createUser('packmgr5@test.ru', 'manager');
    await startPacking(manager, orderId);

    const res = await cancelOrder(admin, orderId, 'решение менеджмента');
    expect(res.status).toBe(400);
  });

  test('packing cannot start twice or on delivered order', async () => {
    const { admin, buyer, orderId } = await createNewOrder();
    const manager = await createUser('packmgr6@test.ru', 'manager');
    await payOrder(buyer, orderId, CARD);

    expect((await startPacking(manager, orderId)).status).toBe(200);
    expect((await startPacking(manager, orderId)).status).toBe(400);

    await deliverOrder(admin, orderId);
    expect((await startPacking(manager, orderId)).status).toBe(400);
  });

  test('packing cannot start on cancelled order', async () => {
    const { buyer, orderId } = await createNewOrder();
    const manager = await createUser('packmgr7@test.ru', 'manager');
    await cancelOrder(buyer, orderId);

    expect((await startPacking(manager, orderId)).status).toBe(400);
  });

  test('cancellation reason is required', async () => {
    const { buyer, orderId } = await createNewOrder();

    const noReason = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${buyer}`)
      .send({});
    expect(noReason.status).toBe(400);

    const emptyReason = await cancelOrder(buyer, orderId, '   ');
    expect(emptyReason.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });
});

describe('discounts', () => {
  async function createOrderWithPromo(priceCents: number, currency: string, promo?: string) {
    const n = ++seq;
    const admin = await createUser(`dadmin${n}@test.ru`, 'admin');
    const buyer = await createUser(`dbuyer${n}@test.ru`);
    const product = await createProduct(admin, 'Товар со скидкой', priceCents, 5, currency);
    await addToCart(buyer, product, 1);
    const res = await request(app)
      .post('/orders')
      .set('Authorization', `Bearer ${buyer}`)
      .send({
        ...(promo ? { promo_code: promo } : {}),
        delivery_region: 'Москва',
        delivery_address: 'ул. Тверская, 1',
      });
    return { buyer, orderId: res.body.id as number, res };
  }

  test('RUB order above 5000 RUB gets automatic 10% discount', async () => {
    const { res } = await createOrderWithPromo(600000, 'RUB');
    expect(res.status).toBe(201);
    expect(res.body.subtotal_cents).toBe(600000);
    expect(res.body.discount_cents).toBe(60000);
    expect(res.body.total_cents).toBe(540000);
    expect(res.body.promo_code).toBeNull();
  });

  test('RUB order of exactly 5000 RUB gets no automatic discount', async () => {
    const { res } = await createOrderWithPromo(500000, 'RUB');
    expect(res.body.discount_cents).toBe(0);
    expect(res.body.total_cents).toBe(500000);
  });

  test('SALE20 gives 20% and replaces the smaller automatic discount', async () => {
    const { res } = await createOrderWithPromo(600000, 'RUB', 'SALE20');
    expect(res.status).toBe(201);
    expect(res.body.subtotal_cents).toBe(600000);
    // не 10% + 20%, а большая из скидок — 20%
    expect(res.body.discount_cents).toBe(120000);
    expect(res.body.total_cents).toBe(480000);
    expect(res.body.promo_code).toBe('SALE20');
  });

  test('SALE20 works on small orders and in other currencies', async () => {
    const rub = await createOrderWithPromo(100000, 'RUB', 'SALE20');
    expect(rub.res.body.discount_cents).toBe(20000);
    expect(rub.res.body.total_cents).toBe(80000);

    const usd = await createOrderWithPromo(1000, 'USD', 'SALE20');
    expect(usd.res.body.discount_cents).toBe(200);
    expect(usd.res.body.total_cents).toBe(800);

    // автоматической скидки для USD нет, даже на большую сумму
    const bigUsd = await createOrderWithPromo(1000000, 'USD');
    expect(bigUsd.res.body.discount_cents).toBe(0);
    expect(bigUsd.res.body.total_cents).toBe(1000000);
  });

  test('unknown promo code is rejected, cart preserved', async () => {
    const { buyer, res } = await createOrderWithPromo(100000, 'RUB', 'SALE10');
    expect(res.status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body).toHaveLength(0);
    const cart = await request(app).get('/cart').set('Authorization', `Bearer ${buyer}`);
    expect(cart.body.items).toHaveLength(1);
  });

  test('payment and refund use the discounted total', async () => {
    const { buyer, orderId, res } = await createOrderWithPromo(600000, 'RUB', 'SALE20');
    expect(res.body.total_cents).toBe(480000);

    expect((await payOrder(buyer, orderId, CARD)).status).toBe(200);

    const cancelled = await cancelOrder(buyer, orderId, 'передумал');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.refunds).toEqual([
      { provider: 'card', amount_cents: 480000, currency: 'RUB', reason: 'передумал' },
    ]);
  });

  test('minimum payment applies to the discounted total', async () => {
    // 120 RUB со скидкой 20% = 96 RUB < 100 RUB — оплатить нельзя
    const { buyer, orderId, res } = await createOrderWithPromo(12000, 'RUB', 'SALE20');
    expect(res.body.total_cents).toBe(9600);
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(400);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');
  });
});

describe('partial payments', () => {
  test('order can be paid in parts by card', async () => {
    const { buyer, orderId } = await createNewOrder(); // итог 4 500 000

    const first = await payOrder(buyer, orderId, CARD, 2000000);
    expect(first.status).toBe(200);
    expect(first.body.order_status).toBe('new');
    expect(first.body.remaining_cents).toBe(2500000);

    // частично оплаченный заказ ещё не оплачен
    let orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('new');

    const second = await payOrder(buyer, orderId, CARD, 2000000);
    expect(second.body.order_status).toBe('new');
    expect(second.body.remaining_cents).toBe(500000);

    // платёж без суммы гасит остаток
    const last = await payOrder(buyer, orderId, CARD);
    expect(last.status).toBe(200);
    expect(last.body.amount_cents).toBe(500000);
    expect(last.body.order_status).toBe('paid');
    expect(last.body.remaining_cents).toBe(0);

    orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('paid');
  });

  test('overpayment is forbidden', async () => {
    const { buyer, orderId } = await createNewOrder();

    const tooMuch = await payOrder(buyer, orderId, CARD, 4500001);
    expect(tooMuch.status).toBe(400);

    await payOrder(buyer, orderId, CARD, 2000000);
    const overRest = await payOrder(buyer, orderId, CARD, 2500001);
    expect(overRest.status).toBe(400);

    // некорректные суммы тоже отклоняются
    expect((await payOrder(buyer, orderId, CARD, 0)).status).toBe(400);
    expect((await payOrder(buyer, orderId, CARD, -5)).status).toBe(400);
    expect((await payOrder(buyer, orderId, CARD, 100.5)).status).toBe(400);

    // отклонённые платежи не изменили остаток
    const again = await payOrder(buyer, orderId, CARD, 2500000);
    expect(again.status).toBe(200);
    expect(again.body.order_status).toBe('paid');
  });

  test('parts can use different providers', async () => {
    const { buyer, orderId } = await createNewOrder(); // 4 500 000

    expect((await payOrder(buyer, orderId, CARD, 2000000)).body.order_status).toBe('new');

    const created = await createPayPalPayment(buyer, orderId, 1000000);
    expect(created.status).toBe(201);
    expect(created.body.amount_cents).toBe(1000000);
    const executed = await executePayPal(buyer, orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    });
    expect(executed.status).toBe(200);
    expect(executed.body.provider).toBe('paypal');
    expect(executed.body.order_status).toBe('new');
    expect(executed.body.remaining_cents).toBe(1500000);

    const last = await payOrder(buyer, orderId, CARD);
    expect(last.body.order_status).toBe('paid');

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('paid');
  });

  test('cancelling partially paid order refunds all successful payments', async () => {
    const { buyer, productId, orderId } = await createNewOrder();

    await payOrder(buyer, orderId, CARD, 2000000);
    const created = await createPayPalPayment(buyer, orderId, 1000000);
    await executePayPal(buyer, orderId, { payment_id: created.body.payment_id, payer_id: PAYER_ID });

    const res = await cancelOrder(buyer, orderId, 'нашли дешевле');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toEqual([
      { provider: 'card', amount_cents: 2000000, currency: 'RUB', reason: 'нашли дешевле' },
      { provider: 'paypal', amount_cents: 1000000, currency: 'RUB', reason: 'нашли дешевле' },
    ]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(3);

    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications[0].text).toContain('Возврат 3000000 RUB');
    expect(notifications[0].text).toContain('карточный шлюз и PayPal');
  });

  test('fully paid order cancel refunds every payment', async () => {
    const { buyer, orderId } = await createNewOrder();
    await payOrder(buyer, orderId, CARD, 2000000);
    await payOrder(buyer, orderId, CARD, 2500000);

    const res = await cancelOrder(buyer, orderId, 'передумал');
    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(2);
    expect(res.body.refunds[0].amount_cents).toBe(2000000);
    expect(res.body.refunds[1].amount_cents).toBe(2500000);
  });

  test('support cannot cancel own partially paid order', async () => {
    const admin = await createUser('ppadmin@test.ru', 'admin');
    const support = await createUser('ppsupport@test.ru', 'support');
    const product = await createProduct(admin, 'Кофеварка', 300000, 3);
    await addToCart(support, product, 1);
    const order = await checkout(support);
    await payOrder(support, order.body.id, CARD, 100000);

    const res = await cancelOrder(support, order.body.id);
    expect(res.status).toBe(403);

    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${support}`);
    expect(orders.body[0].status).toBe('new');
  });
});

describe('partial refunds', () => {
  // Заказ из двух позиций: А 400000 и Б 300000, итого 700000, скидка 10% (сумма > 5000 RUB),
  // к оплате 630000. Доля А: 630000×400000/700000 = 360000, доля Б: остаток 270000.
  async function createPaidTwoItemOrder(region = 'Москва') {
    const n = ++seq;
    const admin = await createUser(`prefadmin${n}@test.ru`, 'admin', region);
    const buyer = await createUser(`prefbuyer${n}@test.ru`);
    const p1 = await createProduct(admin, 'Товар А', 400000, 5);
    const p2 = await createProduct(admin, 'Товар Б', 300000, 5);
    await addToCart(buyer, p1, 1);
    await addToCart(buyer, p2, 1);
    const res = await checkout(buyer, region);
    return { admin, buyer, p1, p2, orderId: res.body.id as number, total: res.body.total_cents as number };
  }

  function refundItems(
    token: string,
    orderId: number,
    items: { product_id: number; qty: number }[],
    reason = 'частичный возврат',
  ) {
    return request(app)
      .post(`/orders/${orderId}/refund`)
      .set('Authorization', `Bearer ${token}`)
      .send({ items, reason });
  }

  test('manager refunds part of the items, amount accounts for the discount', async () => {
    const { admin, buyer, p2, orderId, total } = await createPaidTwoItemOrder();
    expect(total).toBe(630000);
    await payOrder(buyer, orderId, CARD);

    const res = await refundItems(admin, orderId, [{ product_id: p2, qty: 1 }], 'не подошёл цвет');
    expect(res.status).toBe(200);
    expect(res.body.total_cents).toBe(270000);
    expect(res.body.items).toEqual([{ product_id: p2, qty: 1, amount_cents: 270000 }]);
    expect(res.body.refunds).toEqual([
      { provider: 'card', amount_cents: 270000, currency: 'RUB', reason: 'не подошёл цвет' },
    ]);

    // заказ не отменён, но возврат виден и позиция помечена возвращённой
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].status).toBe('paid');
    expect(orders.body[0].refunds).toEqual([
      { provider: 'card', amount_cents: 270000, currency: 'RUB', reason: 'не подошёл цвет' },
    ]);
    expect(orders.body[0].items.find((i: any) => i.product_id === p2).refunded_qty).toBe(1);
  });

  test('refund is distributed across multiple payments', async () => {
    const { admin, buyer, p2, p1, orderId } = await createPaidTwoItemOrder();
    await payOrder(buyer, orderId, CARD, 300000);
    const created = await createPayPalPayment(buyer, orderId, 330000);
    await executePayPal(buyer, orderId, { payment_id: created.body.payment_id, payer_id: PAYER_ID });

    // позиция Б (270000) целиком влезает в карточный платёж
    const first = await refundItems(admin, orderId, [{ product_id: p2, qty: 1 }]);
    expect(first.body.refunds).toEqual([
      { provider: 'card', amount_cents: 270000, currency: 'RUB', reason: 'частичный возврат' },
    ]);

    // позиция А (360000): 30000 остаток карты + 330000 PayPal
    const second = await refundItems(admin, orderId, [{ product_id: p1, qty: 1 }]);
    expect(second.body.total_cents).toBe(360000);
    expect(second.body.refunds).toEqual([
      { provider: 'card', amount_cents: 30000, currency: 'RUB', reason: 'частичный возврат' },
      { provider: 'paypal', amount_cents: 330000, currency: 'RUB', reason: 'частичный возврат' },
    ]);

    // поддержка видит возвраты по платежам
    const support = await createUser('refsup-vis@test.ru', 'support', 'Москва');
    const list = await request(app).get('/payments').set('Authorization', `Bearer ${support}`);
    expect(list.body[0].refunded_cents).toBe(300000);
    expect(list.body[1].refunded_cents).toBe(330000);
  });

  test('cannot return more than ordered and unknown products are rejected', async () => {
    const n = ++seq;
    const admin = await createUser(`qtyadmin${n}@test.ru`, 'admin', 'Москва');
    const buyer = await createUser(`qtybuyer${n}@test.ru`);
    const product = await createProduct(admin, 'Блокнот', 10000, 5);
    await addToCart(buyer, product, 2);
    const order = await checkout(buyer);
    const orderId = order.body.id;
    await payOrder(buyer, orderId, CARD);

    expect((await refundItems(admin, orderId, [{ product_id: product, qty: 3 }])).status).toBe(400);
    expect((await refundItems(admin, orderId, [{ product_id: 999999, qty: 1 }])).status).toBe(400);
    expect((await refundItems(admin, orderId, [{ product_id: product, qty: 1 }])).status).toBe(200);
    expect((await refundItems(admin, orderId, [{ product_id: product, qty: 2 }])).status).toBe(400);
    expect((await refundItems(admin, orderId, [{ product_id: product, qty: 1 }])).status).toBe(200);
    // всё возвращено — больше нечего
    expect((await refundItems(admin, orderId, [{ product_id: product, qty: 1 }])).status).toBe(400);
  });

  test('refunds in sum cannot exceed the paid amount', async () => {
    const { admin, buyer, p2, p1, orderId } = await createPaidTwoItemOrder();
    await payOrder(buyer, orderId, CARD, 300000); // оплачена только часть

    expect((await refundItems(admin, orderId, [{ product_id: p2, qty: 1 }])).status).toBe(200); // 270000

    // позиция А стоит 360000, а оплаченный остаток всего 30000
    const tooMuch = await refundItems(admin, orderId, [{ product_id: p1, qty: 1 }]);
    expect(tooMuch.status).toBe(400);
  });

  test('returned items go back to stock', async () => {
    const { admin, buyer, p2, orderId } = await createPaidTwoItemOrder();
    await payOrder(buyer, orderId, CARD);
    await refundItems(admin, orderId, [{ product_id: p2, qty: 1 }]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === p2).stock).toBe(5);
  });

  test('only manager and admin of the region can refund', async () => {
    const { admin, buyer, p1, orderId } = await createPaidTwoItemOrder();
    await payOrder(buyer, orderId, CARD);

    const mgrSpb = await createUser('refmgr-spb@test.ru', 'manager', 'Санкт-Петербург');
    const support = await createUser('refsup@test.ru', 'support', 'Москва');

    expect((await refundItems(buyer, orderId, [{ product_id: p1, qty: 1 }])).status).toBe(403);
    expect((await refundItems(support, orderId, [{ product_id: p1, qty: 1 }])).status).toBe(403);
    expect((await refundItems(mgrSpb, orderId, [{ product_id: p1, qty: 1 }])).status).toBe(404);

    expect((await refundItems(admin, orderId, [{ product_id: p1, qty: 1 }])).status).toBe(200);
  });

  test('cancel after partial refund refunds only the rest', async () => {
    const n = ++seq;
    const admin = await createUser(`cancad${n}@test.ru`, 'admin', 'Москва');
    const buyer = await createUser(`cancby${n}@test.ru`);
    const product = await createProduct(admin, 'Блокнот', 10000, 5);
    await addToCart(buyer, product, 2);
    const order = await checkout(buyer);
    const orderId = order.body.id;
    await payOrder(buyer, orderId, CARD);

    // частичный возврат 1 шт: 10000 на склад, 10000 возвращено
    await refundItems(admin, orderId, [{ product_id: product, qty: 1 }]);
    expect((await request(app).get('/products')).body.find((p: any) => p.id === product).stock).toBe(4);

    const res = await cancelOrder(buyer, orderId, 'отмена после частичного возврата');
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([
      { provider: 'card', amount_cents: 10000, currency: 'RUB', reason: 'отмена после частичного возврата' },
    ]);

    // на склад вернулась только оставшаяся позиция (3 + 1 = 4 было после частичного возврата)
    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === product).stock).toBe(5);
  });

  test('cancelled order cannot be refunded, reason is required', async () => {
    const { admin, buyer, p1, orderId } = await createPaidTwoItemOrder();
    await payOrder(buyer, orderId, CARD);
    await cancelOrder(buyer, orderId, 'отмена');

    expect((await refundItems(admin, orderId, [{ product_id: p1, qty: 1 }])).status).toBe(400);

    const noReason = await request(app)
      .post(`/orders/${orderId}/refund`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ items: [{ product_id: p1, qty: 1 }] });
    expect(noReason.status).toBe(400);
  });
});

describe('regions', () => {
  test('users get a region at registration', async () => {
    const res = await request(app)
      .post('/register')
      .send({ email: 'rguser1@test.ru', password: 'secret123', region: 'Казань' });
    expect(res.status).toBe(201);
    expect(res.body.user.region).toBe('Казань');

    const noRegion = await request(app)
      .post('/register')
      .send({ email: 'rguser2@test.ru', password: 'secret123' });
    expect(noRegion.status).toBe(201);
    expect(noRegion.body.user.region).toBeNull();

    const bad = await request(app)
      .post('/register')
      .send({ email: 'rguser3@test.ru', password: 'secret123', region: '   ' });
    expect(bad.status).toBe(400);
  });

  test('checkout requires delivery region and address', async () => {
    const admin = await createUser('rgchk-admin@test.ru', 'admin', 'Москва');
    const buyer = await createUser('rgchk-buyer@test.ru');
    const product = await createProduct(admin, 'Кружка', 50000, 5);
    await addToCart(buyer, product, 1);

    const noDelivery = await request(app)
      .post('/orders')
      .set('Authorization', `Bearer ${buyer}`)
      .send({});
    expect(noDelivery.status).toBe(400);

    const onlyRegion = await request(app)
      .post('/orders')
      .set('Authorization', `Bearer ${buyer}`)
      .send({ delivery_region: 'Москва' });
    expect(onlyRegion.status).toBe(400);
  });

  test('order stores delivery region and address', async () => {
    const { buyer, orderId } = await createNewOrder('Казань');
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(orders.body[0].id).toBe(orderId);
    expect(orders.body[0].delivery_region).toBe('Казань');
    expect(orders.body[0].delivery_address).toBe('ул. Тверская, 1');
  });

  test('manager and admin see only orders of their region, buyer sees own everywhere', async () => {
    const buyer = await createUser('rgvis-buyer@test.ru');
    const adminMsk = await createUser('rgvis-admin@test.ru', 'admin', 'Москва');
    const mgrMsk = await createUser('rgvis-mgr@test.ru', 'manager', 'Москва');
    const mgrSpb = await createUser('rgvis-mgr2@test.ru', 'manager', 'Санкт-Петербург');
    const product = await createProduct(adminMsk, 'Сувенир', 50000, 10);

    await addToCart(buyer, product, 1);
    await checkout(buyer, 'Москва');
    await addToCart(buyer, product, 1);
    await checkout(buyer, 'Санкт-Петербург');

    const msk = await request(app).get('/orders').set('Authorization', `Bearer ${adminMsk}`);
    expect(msk.status).toBe(200);
    expect(msk.body).toHaveLength(1);
    expect(msk.body[0].delivery_region).toBe('Москва');

    const mskMgr = await request(app).get('/orders').set('Authorization', `Bearer ${mgrMsk}`);
    expect(mskMgr.body).toHaveLength(1);
    expect(mskMgr.body[0].delivery_region).toBe('Москва');

    const spbMgr = await request(app).get('/orders').set('Authorization', `Bearer ${mgrSpb}`);
    expect(spbMgr.body).toHaveLength(1);
    expect(spbMgr.body[0].delivery_region).toBe('Санкт-Петербург');

    // покупатель видит свои заказы независимо от региона доставки
    const own = await request(app).get('/orders').set('Authorization', `Bearer ${buyer}`);
    expect(own.body).toHaveLength(2);
  });

  test('admin and manager can cancel only orders of their region', async () => {
    const msk = await createNewOrder('Москва');
    const spb = await createNewOrder('Санкт-Петербург');
    await payOrder(msk.buyer, msk.orderId, CARD);
    await payOrder(spb.buyer, spb.orderId, CARD);

    const spbManager = await createUser('rgcancel-mgr@test.ru', 'manager', 'Санкт-Петербург');
    const mskManager = await createUser('rgcancel-mgr2@test.ru', 'manager', 'Москва');

    // чужой регион — отмена недоступна
    expect((await cancelOrder(msk.admin, spb.orderId, 'x')).status).toBe(404);
    expect((await cancelOrder(spbManager, msk.orderId, 'x')).status).toBe(404);

    // свой регион — админ и менеджер могут отменить чужой заказ
    const byAdmin = await cancelOrder(msk.admin, msk.orderId, 'решение администрации');
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body.refunds).toHaveLength(1);

    const byManager = await cancelOrder(spbManager, spb.orderId, 'решение менеджера');
    expect(byManager.status).toBe(200);
    expect(byManager.body.refunds).toHaveLength(1);
  });

  test('support sees payments only of their region', async () => {
    const msk = await createNewOrder('Москва');
    const spb = await createNewOrder('Санкт-Петербург');
    await payOrder(msk.buyer, msk.orderId, CARD);
    await payOrder(spb.buyer, spb.orderId, CARD);

    const supMsk = await createUser('rgpay-sup1@test.ru', 'support', 'Москва');
    const supSpb = await createUser('rgpay-sup2@test.ru', 'support', 'Санкт-Петербург');

    const listMsk = await request(app).get('/payments').set('Authorization', `Bearer ${supMsk}`);
    expect(listMsk.status).toBe(200);
    expect(listMsk.body).toHaveLength(1);
    expect(listMsk.body[0].order_id).toBe(msk.orderId);

    const listSpb = await request(app).get('/payments').set('Authorization', `Bearer ${supSpb}`);
    expect(listSpb.status).toBe(200);
    expect(listSpb.body).toHaveLength(1);
    expect(listSpb.body[0].order_id).toBe(spb.orderId);
  });
});

describe('roles: manager and support', () => {
  test('register accepts manager and support roles, unknown role rejected', async () => {
    expect(await createUser('mgr1@test.ru', 'manager')).toBeTruthy();
    expect(await createUser('sup1@test.ru', 'support')).toBeTruthy();

    const bad = await request(app)
      .post('/register')
      .send({ email: 'x1@test.ru', password: 'secret123', role: 'hacker' });
    expect(bad.status).toBe(400);
  });

  test('manager sees orders of their region, buyer still sees only own', async () => {
    const first = await createNewOrder();
    const second = await createNewOrder();
    const manager = await createUser('mgr2@test.ru', 'manager', 'Москва');

    const own = await request(app).get('/orders').set('Authorization', `Bearer ${first.buyer}`);
    expect(own.status).toBe(200);
    expect(own.body).toHaveLength(1);
    expect(own.body[0].id).toBe(first.orderId);

    const all = await request(app).get('/orders').set('Authorization', `Bearer ${manager}`);
    expect(all.status).toBe(200);
    expect(all.body).toHaveLength(2);
    expect(new Set(all.body.map((o: any) => o.user_id)).size).toBe(2);
  });

  test('admin can cancel paid order of their region, buyer is notified about refund', async () => {
    const { admin, buyer, productId, orderId } = await createNewOrder();
    expect((await payOrder(buyer, orderId, CARD)).status).toBe(200);

    const res = await cancelOrder(admin, orderId, 'покупатель запросил возврат');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toEqual([{ provider: 'card', amount_cents: 4500000, currency: 'RUB', reason: 'покупатель запросил возврат' }]);

    const products = await request(app).get('/products');
    expect(products.body.find((p: any) => p.id === productId).stock).toBe(3);

    // уведомление получает владелец заказа, а не админ
    const notifications = getSentNotifications(userIdFromToken(buyer));
    expect(notifications).toHaveLength(1);
    expect(notifications[0].text).toContain('Возврат 4500000 RUB');
    expect(notifications[0].text).toContain('причина: покупатель запросил возврат');

    expect((await cancelOrder(admin, orderId)).status).toBe(400);
  });

  test('admin can cancel unpaid order of another user in their region', async () => {
    const { admin, orderId } = await createNewOrder();
    const res = await cancelOrder(admin, orderId);
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
  });

  test('support sees payments but cannot touch other users orders', async () => {
    const first = await createNewOrder();
    const second = await createNewOrder();
    const support = await createUser('sup2@test.ru', 'support', 'Москва');

    await payOrder(first.buyer, first.orderId, CARD);
    const created = await createPayPalPayment(second.buyer, second.orderId);
    await executePayPal(second.buyer, second.orderId, {
      payment_id: created.body.payment_id,
      payer_id: PAYER_ID,
    });

    const list = await request(app).get('/payments').set('Authorization', `Bearer ${support}`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    expect(list.body[0]).toMatchObject({
      order_id: first.orderId,
      provider: 'card',
      amount_cents: 4500000,
      currency: 'RUB',
      order_status: 'paid',
    });
    expect(list.body[1]).toMatchObject({ provider: 'paypal', currency: 'RUB' });
    expect(list.body[0].refunds).toEqual([]);

    // чужие заказы поддержка не отменяет
    expect((await cancelOrder(support, first.orderId)).status).toBe(404);
    // и возвратов после попытки не появилось
    const listAgain = await request(app).get('/payments').set('Authorization', `Bearer ${support}`);
    expect(listAgain.body[0].refunds).toEqual([]);
  });

  test('support cannot refund even own paid order', async () => {
    const admin = await createUser('sadmin@test.ru', 'admin');
    const support = await createUser('sup3@test.ru', 'support');
    const product = await createProduct(admin, 'Тостер', 200000, 3);
    await addToCart(support, product, 1);
    const order = await checkout(support);
    await payOrder(support, order.body.id, CARD);

    const res = await cancelOrder(support, order.body.id);
    expect(res.status).toBe(403);

    // заказ остался оплаченным, возврата нет
    const orders = await request(app).get('/orders').set('Authorization', `Bearer ${support}`);
    expect(orders.body[0].status).toBe('paid');
    expect(orders.body[0].refunds).toEqual([]);
  });

  test('support can cancel own unpaid order (no refund involved)', async () => {
    const admin = await createUser('sadmin2@test.ru', 'admin');
    const support = await createUser('sup4@test.ru', 'support');
    const product = await createProduct(admin, 'Чайник', 100000, 3);
    await addToCart(support, product, 1);
    const order = await checkout(support);

    const res = await cancelOrder(support, order.body.id);
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
  });

  test('payments list is for support and admin only', async () => {
    const { buyer, orderId } = await createNewOrder();
    await payOrder(buyer, orderId, CARD);

    const anon = await request(app).get('/payments');
    expect(anon.status).toBe(401);

    const asBuyer = await request(app).get('/payments').set('Authorization', `Bearer ${buyer}`);
    expect(asBuyer.status).toBe(403);

    const manager = await createUser('pmgr@test.ru', 'manager', 'Москва');
    const asManager = await request(app).get('/payments').set('Authorization', `Bearer ${manager}`);
    expect(asManager.status).toBe(403);

    const admin = await createUser('padmin@test.ru', 'admin', 'Москва');
    const asAdmin = await request(app).get('/payments').set('Authorization', `Bearer ${admin}`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body).toHaveLength(1);
    expect(asAdmin.body[0]).toMatchObject({
      order_id: orderId,
      provider: 'card',
      amount_cents: 4500000,
      currency: 'RUB',
      order_status: 'paid',
    });
  });
});

describe('order visibility', () => {
  test('buyer sees only own orders, admin sees orders of their region', async () => {
    const admin = await createUser('admin@test.ru', 'admin', 'Москва');
    const first = await createUser('first@test.ru');
    const second = await createUser('second@test.ru');
    const product = await createProduct(admin, 'Лампа', 90000, 10);

    await addToCart(first, product, 1);
    await addToCart(second, product, 2);
    await checkout(first);
    await checkout(second);

    const own = await request(app).get('/orders').set('Authorization', `Bearer ${first}`);
    expect(own.status).toBe(200);
    expect(own.body).toHaveLength(1);

    const all = await request(app).get('/orders').set('Authorization', `Bearer ${admin}`);
    expect(all.status).toBe(200);
    expect(all.body).toHaveLength(2);
    expect(new Set(all.body.map((o: any) => o.user_id)).size).toBe(2);
  });

  test('order list requires authentication', async () => {
    const res = await request(app).get('/orders');
    expect(res.status).toBe(401);
  });
});
