const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');

const schema = 'shop_test_' + randomUUID().replaceAll('-', '');
const setup = new Pool({ connectionString: process.env.DATABASE_URL });
process.env.PGOPTIONS = '-c search_path=' + schema;
const { db, initialize, app } = require('../dist/server');
let server, base, admin, alice, bob;

async function request(method, path, status, token, body) {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body)
  });
  const data = await response.text();
  if (status !== null) assert.equal(response.status, status, method + ' ' + path + ' ' + data);
  return status === null ? response.status : data && JSON.parse(data);
}
const deliveryAddress = { region: 'Москва', street: 'Лесная, 1' };
async function account(email, region = deliveryAddress.region) {
  const credentials = { email, password: 'testing123' };
  const user = await request('POST', '/auth/register', 201, null, { ...credentials, region, role: 'admin' });
  assert.equal(user.role, 'buyer');
  return (await request('POST', '/auth/login', 200, null, credentials)).token;
}
const product = (stock, price = 12_999, currency) => request('POST', '/products', 201, admin, { name: 'Чай', price, stock, currency });
const cart = (token, id, quantity) => request('PUT', '/cart/' + id, 204, token, { quantity });
const checkout = (token, status = 201) => request('POST', '/orders', status, token, { deliveryAddress });

test('Региональные права определяются адресом заказа и регионом сотрудника', async () => {
  const region = 'Север';
  const other = 'Юг';
  const buyer = await account('regional-buyer@example.com', other);
  const staff = {};
  for (const role of ['manager','admin','support']) {
    const email = 'regional-' + role + '@example.com';
    staff[role] = await account(email, region);
    await db.query('UPDATE users SET role=$1 WHERE email=$2', [role,email]);
  }
  await request('POST', '/auth/register', 400, null, { email: 'missing@example.com', password: 'testing123' });
  const p = await product(5);
  const place = async (token, destination) => {
    await cart(token, p.id, 1);
    return request('POST', '/orders', 201, token, { deliveryAddress: { region: destination, street: 'Полевая, 2' } });
  };
  await cart(buyer, p.id, 1);
  await request('POST', '/orders', 400, buyer, { region });
  await request('POST', '/orders', 400, buyer, { deliveryAddress: { region: ' ' } });
  const north = await place(buyer, region);
  const south = await place(buyer, other);
  const adminLocal = await place(staff.admin, region);
  const managerAway = await place(staff.manager, other);
  const adminAway = await place(staff.admin, other);
  assert.equal(north.delivery_region, region);
  assert.deepEqual(north.delivery_address, { region, street: 'Полевая, 2' });
  const ids = async token => (await request('GET', '/orders', 200, token)).map(o => o.id);
  assert.deepEqual(await ids(buyer), [south.id,north.id]);
  assert.deepEqual(await ids(staff.support), []);
  for (const token of [staff.manager,staff.admin]) {
    assert.deepEqual(await ids(token), [adminLocal.id,north.id]);
    for (const order of [south,managerAway,adminAway])
      await request('POST', '/orders/' + order.id + '/cancel', 404, token, { reason: 'Отмена', region: other });
  }
  for (const order of [north,south])
    await request('POST', '/orders/' + order.id + '/pay', 200, buyer, { cardToken: 'test_approved' });
  for (const token of [staff.support,staff.admin]) {
    const payments = await request('GET', '/payments?region=' + encodeURIComponent(other), 200, token);
    assert.deepEqual(payments.map(p => p.order_id), [north.id]);
  }
  for (const action of ['start-assembly','deliver'])
    await request('POST', '/orders/' + south.id + '/' + action, 409, staff.admin);
  await request('POST', '/orders/' + north.id + '/cancel', 403, staff.support, { reason: 'Отмена' });
  const result = await request('POST', '/orders/' + north.id + '/cancel', 200, staff.manager, { reason: 'Отмена' });
  assert.equal(result.refund.amount, north.total);
  await request('POST', '/orders/' + adminLocal.id + '/cancel', 200, staff.admin, { reason: 'Отмена' });
  await request('POST', '/orders/' + south.id + '/cancel', 200, buyer, { reason: 'Отмена' });
});

