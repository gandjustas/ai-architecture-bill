const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const base = process.env.TEST_URL;
const admin = process.env.TEST_ADMIN_TOKEN;
const region = process.env.TEST_REGION || 'москва';
const destination = { region, address: 'ул. Тестовая, 1' };
const cancellation = { reason: 'Ошибка при оформлении' };

test('Возвраты позиций со скидкой через два шлюза, конкуренция и отмена остатка', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const staff = process.env.TEST_MANAGER_TOKEN || admin;
  const product = await request('/products', admin, 'POST',
    { name: randomUUID(), price: 10000, currency: 'RUB', stock: 3 });
  assert.equal(product.status, 201);
  const productId = product.data.id;
  const stock = async () => (await request('/products')).data.find(p => p.id === productId).stock;
  for (const cancel of [true, false]) {
    assert.equal((await request('/cart/' + productId, owner, 'PUT', { quantity: 3 })).status, 204);
    const created = await request('/orders', owner, 'POST', { promoCode: 'SALE20' });
    assert.equal(created.data.total, 24000);
    const url = '/orders/' + created.data.id;
    const submit = (token, quantity) => request(url + '/returns', token, 'POST', {
      items: [{ productId, quantity }], reason: 'Возврат товара', amount: 1
    });
    assert.equal((await request(url + '/pay', owner, 'POST', { cardToken: 'tok_success', amount: 5000 })).status, 200);
    assert.equal((await submit(staff, 1)).status, 409);
    assert.equal((await request(url + '/pay', owner, 'POST', { method: 'paypal', approvalId: 'paypal_success' })).status, 200);
    if (!cancel) assert.equal((await request(url + '/deliver', admin, 'POST')).status, 200);
    assert.equal((await submit(owner, 1)).status, 403);
    const first = await submit(staff, 1);
    assert.equal(first.status, 201);
    assert.equal(first.data.refund.amount, 8000);
    assert.equal(first.data.order.items[0].returnedQuantity, 1);
    assert.equal(first.data.order.status, cancel ? 'paid' : 'delivered');
    assert.equal(await stock(), 1);
    assert.equal((await submit(staff, 3)).status, 409);
    const second = await submit(admin, 1);
    assert.equal(second.data.order.refundedAmount, 16000);
    assert.equal(await stock(), 2);
    if (cancel) {
      const result = await request(url + '/cancel', owner, 'POST', cancellation);
      assert.equal(result.status, 200);
      assert.equal(result.data.refundedAmount, 24000);
    } else {
      const pair = await Promise.all([submit(staff, 1), submit(admin, 1)]);
      assert.deepEqual(pair.map(r => r.status).sort(), [201, 409]);
    }
    assert.equal(await stock(), 3);
    if (process.env.TEST_SUPPORT_TOKEN) {
      const history = await request('/payments', process.env.TEST_SUPPORT_TOKEN);
      const rows = history.data.filter(row => row.orderId === created.data.id);
      assert.equal(rows.length, 2);
      assert.ok(rows.every(row => row.amount === row.refundedAmount));
      assert.deepEqual(rows.find(row => row.method === 'paypal').refunds.map(r => r.amount), [3000, 8000, 8000]);
    }
  }
});

