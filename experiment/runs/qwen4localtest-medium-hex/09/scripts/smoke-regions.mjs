const BASE = 'http://127.0.0.1:4523/api';

async function req(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

function expect(label, cond, extra = '') {
  if (!cond) {
    console.error(`SMOKE FAIL: ${label} ${extra}`);
    process.exit(1);
  }
  console.log(`SMOKE OK: ${label}`);
}

const uid = Date.now();
const mk = (n) => `smoke-${n}-${uid}@example.com`;

/** Registers a user and logs in to obtain the token. */
async function reg(n, role, region) {
  const email = mk(n);
  const password = 'password123';
  const regRes = await req('POST', '/auth/register', { email, password, ...(role ? { role } : {}), ...(region ? { region } : {}) });
  if (regRes.status !== 201) {
    console.error(`SMOKE FAIL: register ${n}: ${JSON.stringify(regRes.body)}`);
    process.exit(1);
  }
  const login = await req('POST', '/auth/login', { email, password });
  if (login.status !== 200) {
    console.error(`SMOKE FAIL: login ${n}: ${JSON.stringify(login.body)}`);
    process.exit(1);
  }
  return { token: login.body.token, user: regRes.body };
}

const admin = await reg('admin', 'admin', 'MSK');
const manager = await reg('mgr', 'manager', 'SPB');
const support = await reg('sup', 'support', 'MSK');
const buyerA = await reg('a', undefined, 'MSK');
const buyerB = await reg('b', undefined, 'SPB');

expect('registration with region', admin.user.region === 'MSK');

const noRegion = await req('POST', '/auth/register', { email: mk('noref'), password: 'password123' });
expect('default region when omitted', noRegion.status === 201 && noRegion.body.region === 'DEFAULT');

const emptyRegion = await req('POST', '/auth/register', { email: mk('empty'), password: 'password123', region: '   ' });
expect('empty region rejected', emptyRegion.status === 400);

const product = await req('POST', '/products', { name: 'Smoke region item', priceCents: 15000, stock: 20 }, admin.token);
expect('product created', product.status === 201);

async function checkout(token, region) {
  await req('POST', '/cart/items', { productId: product.body.id, quantity: 1 }, token);
  const res = await req('POST', '/orders', region ? { deliveryRegion: region } : {}, token);
  expect('checkout', res.status === 201 && (region ? res.body.deliveryRegion === region : res.body.deliveryRegion === 'DEFAULT'), JSON.stringify(res.body));
  return res.body;
}

const orderA = await checkout(buyerA.token, 'MSK');
const orderB = await checkout(buyerB.token, 'SPB');

// Manager SPB sees only the SPB order.
const mgrList = await req('GET', '/orders', undefined, manager.token);
expect('manager sees only own region', mgrList.body.length === 1 && mgrList.body[0].id === orderB.id);

// Cross-region read and cancel are forbidden.
const crossView = await req('GET', `/orders/${orderA.id}`, undefined, manager.token);
expect('cross-region view 403', crossView.status === 403);
const crossCancel = await req('POST', `/orders/${orderA.id}/cancel`, { reason: 'cross region' }, manager.token);
expect('cross-region cancel 403', crossCancel.status === 403);

// Support sees payments only for MSK orders.
await req('POST', `/orders/${orderA.id}/pay`, { method: 'card', cardNumber: '4111111111111111' }, buyerA.token);
await req('POST', `/orders/${orderB.id}/pay`, { method: 'card', cardNumber: '4111111111111111' }, buyerB.token);
const supPayments = await req('GET', '/payments', undefined, support.token);
expect(
  'support sees only own-region payments',
  supPayments.status === 200 && supPayments.body.length === 1 && supPayments.body[0].orderId === orderA.id,
  JSON.stringify(supPayments.body),
);

// Buyer still sees only their own orders.
const buyerList = await req('GET', '/orders', undefined, buyerA.token);
expect('buyer sees own orders only', buyerList.body.length === 1 && buyerList.body[0].id === orderA.id);

console.log('SMOKE DONE');
process.exit(0);