test('Порог скидки строгий, SALE20 даёт большую скидку, платёж и возврат используют итог', async () => {
  const buyer = await account('discounts@example.com');
  for (const [price, quantity, promoCode, discount] of [
    [250000, 2, undefined, 0],
    [500005, 1, undefined, 50001],
    [300000, 2, 'SALE20', 120000],
    [20000, 1, 'SALE20', 4000]
  ]) {
    const p = await product(quantity, price);
    await cart(buyer, p.id, quantity);
    const order = await request('POST', '/orders', 201, buyer, { promoCode, deliveryAddress });
    const total = price * quantity - discount;
    assert.equal(order.subtotal, price * quantity);
    assert.equal(order.discount, discount);
    assert.equal(order.total, total);
    const [listed] = await request('GET', '/orders', 200, buyer);
    assert.deepEqual(listed, order);
    const path = '/orders/' + order.id;
    const paid = await request('POST', path + '/pay', 200, buyer, { cardToken: 'test_approved' });
    assert.equal(paid.amount, total);
    const [payment] = await request('GET', '/payments', 200, admin);
    assert.equal(payment.amount, total);
    const { refund } = await request('POST', path + '/cancel', 200, buyer, { reason: 'Ошибка заказа' });
    assert.equal(refund.amount, total);
  }
});

test('Минимум для PayPal проверяется после скидки', async () => {
  const buyer = await account('minimum-discount@example.com');
  const p = await product(1, 249, 'EUR');
  await cart(buyer, p.id, 1);
  const order = await request('POST', '/orders', 201, buyer, { promoCode: 'SALE20', deliveryAddress });
  assert.equal(order.total, 199);
  await request('POST', '/orders/' + order.id + '/pay', 422, buyer, { method: 'paypal', approvalId: 'paypal_approved' });
});
const stock = async id => (await request('GET', '/products', 200)).find(p => p.id === id).stock;