test('Смешанные платежи, переплата и отмена до и после полной оплаты', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const product = await request('/products', admin, 'POST',
    { name: randomUUID(), price: 12500, currency: 'RUB', stock: 1 });
  assert.equal(product.status, 201);
  const id = product.data.id;
  for (const finish of [false, true]) {
    assert.equal((await request('/cart/' + id, owner, 'PUT', { quantity: 1 })).status, 204);
    const order = await request('/orders', owner, 'POST', { promoCode: 'SALE20' });
    assert.equal(order.status, 201);
    assert.equal(order.data.total, 10000);
    assert.equal(order.data.paidAmount, 0);
    const url = '/orders/' + order.data.id;
    const pay = body => request(url + '/pay', owner, 'POST', body);
    const card = { method: 'card', cardToken: 'tok_success', amount: 3000 };
    const paypal = { method: 'paypal', approvalId: 'paypal_success' };
    for (const amount of [0, -1, 1.5, null, '100'])
      assert.equal((await pay({ ...card, amount })).status, 400);
    const first = await pay(card);
    assert.equal(first.data.paidAmount, 3000);
    assert.equal(first.data.status, 'pending');
    assert.equal((await pay({ ...card, cardToken: 'tok_decline' })).status, 402);
    assert.equal((await pay({ ...paypal, amount: 7001 })).status, 409);
    const second = await pay({ ...paypal, amount: 4000 });
    assert.equal(second.data.paidAmount, 7000);
    assert.equal(second.data.status, 'pending');
    assert.equal((await request(url + '/deliver', admin, 'POST')).status, 409);
    if (finish) {
      const results = await Promise.all([pay(card), pay(card)]);
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      const done = results.find(r => r.status === 200).data;
      assert.equal(done.paidAmount, 10000);
      assert.equal(done.status, 'paid');
    }
    const cancelled = await request(url + '/cancel', owner, 'POST', cancellation);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.paidAmount, finish ? 10000 : 7000);
    assert.equal((await request('/products')).data.find(p => p.id === id).stock, 1);
    if (process.env.TEST_SUPPORT_TOKEN) {
      const history = await request('/payments', process.env.TEST_SUPPORT_TOKEN);
      const rows = history.data.filter(p => p.orderId === order.data.id);
      assert.equal(rows.length, finish ? 3 : 2);
      assert.equal(new Set(rows.map(p => p.paymentId)).size, rows.length);
      assert.ok(rows.every(p => p.refundedAt && p.refundReason === cancellation.reason));
      assert.equal(rows.reduce((sum, p) => sum + p.amount, 0), cancelled.data.paidAmount);
    }
  }
});

test('Промокод при оформлении, оплата и возврат со скидкой', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const product = await request('/products', admin, 'POST',
    { name: randomUUID(), price: 300000, currency: 'RUB', stock: 2 });
  assert.equal(product.status, 201);
  const path = '/cart/' + product.data.id;
  assert.equal((await request(path, owner, 'PUT', { quantity: 2 })).status, 204);
  assert.equal((await request('/orders', owner, 'POST', { promoCode: 'UNKNOWN' })).status, 400);
  const created = await request('/orders', owner, 'POST', { promoCode: 'SALE20', total: 1, discount: 599999 });
  assert.equal(created.status, 201);
  assert.equal(created.data.subtotal, 600000);
  assert.equal(created.data.discount, 120000);
  assert.equal(created.data.total, 480000);
  const url = '/orders/' + created.data.id;
  const paid = await request(url + '/pay', owner, 'POST', { method: 'paypal', approvalId: 'paypal_success' });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.total, 480000);
  assert.equal(paid.data.promoCode, 'SALE20');
  const cancelled = await request(url + '/cancel', owner, 'POST', cancellation);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.total, 480000);
  if (process.env.TEST_SUPPORT_TOKEN) {
    const history = await request('/payments', process.env.TEST_SUPPORT_TOKEN);
    assert.equal(history.status, 200);
    const payment = history.data.find(p => p.orderId === created.data.id);
    assert.equal(payment.amount, 480000);
    assert.ok(payment.refundedAt);
    assert.equal(payment.refundReason, cancellation.reason);
  }
});

test('Сборка блокирует отмену до и после оплаты, включая отмену администратором', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const product = await request('/products', admin, 'POST', { name: randomUUID(), price: 12000, stock: 2 });
  assert.equal(product.status, 201);
  const id = product.data.id;
  for (const payFirst of [true, false]) {
    assert.equal((await request('/cart/' + id, owner, 'PUT', { quantity: 1 })).status, 204);
    const order = await request('/orders', owner, 'POST');
    assert.equal(order.status, 201);
    assert.equal(order.data.assemblyStarted, false);
    const path = '/orders/' + order.data.id;
    const pay = () => request(path + '/pay', owner, 'POST', { cardToken: 'tok_success' });
    if (payFirst) assert.equal((await pay()).status, 200);
    assert.equal((await request(path + '/cancel', owner, 'POST')).status, 400);
    assert.equal((await request(path + '/cancel', owner, 'POST', { reason: '  ' })).status, 400);
    assert.equal((await request(path + '/assembly/start', owner, 'POST')).status, 403);
    const started = await request(path + '/assembly/start', admin, 'POST');
    assert.equal(started.status, 200);
    assert.equal(started.data.assemblyStarted, true);
    for (const token of [owner, admin])
      assert.equal((await request(path + '/cancel', token, 'POST', cancellation)).status, 409);
    if (!payFirst) assert.equal((await pay()).status, 200);
    const saved = (await request('/orders', owner)).data.find(o => o.id === order.data.id);
    assert.equal(saved.assemblyStarted, true);
    assert.equal(saved.status, 'paid');
    assert.equal(saved.cancellationReason, null);
  }
  assert.equal((await request('/products')).data.find(p => p.id === id).stock, 0);
});

