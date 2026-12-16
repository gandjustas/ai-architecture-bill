/**
 * End-to-end smoke test against a running instance of the service.
 * Usage: node scripts/smoke.mjs   (expects the service on PORT, default 3000)
 */
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`;

let failures = 0;

function check(label, condition, extra = '') {
  if (condition) {
    console.log(`ok   - ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL - ${label} ${extra}`);
  }
}

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, body: data };
}

const goodCard = { cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvv: '123' };
const declinedCard = { cardNumber: '4000000000000000', expiry: '12/30', cvv: '123' };

async function main() {
  const health = await call('GET', '/api/health');
  check('health endpoint responds', health.status === 200);

  // --- registration & login ---
  const adminEmail = `admin-${Date.now()}@example.com`;
  const customerEmail = `buyer-${Date.now()}@example.com`;

  const adminReg = await call('POST', '/api/auth/register', {
    body: { email: adminEmail, password: 'password123', role: 'admin' },
  });
  check('admin registration', adminReg.status === 201 && adminReg.body.user.role === 'admin');
  const admin = adminReg.body.token;

  const customerReg = await call('POST', '/api/auth/register', {
    body: { email: customerEmail, password: 'password123' },
  });
  check('customer registration', customerReg.status === 201 && customerReg.body.user.role === 'customer');
  const customer = customerReg.body.token;
  const customerId = customerReg.body.user.id;

  const login = await call('POST', '/api/auth/login', { body: { email: customerEmail, password: 'password123' } });
  check('login works', login.status === 200 && typeof login.body.token === 'string');

  const badLogin = await call('POST', '/api/auth/login', { body: { email: customerEmail, password: 'nope' } });
  check('wrong password is rejected', badLogin.status === 401);

  // --- catalog ---
  const created = await call('POST', '/api/products', {
    token: admin,
    body: { name: 'Keyboard', price: 299000, stock: 10 },
  });
  check('admin creates a product', created.status === 201 && created.body.price === 299000);
  const productId = created.body.id;

  const forbiddenCreate = await call('POST', '/api/products', {
    token: customer,
    body: { name: 'Nope', price: 100, stock: 1 },
  });
  check('customer cannot create products', forbiddenCreate.status === 403);

  // --- cart ---
  const add = await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 2 } });
  check('add to cart', add.status === 201 && add.body.total === 598000);

  const cart = await call('GET', '/api/cart', { token: customer });
  check('cart holds the item', cart.status === 200 && cart.body.items.length === 1);

  // --- checkout ---
  const orderRes = await call('POST', '/api/orders', { token: customer });
  const order = orderRes.body;
  check(
    'checkout creates a pending order',
    orderRes.status === 201 && order.status === 'pending_payment' && order.total === 598000,
  );

  const productAfter = await call('GET', `/api/products/${productId}`);
  check('stock deducted after checkout', productAfter.body.stock === 8, `stock=${productAfter.body.stock}`);

  const cartAfter = await call('GET', '/api/cart', { token: customer });
  check('cart cleared after checkout', cartAfter.body.items.length === 0);

  // --- payment ---
  const declined = await call('POST', `/api/orders/${order.id}/pay`, { token: customer, body: declinedCard });
  check(
    'declined card returns 402 and keeps the order unpaid',
    declined.status === 402 && declined.body.order.status === 'pending_payment',
  );

  const paid = await call('POST', `/api/orders/${order.id}/pay`, { token: customer, body: goodCard });
  check('payment succeeds with a valid card', paid.status === 200 && paid.body.order.status === 'paid');

  const repay = await call('POST', `/api/orders/${order.id}/pay`, { token: customer, body: goodCard });
  check('paying twice is rejected', repay.status === 409);

  // --- cancellation of an unpaid order returns stock ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 3 } });
  const order2 = (await call('POST', '/api/orders', { token: customer })).body;
  check('second checkout pending', order2.status === 'pending_payment');
  check('stock deducted again', (await call('GET', `/api/products/${productId}`)).body.stock === 5);

  const cancel = await call('POST', `/api/orders/${order2.id}/cancel`, { token: customer });
  check('unpaid order cancelled', cancel.status === 200 && cancel.body.status === 'cancelled');
  check('stock returned on cancel', (await call('GET', `/api/products/${productId}`)).body.stock === 8);

  const cancelAgain = await call('POST', `/api/orders/${order2.id}/cancel`, { token: customer });
  check('double cancel rejected', cancelAgain.status === 409);

  const cancelPaid = await call('POST', `/api/orders/${order.id}/cancel`, { token: customer });
  check('paid order cannot be cancelled', cancelPaid.status === 409);

  // --- visibility ---
  const myOrders = await call('GET', '/api/orders', { token: customer });
  const ownOrders = (myOrders.body ?? []).filter((o) => o.userId === customerId);
  check(
    'customer sees only own orders',
    myOrders.status === 200 && ownOrders.length === 2 && myOrders.body.length === ownOrders.length,
  );

  const allOrders = await call('GET', '/api/orders', { token: admin });
  const adminSeesBoth = [order.id, order2.id].every((id) => allOrders.body.some((o) => o.id === id));
  check(
    'admin sees all orders (including the ones just created)',
    allOrders.status === 200 && adminSeesBoth && allOrders.body.length >= ownOrders.length,
  );

  console.log(failures === 0 ? '\nSmoke test passed' : `\nSmoke test FAILED (${failures})`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error('Smoke test crashed:', error);
  process.exitCode = 1;
});