before(async () => {
  await setup.query('CREATE SCHEMA ' + schema);
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, schema);
  await initialize();
  server = app.listen(Number(process.env.PORT), '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  admin = await account('admin@example.com');
  await db.query("UPDATE users SET role='admin' WHERE email='admin@example.com'");
  alice = await account('alice@example.com');
  bob = await account('bob@example.com');
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await db.end();
  await setup.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await setup.end();
});
test('Регистрация, вход и права на каталог', async () => {
  await request('POST', '/auth/register', 409, null, { email: 'ALICE@example.com', password: '12345678', region: 'Москва' });
  await request('POST', '/auth/login', 401, null, { email: 'alice@example.com', password: 'incorrect' });
  await request('GET', '/orders', 401);
  await request('POST', '/products', 403, alice, { name: 'X', price: 1, stock: 1 });
  await request('POST', '/products', 400, admin, { name: 'X', price: 1.5, stock: 1 });
});
test('Корзина, атомарное оформление, история и оплата картой', async () => {
  const a = await product(5), b = await product(1, 23);
  await cart(alice, a.id, 4);
  await cart(alice, a.id, 2);
  await cart(alice, b.id, 2);
  await checkout(alice, 409);
  assert.equal(await stock(a.id), 5);
  assert.equal((await request('GET', '/cart', 200, alice)).length, 2);
  assert.deepEqual(await request('GET', '/cart', 200, bob), []);
  await cart(alice, b.id, 0);
  assert.equal((await request('GET', '/cart', 200, alice)).length, 1);
  await cart(alice, b.id, 1);
  const order = await checkout(alice);
  assert.equal(order.total, 26021);
  assert.equal(await stock(a.id), 3);
  assert.equal(await stock(b.id), 0);
  await checkout(alice, 409);
  assert.deepEqual(await request('GET', '/cart', 200, alice), []);
  const path = '/orders/' + order.id;
  await request('POST', path + '/pay', 404, bob, { cardToken: 'test_approved' });
  await request('POST', path + '/cancel', 404, bob);
  await request('POST', path + '/pay', 402, alice, { cardToken: 'test_declined' });
  assert.equal((await request('GET', '/orders', 200, alice))[0].status, 'pending');
  await request('POST', path + '/pay', 200, alice, { cardToken: 'test_approved' });
  await request('POST', path + '/pay', 409, alice, { cardToken: 'test_approved' });
  assert.deepEqual(await request('GET', '/orders', 200, bob), []);
  assert.deepEqual((await request('GET', '/orders', 200, admin))[0], { ...order, status: 'paid', paid_amount: order.total, payment_method: 'card' });
});
test('Выбор PayPal, отказ и повторная попытка', async () => {
  const p = await product(1);
  await cart(alice, p.id, 1);
  const order = await checkout(alice);
  const path = '/orders/' + order.id + '/pay';
  const approved = { method: 'paypal', approvalId: 'paypal_approved' };
  await request('POST', path, 404, bob, approved);
  await request('POST', path, 400, alice, { method: 'cash', cardToken: 'test_approved' });
  await request('POST', path, 400, alice, { method: 'paypal', cardToken: 'test_approved' });
  await request('POST', path, 402, alice, { method: 'paypal', approvalId: 'paypal_declined' });
  const [pending] = await request('GET', '/orders', 200, alice);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.payment_method, null);
  await request('POST', path, 200, alice, approved);
  await request('POST', path, 409, alice, { method: 'card', cardToken: 'test_approved' });
  const [paid] = await request('GET', '/orders', 200, alice);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.payment_method, 'paypal');
});
test('Одновременная покупка последней единицы и однократный возврат остатка', async () => {
  const p = await product(1);
  await Promise.all([cart(alice, p.id, 1), cart(bob, p.id, 1)]);
  const results = await Promise.all([checkout(alice, null), checkout(bob, null)]);
  assert.deepEqual([...results].sort(), [201, 409]);
  const winner = results[0] === 201 ? alice : bob;
  const loser = winner === alice ? bob : alice;
  const [order] = await request('GET', '/orders', 200, winner);
  assert.equal(await stock(p.id), 0);
  const path = '/orders/' + order.id + '/cancel';
  const cancel = () => request('POST', path, null, winner, { reason: 'Изменились планы' });
  assert.deepEqual((await Promise.all([cancel(), cancel()])).sort(), [200, 409]);
  assert.equal(await stock(p.id), 1);
  await request('POST', '/orders/' + order.id + '/pay', 409, winner, { cardToken: 'test_approved' });
  const next = await checkout(loser);
  const actions = await Promise.all([
    request('POST', '/orders/' + next.id + '/pay', null, loser, { cardToken: 'test_approved' }),
    request('POST', '/orders/' + next.id + '/cancel', null, loser, { reason: 'Изменились планы' })
  ]);
  assert.ok([200, 409].includes(actions[0]));
  assert.equal(actions[1], 200);
  assert.equal(await stock(p.id), 1);
  const refunds = await db.query('SELECT order_id FROM refunds WHERE order_id IN ($1,$2)', [order.id,next.id]);
  assert.deepEqual(refunds.rows, actions[0] === 200 ? [{ order_id: next.id }] : []);
  const orders = await request('GET', '/orders', 200, admin);
  assert.equal(orders.find(o => o.id === order.id).status, 'cancelled');
  assert.equal(orders.find(o => o.id === next.id).status, 'cancelled');
});