async function request(path, token, method = 'GET', body) {
  if (path === '/orders' && method === 'POST' && body?.deliveryAddress === undefined)
    body = { deliveryAddress: destination, ...body };
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
  return { status: response.status, data: response.status === 204 ? null : await response.json() };
}

async function buyer() {
  const profile = { email: randomUUID() + '@example.org', password: randomUUID(), region: 'регион покупателя' };
  const created = await request('/register', null, 'POST', { ...profile, role: 'admin' });
  assert.equal(created.status, 201);
  assert.equal(created.data.role, 'buyer');
  const login = await request('/login', null, 'POST', profile);
  assert.equal(login.status, 200);
  return login.data.token;
}

test('Заказы и платежи ограничены регионом доставки, покупатель видит обе доставки', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const other = await buyer();
  const product = await request('/products', admin, 'POST', { name: randomUUID(), price: 10000, stock: 2 });
  assert.equal(product.status, 201);
  const ids = [];
  for (const target of [region.toUpperCase(), 'другой-' + randomUUID()]) {
    assert.equal((await request('/cart/' + product.data.id, owner, 'PUT', { quantity: 1 })).status, 204);
    assert.equal((await request('/orders', owner, 'POST', { deliveryAddress: null })).status, 400);
    const created = await request('/orders', owner, 'POST', {
      deliveryAddress: { ...destination, region: target }, deliveryRegion: 'подмена'
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.deliveryRegion, target.toLowerCase());
    ids.push(created.data.id);
    const result = await request('/orders/' + created.data.id + '/pay', owner, 'POST',
      { cardToken: 'tok_success', amount: 100 });
    assert.equal(result.status, 200);
  }
  const [local, remote] = ids;
  assert.equal((await request('/orders', owner)).data.length, 2);
  assert.deepEqual((await request('/orders', other)).data, []);
  for (const staff of [admin, process.env.TEST_MANAGER_TOKEN].filter(Boolean)) {
    const list = await request('/orders', staff);
    assert.equal(list.status, 200);
    assert.ok(list.data.some(o => o.id === local));
    assert.ok(!list.data.some(o => o.id === remote));
    assert.equal((await request('/orders/' + remote + '/cancel', staff, 'POST', cancellation)).status, 404);
  }
  assert.equal((await request('/orders/' + remote + '/assembly/start', admin, 'POST')).status, 404);
  if (process.env.TEST_SUPPORT_TOKEN) {
    const history = await request('/payments', process.env.TEST_SUPPORT_TOKEN);
    assert.equal(history.status, 200);
    assert.ok(history.data.some(p => p.orderId === local));
    assert.ok(!history.data.some(p => p.orderId === remote));
  }
  const staff = process.env.TEST_MANAGER_TOKEN || admin;
  assert.equal((await request('/orders/' + local + '/cancel', staff, 'POST', cancellation)).status, 200);
  assert.equal((await request('/orders/' + remote + '/cancel', owner, 'POST', cancellation)).status, 200);
});