for (const method of ['card', 'paypal']) {
  test('Однократный возврат и уведомление при оплате через ' + method, async () => {
    const a = await product(5, 4999), b = await product(1, 21);
    await cart(alice, a.id, 2);
    await cart(alice, b.id, 1);
    const order = await checkout(alice);
    const path = '/orders/' + order.id;
    const payment = method === 'card' ? { cardToken: 'test_approved' } : { method, approvalId: 'paypal_approved' };
    const paid = await request('POST', path + '/pay', 200, alice, payment);
    await request('POST', path + '/cancel', 404, bob);
    const reason = 'Выбрала другой товар';
    const cancel = () => request('POST', path + '/cancel', null, alice, { reason });
    assert.deepEqual((await Promise.all([cancel(), cancel()])).sort(), [200,409]);
    const { rows } = await db.query('SELECT provider,amount,reference,reason FROM refunds WHERE order_id=$1', [order.id]);
    assert.deepEqual(rows, [{ provider: method, amount: '10019', reference: method + '-refund-payment-' + paid.payment_id, reason }]);
    assert.equal(await stock(a.id), 5);
    assert.equal(await stock(b.id), 1);
    await request('POST', path + '/deliver', 409, admin);
    const notices = await request('GET', '/notifications', 200, alice);
    assert.deepEqual(notices.filter(n => n.order_id === order.id),
      [{ order_id: order.id, message: `Заказ №${order.id} отменён. Возвращено 10019 коп. Причина: ${reason}` }]);
    assert.ok(!(await request('GET', '/notifications', 200, bob)).some(n => n.order_id === order.id));
  });
}
test('Доставку отмечает администратор, после доставки отмена закрыта', async () => {
  const p = await product(1);
  await cart(alice, p.id, 1);
  const order = await checkout(alice);
  const path = '/orders/' + order.id;
  await request('POST', path + '/deliver', 409, admin);
  await request('POST', path + '/pay', 200, alice, { cardToken: 'test_approved' });
  await request('POST', path + '/deliver', 403, alice);
  assert.deepEqual(await request('POST', path + '/deliver', 200, admin), { id: order.id, status: 'delivered' });
  await request('POST', path + '/cancel', 409, alice);
  await request('POST', path + '/cancel', 409, admin);
  assert.equal((await request('GET', '/orders', 200, alice))[0].status, 'delivered');
  assert.equal(await stock(p.id), 0);
  assert.equal((await db.query('SELECT order_id FROM refunds WHERE order_id=$1', [order.id])).rowCount, 0);
  assert.ok(!(await request('GET', '/notifications', 200, alice)).some(n => n.order_id === order.id));
});

test('Смешанная корзина отклоняется без создания заказа и списания остатков', async () => {
  await request('POST', '/products', 400, admin, { name: 'Чай', price: 99, stock: 1, currency: 'GBP' });
  const rub = await product(1), usd = await product(1, 120, 'USD');
  assert.equal(rub.currency, 'RUB');
  await cart(bob, rub.id, 1);
  await cart(bob, usd.id, 1);
  const before = await request('GET', '/orders', 200, bob);
  await checkout(bob, 409);
  assert.deepEqual(await request('GET', '/orders', 200, bob), before);
  assert.deepEqual((await request('GET', '/cart', 200, bob)).map(p => p.currency), ['RUB','USD']);
  assert.equal(await stock(rub.id), 1);
  assert.equal(await stock(usd.id), 1);
  await cart(bob, usd.id, 0);
  assert.equal((await checkout(bob)).currency, 'RUB');
});

for (const [currency, method] of [['USD','card'], ['EUR','paypal']]) {
  test(`Оплата и возврат через ${method} сохраняют валюту заказа ${currency}`, async () => {
    const p = await product(2, 575, currency);
    await cart(alice, p.id, 2);
    const order = await checkout(alice);
    assert.equal(order.currency, currency);
    await db.query("UPDATE products SET currency='RUB',price=1 WHERE id=$1", [p.id]);
    const path = '/orders/' + order.id;
    const credentials = method === 'card' ? { cardToken: 'test_approved' } : { approvalId: 'paypal_approved' };
    const paid = await request('POST', path + '/pay', 200, alice, { method, ...credentials, currency: 'RUB' });
    assert.equal(paid.currency, currency);
    assert.equal(paid.amount, 1150);
    const { refund } = await request('POST', path + '/cancel', 200, alice, { reason: 'Ошибка заказа' });
    assert.equal(refund.currency, currency);
    assert.equal(refund.amount, 1150);
    assert.equal(refund.provider, method);
    assert.equal((await request('GET', '/orders', 200, alice))[0].currency, currency);
    assert.equal((await db.query('SELECT currency FROM refunds WHERE order_id=$1', [order.id])).rows[0].currency, currency);
  });
}