test('Последний товар, права доступа и конкурирующие переходы заказа', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const tokens = await Promise.all([buyer(), buyer()]);
  const product = await request('/products', admin, 'POST', { name: randomUUID(), price: 12345, stock: 1 });
  assert.equal(product.status, 201);
  const id = product.data.id;
  const stock = async () => (await request('/products')).data.find(p => p.id === id).stock;
  for (const token of tokens) {
    assert.equal((await request('/cart/' + id, token, 'PUT', { quantity: 1 })).status, 204);
  }
  const results = await Promise.all(tokens.map(t => request('/orders', t, 'POST')));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const index = results.findIndex(r => r.status === 201);
  const owner = tokens[index], other = tokens[1-index];
  const order = results[index].data;
  const path = '/orders/' + order.id;
  assert.equal(order.total, 12345);
  assert.equal(await stock(), 0);
  assert.deepEqual((await request('/cart', owner)).data, []);
  assert.equal((await request('/cart', other)).data.length, 1);
  assert.deepEqual((await request('/orders', other)).data, []);
  assert.ok((await request('/orders', admin)).data.some(o => o.id === order.id));
  assert.equal((await request(path + '/cancel', other, 'POST', cancellation)).status, 404);
  assert.equal((await request(path + '/pay', owner, 'POST', { cardToken: 'tok_decline' })).status, 402);
  const [pay, cancel] = await Promise.all([
    request(path + '/pay', owner, 'POST', { cardToken: 'tok_success' }),
    request(path + '/cancel', owner, 'POST', cancellation)
  ]);
  assert.ok([200, 409].includes(pay.status));
  assert.equal(cancel.status, 200);
  assert.equal((await request(path + '/cancel', owner, 'POST', cancellation)).status, 409);
  assert.equal(await stock(), 1);
  const saved = (await request('/orders', owner)).data[0];
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.cancellationReason, cancellation.reason);
});

test('Выбор способа оплаты, смена после отказа и защита от повторной оплаты', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const token = await buyer();
  const product = await request('/products', admin, 'POST', { name: randomUUID(), price: 10000, stock: 3 });
  assert.equal(product.status, 201);
  const card = { method: 'card', cardToken: 'tok_success' };
  const paypal = { method: 'paypal', approvalId: 'paypal_success' };
  async function newOrder() {
    const cart = await request('/cart/' + product.data.id, token, 'PUT', { quantity: 1 });
    assert.equal(cart.status, 204);
    const order = await request('/orders', token, 'POST');
    assert.equal(order.status, 201);
    return body => request('/orders/' + order.data.id + '/pay', token, 'POST', body);
  }
  const first = await newOrder();
  assert.equal((await first({ ...card, method: 'unknown' })).status, 400);
  assert.equal((await first({ ...paypal, cardToken: 'tok_success' })).status, 400);
  assert.equal((await first({ method: 'paypal' })).status, 400);
  assert.equal((await first({ ...card, cardToken: 'tok_decline' })).status, 402);
  const paid = await first(paypal);
  assert.equal(paid.status, 200);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.total, 10000);
  assert.equal((await first(card)).status, 409);

  const second = await newOrder();
  assert.equal((await second({ ...paypal, approvalId: 'paypal_decline' })).status, 402);
  assert.equal((await second(card)).status, 200);
  assert.equal((await second(paypal)).status, 409);

  const third = await newOrder();
  const results = await Promise.all([third(card), third(paypal)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('Оба способа оплаты отклоняют заказ дешевле 100 рублей и оставляют его доступным для отмены', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const product = await request('/products', admin, 'POST',
    { name: randomUUID(), price: 9999, currency: 'RUB', stock: 1 });
  assert.equal(product.status, 201);
  assert.equal((await request('/cart/' + product.data.id, owner, 'PUT', { quantity: 1 })).status, 204);
  const order = await request('/orders', owner, 'POST');
  assert.equal(order.status, 201);
  const path = '/orders/' + order.data.id;
  for (const choice of [
    { method: 'card', cardToken: 'tok_success' },
    { method: 'paypal', approvalId: 'paypal_success' }
  ]) {
    const result = await request(path + '/pay', owner, 'POST', choice);
    assert.equal(result.status, 409);
    assert.match(result.data.error, /100 RUB/);
  }
  assert.equal((await request('/orders', owner)).data[0].status, 'pending');
  assert.equal((await request(path + '/cancel', owner, 'POST', cancellation)).status, 200);
});

test('Возврат обоими способами, однократное восстановление склада и доставка', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const other = await buyer();
  const product = await request('/products', admin, 'POST', { name: randomUUID(), price: 19999, stock: 2 });
  assert.equal(product.status, 201);
  const id = product.data.id;
  const stock = async () => (await request('/products')).data.find(p => p.id === id).stock;
  const card = { method: 'card', cardToken: 'tok_success' };
  const paypal = { method: 'paypal', approvalId: 'paypal_success' };
  async function paidOrder(choice) {
    assert.equal((await request('/cart/' + id, owner, 'PUT', { quantity: 2 })).status, 204);
    const order = await request('/orders', owner, 'POST');
    assert.equal(order.status, 201);
    const path = '/orders/' + order.data.id;
    assert.equal((await request(path + '/deliver', admin, 'POST')).status, 409);
    assert.equal((await request(path + '/pay', owner, 'POST', choice)).status, 200);
    assert.equal(await stock(), 0);
    return path;
  }
  for (const choice of [card, paypal]) {
    const path = await paidOrder(choice);
    const cancel = () => request(path + '/cancel', owner, 'POST', cancellation);
    assert.equal((await request(path + '/cancel', other, 'POST', cancellation)).status, 404);
    const results = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(results.find(r => r.status === 200).data.status, 'cancelled');
    assert.equal((await request(path + '/deliver', admin, 'POST')).status, 409);
    assert.equal(await stock(), 2);
  }
  const path = await paidOrder(paypal);
  assert.equal((await request(path + '/deliver', owner, 'POST')).status, 403);
  const delivery = await request(path + '/deliver', admin, 'POST');
  assert.equal(delivery.status, 200);
  assert.equal(delivery.data.status, 'delivered');
  assert.equal((await request(path + '/cancel', owner, 'POST', cancellation)).status, 409);
  assert.equal(await stock(), 0);
});