test('Права менеджера, поддержки и администратора на заказы и платежи', async () => {
  const manager = await account('manager@example.com');
  const support = await account('support@example.com');
  await db.query("UPDATE users SET role='manager' WHERE email='manager@example.com'");
  await db.query("UPDATE users SET role='support' WHERE email='support@example.com'");
  const p = await product(3, 220, 'EUR');
  await cart(alice, p.id, 2);
  await cart(support, p.id, 1);
  const order = await checkout(alice);
  const second = await checkout(support);
  const all = await request('GET', '/orders', 200, manager);
  assert.deepEqual(all, await request('GET', '/orders', 200, admin));
  assert.ok(all.some(o => o.id === order.id) && all.some(o => o.id === second.id));
  assert.ok(!(await request('GET', '/orders', 200, alice)).some(o => o.id === second.id));
  assert.deepEqual((await request('GET', '/orders', 200, support)).map(o => o.id), [second.id]);
  const path = '/orders/' + order.id;
  const pay = { method: 'paypal', approvalId: 'paypal_approved' };
  await request('POST', path + '/pay', 404, admin, pay);
  const paid = await request('POST', path + '/pay', 200, alice, pay);
  await request('GET', '/payments', 401);
  await request('GET', '/payments', 403, alice);
  await request('GET', '/payments', 403, manager);
  const payments = await request('GET', '/payments', 200, support);
  assert.ok(!payments.some(payment => payment.order_id === second.id));
  assert.deepEqual(payments.find(payment => payment.order_id === order.id),
    { payment_id: paid.payment_id, order_id: order.id, payment_method: 'paypal', currency: 'EUR', amount: 440, refunded: false, refunded_amount: 0 });
  await request('POST', path + '/cancel', 400, manager);
  await request('POST', path + '/cancel', 403, support);
  await request('POST', '/orders/' + second.id + '/pay', 200, support, pay);
  await request('POST', '/orders/' + second.id + '/cancel', 403, support);
  assert.equal(await stock(p.id), 0);
  const { refund } = await request('POST', path + '/cancel', 200, admin, { reason: 'По просьбе покупателя' });
  assert.equal(refund.reason, 'По просьбе покупателя');
  assert.equal(refund.amount, 440);
  assert.equal(refund.provider, 'paypal');
  assert.equal(await stock(p.id), 2);
  assert.ok((await request('GET', '/notifications', 200, alice)).some(n => n.order_id === order.id));
  assert.ok(!(await request('GET', '/notifications', 200, admin)).some(n => n.order_id === order.id));
  assert.equal((await request('GET', '/payments', 200, support)).find(p => p.order_id === order.id).refunded, true);
});

for (const [currency, minimum] of [['RUB', 10000], ['USD', 200], ['EUR', 200]]) {
  test('Минимальная сумма оплаты в ' + currency, async () => {
    const payments = [{ cardToken: 'test_approved' }, { method: 'paypal', approvalId: 'paypal_approved' }];
    const cheap = await product(1, minimum - 1, currency);
    await cart(alice, cheap.id, 1);
    const below = await checkout(alice);
    for (const payment of payments) {
      await request('POST', '/orders/' + below.id + '/pay', 422, alice, payment);
    }
    const [pending] = await request('GET', '/orders', 200, alice);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.payment_method, null);
    const half = await product(4, minimum / 2, currency);
    for (const payment of payments) {
      await cart(alice, half.id, 2);
      const exact = await checkout(alice);
      const paid = await request('POST', '/orders/' + exact.id + '/pay', 200, alice, payment);
      assert.equal(paid.amount, minimum);
    }
  });
}