test('Смешанная корзина откатывается, цены в центах сохраняются при оплате и отмене', async () => {
  assert.ok(base && admin, 'Задайте TEST_URL и TEST_ADMIN_TOKEN для тестового сервиса');
  const owner = await buyer();
  const create = currency => request('/products', admin, 'POST',
    { name: randomUUID(), price: 105, stock: 2, currency });
  assert.equal((await create('GBP')).status, 400);
  assert.equal((await create(null)).status, 400);
  const usd = await create('USD');
  const eur = await create('EUR');
  for (const result of [usd, eur]) {
    assert.equal(result.status, 201);
    assert.equal((await request('/cart/' + result.data.id, owner, 'PUT', { quantity: 2 })).status, 204);
  }
  const checkStocks = async () => {
    const products = (await request('/products')).data;
    for (const result of [usd, eur]) {
      const product = products.find(p => p.id === result.data.id);
      assert.equal(product.stock, 2);
      assert.equal(product.currency, result.data.currency);
    }
  };
  assert.equal((await request('/orders', owner, 'POST')).status, 409);
  assert.equal((await request('/cart', owner)).data.length, 2);
  assert.deepEqual((await request('/orders', owner)).data, []);
  await checkStocks();
  assert.equal((await request('/cart/' + eur.data.id, owner, 'PUT', { quantity: 0 })).status, 204);
  for (const currency of ['USD', 'EUR']) {
    if (currency === 'EUR')
      assert.equal((await request('/cart/' + eur.data.id, owner, 'PUT', { quantity: 2 })).status, 204);
    const order = await request('/orders', owner, 'POST');
    assert.equal(order.status, 201);
    assert.equal(order.data.currency, currency);
    assert.equal(order.data.total, 210);
    const path = '/orders/' + order.data.id;
    const choice = currency === 'USD'
      ? { method: 'card', cardToken: 'tok_success' }
      : { method: 'paypal', approvalId: 'paypal_success' };
    const paid = await request(path + '/pay', owner, 'POST', choice);
    assert.equal(paid.status, 200);
    assert.equal(paid.data.items[0].currency, currency);
    const cancelled = await request(path + '/cancel', owner, 'POST', cancellation);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.currency, currency);
    await checkStocks();
  }
});