for (const status of ['pending', 'paid']) {
  test('Начало сборки блокирует отмену заказа в статусе ' + status, async () => {
    const p = await product(1);
    await cart(alice, p.id, 1);
    const order = await checkout(alice);
    assert.equal(order.assembly_started, false);
    const path = '/orders/' + order.id;
    if (status === 'paid') await request('POST', path + '/pay', 200, alice, { cardToken: 'test_approved' });
    for (const body of [undefined, { reason: '  ' }, { reason: 7 }])
      await request('POST', path + '/cancel', 400, alice, body);
    await request('POST', path + '/start-assembly', 403, alice);
    assert.deepEqual(await request('POST', path + '/start-assembly', 200, admin),
      { id: order.id, status, assembly_started: true });
    for (const token of [alice, admin])
      await request('POST', path + '/cancel', 409, token, { reason: 'Ошибка заказа' });
    const [current] = await request('GET', '/orders', 200, alice);
    assert.equal(current.assembly_started, true);
    assert.equal(current.status, status);
    assert.equal(await stock(p.id), 0);
    assert.ok(!(await request('GET', '/notifications', 200, alice)).some(n => n.order_id === order.id));
    assert.equal((await db.query('SELECT order_id FROM refunds WHERE order_id=$1', [order.id])).rowCount, 0);
  });
}
test('Одновременная отмена и начало сборки неоплаченного заказа', async () => {
  const p = await product(1);
  await cart(alice, p.id, 1);
  const order = await checkout(alice);
  const path = '/orders/' + order.id;
  const reason = 'Дублирующий заказ';
  const results = await Promise.all([
    request('POST', path + '/cancel', null, alice, { reason }),
    request('POST', path + '/start-assembly', null, admin)
  ]);
  assert.deepEqual([...results].sort(), [200, 409]);
  const cancelled = results[0] === 200;
  const [current] = await request('GET', '/orders', 200, alice);
  assert.equal(current.status, cancelled ? 'cancelled' : 'pending');
  assert.equal(current.assembly_started, !cancelled);
  assert.equal(await stock(p.id), cancelled ? 1 : 0);
});

for (const complete of [false, true]) {
  test('Возврат нескольких платежей при ' + (complete ? 'полной' : 'частичной') + ' оплате', async () => {
    const p = await product(1, 1000, 'USD');
    await cart(alice, p.id, 1);
    const order = await request('POST', '/orders', 201, alice, { promoCode: 'SALE20', deliveryAddress });
    assert.equal(order.total, 800);
    const path = '/orders/' + order.id;
    const card = { cardToken: 'test_approved' };
    const paypal = { method: 'paypal', approvalId: 'paypal_approved' };
    for (const amount of [0, -1, 1.5, '20', null])
      await request('POST', path + '/pay', 400, alice, { ...card, amount });
    const first = await request('POST', path + '/pay', 200, alice, { ...card, amount: 1 });
    assert.equal(first.status, 'pending');
    assert.equal(first.remaining, 799);
    await request('POST', path + '/pay', 402, alice, { method: 'paypal', approvalId: 'paypal_declined', amount: 500 });
    const race = () => request('POST', path + '/pay', null, alice, { ...paypal, amount: 500 });
    assert.deepEqual((await Promise.all([race(), race()])).sort(), [200, 409]);
    const [partial] = await request('GET', '/orders', 200, alice);
    assert.equal(partial.paid_amount, 501);
    assert.equal(partial.status, 'pending');
    await request('POST', path + '/deliver', 409, admin);
    const expected = [['card', 1], ['paypal', 500]];
    if (complete) {
      const last = await request('POST', path + '/pay', 200, alice, card);
      assert.equal(last.amount, 299);
      assert.equal(last.remaining, 0);
      assert.equal(last.status, 'paid');
      await request('POST', path + '/pay', 409, alice, { ...card, amount: 1 });
      expected.push(['card', 299]);
    }
    const reason = 'Отмена покупки';
    const { refunds } = await request('POST', path + '/cancel', 200, alice, { reason });
    assert.deepEqual(refunds.map(r => [r.provider,r.amount]), expected);
    assert.ok(refunds.every(r => r.currency === 'USD' && r.reason === reason));
    const payments = (await request('GET', '/payments', 200, admin)).filter(p => p.order_id === order.id);
    assert.equal(payments.length, expected.length);
    for (const refund of refunds) {
      const payment = payments.find(p => p.payment_id === refund.payment_id);
      assert.ok(payment.refunded);
      assert.equal(payment.amount, refund.amount);
    }
    assert.equal(await stock(p.id), 1);
    await request('POST', path + '/cancel', 409, alice, { reason });
  });
}

test('Возврат позиций по региону, со скидкой и распределением по платежам', async () => {
  const manager = await account('returns-manager@example.com');
  const remote = await account('returns-admin@example.com', 'Урал');
  const support = await account('returns-support@example.com');
  await db.query("UPDATE users SET role=$1 WHERE email=$2", ['manager','returns-manager@example.com']);
  await db.query("UPDATE users SET role=$1 WHERE email=$2", ['admin','returns-admin@example.com']);
  await db.query("UPDATE users SET role=$1 WHERE email=$2", ['support','returns-support@example.com']);
  const a = await product(3, 101, 'USD'), b = await product(1, 50, 'USD');
  await cart(alice, a.id, 3);
  await cart(alice, b.id, 1);
  const order = await request('POST', '/orders', 201, alice, { deliveryAddress, promoCode: 'SALE20' });
  assert.equal(order.total, 282);
  const path = '/orders/' + order.id;
  const items = [{ product_id: a.id, quantity: 1 }];
  const submit = (token, status, positions = items) =>
    request('POST', path + '/refunds', status, token, { items: positions, reason: 'Возврат товара' });
  await request('POST', path + '/pay', 200, alice, { cardToken: 'test_approved', amount: 100 });
  await submit(alice, 403);
  await submit(support, 403);
  await submit(remote, 404);
  await submit(admin, 400, []);
  await submit(admin, 400, [items[0],items[0]]);
  await submit(admin, 400, [{ product_id: 2147483647, quantity: 1 }]);
  await submit(manager, 409, [{ product_id: a.id, quantity: 2 }]);
  assert.equal(await stock(a.id), 0);
  const first = await submit(manager, 201);
  assert.equal(first.amount, 81);
  assert.equal(first.currency, 'USD');
  assert.equal(await stock(a.id), 1);
  await submit(admin, 409);
  await request('POST', path + '/pay', 200, alice, { method: 'paypal', approvalId: 'paypal_approved' });
  const next = await submit(admin, 201);
  assert.equal(next.amount, 80);
  assert.deepEqual(next.refunds.map(r => [r.provider,r.amount]), [['card',19],['paypal',61]]);
  const [listed] = await request('GET', '/orders', 200, alice);
  assert.equal(listed.status, 'paid');
  assert.equal(listed.items.find(i => i.product_id === a.id).returned_quantity, 2);
  const payments = (await request('GET', '/payments', 200, admin)).filter(p => p.order_id === order.id);
  assert.deepEqual(payments.map(p => [p.refunded_amount,p.refunded]), [[61,false],[100,true]]);
  const last = await request('POST', path + '/cancel', 200, alice, { reason: 'Отмена остатка' });
  assert.deepEqual(last.refunds.map(r => [r.provider,r.amount]), [['paypal',121]]);
  await submit(admin, 409);
  assert.equal(await stock(a.id), 3);
  assert.equal(await stock(b.id), 1);
});

test('Параллельные возвраты доставленного заказа возвращают последние позиции один раз', async () => {
  const a = await product(1, 137, 'EUR'), b = await product(2, 102, 'EUR');
  await cart(bob, a.id, 1);
  await cart(bob, b.id, 2);
  const order = await request('POST', '/orders', 201, bob, { deliveryAddress, promoCode: 'SALE20' });
  const path = '/orders/' + order.id;
  await request('POST', path + '/pay', 200, bob, { cardToken: 'test_approved' });
  await request('POST', path + '/deliver', 200, admin);
  const submit = () => request('POST', path + '/refunds', null, admin,
    { items: [{ product_id: a.id, quantity: 1 }, { product_id: b.id, quantity: 2 }] });
  assert.deepEqual((await Promise.all([submit(),submit()])).sort(), [201,409]);
  const [payment] = (await request('GET', '/payments', 200, admin)).filter(p => p.order_id === order.id);
  assert.equal(payment.refunded_amount, order.total);
  assert.equal((await request('GET', '/orders', 200, bob))[0].status, 'delivered');
  assert.equal(await stock(a.id), 1);
  assert.equal(await stock(b.id), 2);
});
