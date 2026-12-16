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

const goodCard = { method: 'card', cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvv: '123' };
const declinedCard = { method: 'card', cardNumber: '4000000000000000', expiry: '12/30', cvv: '123' };
const paypalAccount = { accountEmail: 'buyer@example.com' };
const paypalDeclineAccount = { accountEmail: 'no-money@decline.test' };
const DELIVERY = { region: 'moscow', city: 'Moscow', street: 'Tverskaya 1', postalCode: '125009' };

async function main() {
  const health = await call('GET', '/api/health');
  check('health endpoint responds', health.status === 200);

  // --- registration & login ---
  const adminEmail = `admin-${Date.now()}@example.com`;
  const customerEmail = `buyer-${Date.now()}@example.com`;

  const adminReg = await call('POST', '/api/auth/register', {
    body: { email: adminEmail, password: 'password123', role: 'admin', region: 'moscow' },
  });
  check('admin registration', adminReg.status === 201 && adminReg.body.user.role === 'admin');
  const admin = adminReg.body.token;

  const customerReg = await call('POST', '/api/auth/register', {
    body: { email: customerEmail, password: 'password123', region: 'moscow' },
  });
  check('customer registration', customerReg.status === 201 && customerReg.body.user.role === 'customer');
  const customer = customerReg.body.token;
  const customerId = customerReg.body.user.id;

  const login = await call('POST', '/api/auth/login', { body: { email: customerEmail, password: 'password123', region: 'moscow' } });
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
  const orderRes = await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } });
  const order = orderRes.body;
  check(
    'checkout creates a pending order with the volume discount',
    orderRes.status === 201 &&
      order.status === 'pending_payment' &&
      order.subtotal === 598000 &&
      order.discount === 59800 &&
      order.total === 538200,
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
  const order2 = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  check('second checkout pending', order2.status === 'pending_payment');
  check('stock deducted again', (await call('GET', `/api/products/${productId}`)).body.stock === 5);

  const cancel = await call('POST', `/api/orders/${order2.id}/cancel`, {
    token: customer,
    body: { reason: 'Changed my mind' },
  });
  check('unpaid order cancelled', cancel.status === 200 && cancel.body.status === 'cancelled');
  check('stock returned on cancel', (await call('GET', `/api/products/${productId}`)).body.stock === 8);

  const cancelAgain = await call('POST', `/api/orders/${order2.id}/cancel`, {
    token: customer,
    body: { reason: 'Changed my mind' },
  });
  check('double cancel rejected', cancelAgain.status === 409);

  // --- delivery: a delivered order can no longer be cancelled ---
  const deliverRes = await call('POST', `/api/orders/${order.id}/deliver`, { token: admin });
  check('admin marks a paid order delivered', deliverRes.status === 200 && deliverRes.body.status === 'delivered');

  const cancelDelivered = await call('POST', `/api/orders/${order.id}/cancel`, {
    token: customer,
    body: { reason: 'Too late anyway' },
  });
  check('delivered order cannot be cancelled', cancelDelivered.status === 409);

  // --- PayPal flow (two-phase: session -> approval -> capture) ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  const order3 = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;

  const session = await call('POST', `/api/orders/${order3.id}/pay`, { token: customer, body: { method: 'paypal' } });
  check(
    'paypal session created without charging',
    session.status === 200 &&
      session.body.payment.method === 'paypal' &&
      session.body.payment.status === 'created' &&
      session.body.order.status === 'pending_payment',
  );

  const badCapture = await call('POST', `/api/orders/${order3.id}/paypal/capture`, {
    token: customer,
    body: { approvalToken: 'EC-bogus', ...paypalAccount },
  });
  check('capture with unknown token rejected', badCapture.status === 400);

  const paypalDeclined = await call('POST', `/api/orders/${order3.id}/paypal/capture`, {
    token: customer,
    body: { approvalToken: session.body.approvalToken, ...paypalDeclineAccount },
  });
  check(
    'paypal account without funds is declined, order stays unpaid',
    paypalDeclined.status === 402 && paypalDeclined.body.order.status === 'pending_payment',
  );

  const newSession = await call('POST', `/api/orders/${order3.id}/pay`, { token: customer, body: { method: 'paypal' } });
  const captured = await call('POST', `/api/orders/${order3.id}/paypal/capture`, {
    token: customer,
    body: { approvalToken: newSession.body.approvalToken, ...paypalAccount },
  });
  check(
    'paypal capture completes the order',
    captured.status === 200 && captured.body.order.status === 'paid' && captured.body.payment.status === 'succeeded',
  );

  const recapture = await call('POST', `/api/orders/${order3.id}/paypal/capture`, {
    token: customer,
    body: { approvalToken: newSession.body.approvalToken, ...paypalAccount },
  });
  check('double capture rejected', recapture.status === 409);

  // --- cancelling a paid order refunds via the same provider ---
  const refundCancel = await call('POST', `/api/orders/${order3.id}/cancel`, {
    token: customer,
    body: { reason: 'Found a cheaper offer' },
  });
  check(
    'paid paypal order cancelled with a paypal refund',
    refundCancel.status === 200 &&
      refundCancel.body.status === 'cancelled' &&
      refundCancel.body.refunds[0].provider === 'paypal' &&
      refundCancel.body.refunds[0].status === 'succeeded' &&
      refundCancel.body.refunds[0].reason === 'Found a cheaper offer',
  );

  const stockAfterRefund = await call('GET', `/api/products/${productId}`);
  check('stock returned after refund', stockAfterRefund.body.stock === 8);

  // --- multi-currency: an order must use a single currency ---
  const usdProduct = await call('POST', '/api/products', {
    token: admin,
    body: { name: 'USB Cable', price: 999, currency: 'USD', stock: 5 },
  });
  check('admin creates a USD product', usdProduct.status === 201 && usdProduct.body.currency === 'USD');

  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  await call('POST', '/api/cart/items', { token: customer, body: { productId: usdProduct.body.id, quantity: 1 } });
  const mixedCart = await call('GET', '/api/cart', { token: customer });
  check(
    'mixed cart reports per-currency totals',
    mixedCart.status === 200 &&
      mixedCart.body.total === null &&
      mixedCart.body.totalsByCurrency.RUB === 299000 &&
      mixedCart.body.totalsByCurrency.USD === 999,
  );

  const mixedCheckout = await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } });
  check('mixed-currency checkout rejected', mixedCheckout.status === 409);

  await call('DELETE', `/api/cart/items/${productId}`, { token: customer });
  const usdOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  check(
    'single-currency order created in USD',
    usdOrder.status === 'pending_payment' && usdOrder.currency === 'USD' && usdOrder.total === 999,
  );

  const usdPaid = await call('POST', `/api/orders/${usdOrder.id}/pay`, { token: customer, body: goodCard });
  check('payment charged in the order currency', usdPaid.status === 200 && usdPaid.body.payment.currency === 'USD');

  const usdCancel = await call('POST', `/api/orders/${usdOrder.id}/cancel`, {
    token: customer,
    body: { reason: 'Ordered the wrong model' },
  });
  check(
    'refund issued in the order currency',
    usdCancel.status === 200 &&
      usdCancel.body.refunds[0].currency === 'USD' &&
      usdCancel.body.refunds[0].provider === 'card',
  );

  // --- notifications ---
  const notifications = await call('GET', '/api/notifications', { token: customer });
  check(
    'buyer receives cancellation notifications',
    notifications.status === 200 &&
      notifications.body.length === 3 &&
      notifications.body[0].type === 'order_cancelled' &&
      notifications.body[0].payload.orderId === usdOrder.id,
  );

  const adminNotifications = await call('GET', '/api/notifications', { token: admin });
  check('admin sees all notifications', adminNotifications.status === 200 && adminNotifications.body.length >= 2);

  // --- visibility ---
  const myOrders = await call('GET', '/api/orders', { token: customer });
  const ownOrders = (myOrders.body ?? []).filter((o) => o.userId === customerId);
  check(
    'customer sees only own orders',
    myOrders.status === 200 && ownOrders.length === 4 && myOrders.body.length === ownOrders.length,
  );

  const allOrders = await call('GET', '/api/orders', { token: admin });
  const adminSeesAll = [order.id, order2.id, order3.id, usdOrder.id].every((id) =>
    allOrders.body.some((o) => o.id === id),
  );
  check(
    'admin sees all orders (including the ones just created)',
    allOrders.status === 200 && adminSeesAll && allOrders.body.length >= ownOrders.length,
  );

  // --- staff roles: manager sees orders, support sees payments, admin cancels any ---
  const managerReg = await call('POST', '/api/auth/register', {
    body: { email: `manager-${Date.now()}@example.com`, password: 'password123', role: 'manager', region: 'moscow' },
  });
  const supportReg = await call('POST', '/api/auth/register', {
    body: { email: `support-${Date.now()}@example.com`, password: 'password123', role: 'support', region: 'moscow' },
  });
  check(
    'manager and support registered',
    managerReg.status === 201 &&
      managerReg.body.user.role === 'manager' &&
      supportReg.status === 201 &&
      supportReg.body.user.role === 'support',
  );
  const manager = managerReg.body.token;
  const support = supportReg.body.token;

  const managerOrders = await call('GET', '/api/orders', { token: manager });
  check(
    'manager sees all orders',
    managerOrders.status === 200 &&
      managerOrders.body.length >= 4 &&
      managerOrders.body.some((o) => o.id === usdOrder.id),
  );

  const supportPayments = await call('GET', '/api/payments', { token: support });
  check(
    'support sees payments of all orders',
    supportPayments.status === 200 && supportPayments.body.some((p) => p.orderId === order.id && p.currency === 'RUB'),
  );

  const customerPayments = await call('GET', '/api/payments', { token: customer });
  check('customer cannot list payments', customerPayments.status === 403);

  // support sees the order but cannot cancel it, hence no refunds
  const supportSeesOrder = await call('GET', `/api/orders/${usdOrder.id}`, { token: manager });
  const supportCancel = await call('POST', `/api/orders/${usdOrder.id}/cancel`, {
    token: support,
    body: { reason: 'Support trying to refund' },
  });
  const managerCancel = await call('POST', `/api/orders/${usdOrder.id}/cancel`, {
    token: manager,
    body: { reason: 'Manager trying to refund' },
  });
  check(
    'support and manager cannot cancel other users\u2019 orders',
    supportCancel.status === 404 && managerCancel.status === 404 && supportSeesOrder.status === 200,
  );

  // admin cancels another user's order; the buyer gets the notification
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  const order5 = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  const adminCancel = await call('POST', `/api/orders/${order5.id}/cancel`, {
    token: admin,
    body: { reason: 'Payment fraud suspected' },
  });
  check('admin cancels any order', adminCancel.status === 200 && adminCancel.body.status === 'cancelled');

  const buyerNotifications = await call('GET', '/api/notifications', { token: customer });
  check(
    'buyer (not the acting admin) notified on admin cancel',
    buyerNotifications.body.some((n) => n.payload.orderId === order5.id && n.type === 'order_cancelled'),
  );

  // --- business rule: minimum payable amount (100 RUB / 2 USD / 2 EUR) ---
  const cheap = await call('POST', '/api/products', {
    token: admin,
    body: { name: 'Sticker', price: 5000, stock: 5 }, // 50 RUB
  });
  await call('POST', '/api/cart/items', { token: customer, body: { productId: cheap.body.id, quantity: 1 } });
  const smallOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  const smallPay = await call('POST', `/api/orders/${smallOrder.id}/pay`, { token: customer, body: goodCard });
  check(
    'order below 100 RUB cannot be paid',
    smallPay.status === 422 && smallPay.body.minimum === 10000 && smallPay.body.currency === 'RUB',
  );
  const smallPaypal = await call('POST', `/api/orders/${smallOrder.id}/pay`, {
    token: customer,
    body: { method: 'paypal' },
  });
  check('paypal session also blocked for too-small orders', smallPaypal.status === 422);
  const smallCancel = await call('POST', `/api/orders/${smallOrder.id}/cancel`, {
    token: customer,
    body: { reason: 'Too small to bother' },
  });
  check(
    'too-small order can still be cancelled',
    smallCancel.status === 200 && smallCancel.body.status === 'cancelled',
  );
  check(
    'stock restored after cancelling the too-small order',
    (await call('GET', `/api/products/${cheap.body.id}`)).body.stock === 5,
  );

  // --- discounts: volume rule and SALE20 promo ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 2 } });
  const badPromo = await call('POST', '/api/orders', { token: customer, body: { promoCode: 'GIMME5', deliveryAddress: DELIVERY } });
  check('unknown promo code rejected', badPromo.status === 400 && /promo/i.test(badPromo.body.error));
  check(
    'cart intact after a rejected promo code',
    (await call('GET', '/api/cart', { token: customer })).body.total === 598000,
  );

  const promoOrder = (await call('POST', '/api/orders', { token: customer, body: { promoCode: 'SALE20', deliveryAddress: DELIVERY } })).body;
  check(
    'SALE20 gives 20% and beats the volume discount',
    promoOrder.subtotal === 598000 &&
      promoOrder.discount === 119600 &&
      promoOrder.total === 478400 &&
      promoOrder.promoCode === 'SALE20',
  );

  const promoPaid = await call('POST', `/api/orders/${promoOrder.id}/pay`, { token: customer, body: goodCard });
  check(
    'payment charged the discounted total',
    promoPaid.status === 200 && promoPaid.body.payment.amount === 478400,
  );

  const promoCancel = await call('POST', `/api/orders/${promoOrder.id}/cancel`, {
    token: customer,
    body: { reason: 'Still too expensive' },
  });
  check(
    'refund issued for the discounted total',
    promoCancel.status === 200 && promoCancel.body.refunds[0].amount === 478400,
  );

  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 2 } });
  const volumeOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  check(
    'volume discount 10% above 5000 RUB without a promo',
    volumeOrder.subtotal === 598000 &&
      volumeOrder.discount === 59800 &&
      volumeOrder.total === 538200 &&
      volumeOrder.promoCode === null,
  );

  // --- picking stage: once started, the order cannot be cancelled ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  const pickOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;

  const managerPick = await call('POST', `/api/orders/${pickOrder.id}/pick`, { token: manager });
  check('only admins can start picking', managerPick.status === 403);

  const pickRes = await call('POST', `/api/orders/${pickOrder.id}/pick`, { token: admin });
  check(
    'admin starts order picking',
    pickRes.status === 200 && pickRes.body.pickingStarted === true && pickRes.body.status === 'pending_payment',
  );

  const cancelAfterPick = await call('POST', `/api/orders/${pickOrder.id}/cancel`, {
    token: customer,
    body: { reason: 'Too slow' },
  });
  check('unpaid order cannot be cancelled after picking started', cancelAfterPick.status === 409);

  const payAfterPick = await call('POST', `/api/orders/${pickOrder.id}/pay`, { token: customer, body: goodCard });
  check('order with started picking can still be paid', payAfterPick.status === 200);

  // --- partial payments: several installments, mixed methods, no overpayment ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  const ppOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;

  const part1 = await call('POST', `/api/orders/${ppOrder.id}/pay`, {
    token: customer,
    body: { ...goodCard, amount: 100000 },
  });
  check(
    'partial card payment accepted',
    part1.status === 200 && part1.body.order.status === 'pending_payment' && part1.body.order.paidAmount === 100000,
  );

  const overpay = await call('POST', `/api/orders/${ppOrder.id}/pay`, {
    token: customer,
    body: { ...goodCard, amount: 300000 },
  });
  check('overpayment rejected', overpay.status === 409 && overpay.body.remaining === 199000);

  const ppSession = await call('POST', `/api/orders/${ppOrder.id}/pay`, {
    token: customer,
    body: { method: 'paypal' },
  });
  check(
    'paypal session created for the remaining amount',
    ppSession.status === 200 && ppSession.body.payment.amount === 199000,
  );

  const ppCapture = await call('POST', `/api/orders/${ppOrder.id}/paypal/capture`, {
    token: customer,
    body: { approvalToken: ppSession.body.approvalToken, ...paypalAccount },
  });
  check(
    'order paid after the second installment',
    ppCapture.status === 200 && ppCapture.body.order.status === 'paid' && ppCapture.body.order.paidAmount === 299000,
  );

  const ppCancel = await call('POST', `/api/orders/${ppOrder.id}/cancel`, {
    token: customer,
    body: { reason: 'Split payment refund' },
  });
  check(
    'all successful payments refunded on cancel',
    ppCancel.status === 200 &&
      ppCancel.body.refunds.length === 2 &&
      ppCancel.body.refunds[0].provider === 'card' &&
      ppCancel.body.refunds[1].provider === 'paypal',
  );

  // --- partial refunds: money for specific items, without cancelling ---
  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 2 } });
  const prOrder = (await call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })).body;
  await call('POST', `/api/orders/${prOrder.id}/pay`, { token: customer, body: goodCard });

  const prRefund = await call('POST', `/api/orders/${prOrder.id}/refund`, {
    token: manager,
    body: { items: [{ productId, quantity: 1 }], reason: 'One unit damaged' },
  });
  check(
    'partial refund returns the discounted item price',
    prRefund.status === 200 &&
      prRefund.body.refunds[0].amount === 269100 &&
      prRefund.body.refunds[0].items[0].quantity === 1,
  );
  const stockNow = (await call('GET', `/api/products/${productId}`)).body.stock;
  const stockBeforeRefund = stockNow - 1; // the refund returned one unit
  check(
    'refunded item is back on stock and the order stays active',
    stockBeforeRefund === 5 - 2 && prRefund.body.order.status === 'paid',
  );

  const prOver = await call('POST', `/api/orders/${prOrder.id}/refund`, {
    token: manager,
    body: { items: [{ productId, quantity: 2 }] },
  });
  check('refunding more units than left is rejected', prOver.status === 409 && prOver.body.available === 1);

  // --- regions: staff is scoped to their own region ---
  const managerSpbReg = await call('POST', '/api/auth/register', {
    body: {
      email: `manager-spb-${Date.now()}@example.com`,
      password: 'password123',
      role: 'manager',
      region: 'spb',
    },
  });
  const managerSpb = managerSpbReg.body.token;
  check('spb manager registered', managerSpbReg.status === 201 && managerSpbReg.body.user.region === 'spb');

  await call('POST', '/api/cart/items', { token: customer, body: { productId, quantity: 1 } });
  const spbOrder = (await call('POST', '/api/orders', {
    token: customer,
    body: { deliveryAddress: { region: 'spb', city: 'Saint Petersburg', street: 'Nevsky 1' } },
  })).body;
  check('order gets the delivery region from the address', spbOrder.deliveryRegion === 'spb');

  const managerSpbOrders = await call('GET', '/api/orders', { token: managerSpb });
  check(
    'a manager sees only orders of their region',
    managerSpbOrders.status === 200 &&
      managerSpbOrders.body.length >= 1 &&
      managerSpbOrders.body.every((o) => o.deliveryRegion === 'spb') &&
      managerSpbOrders.body.some((o) => o.id === spbOrder.id) &&
      !managerSpbOrders.body.some((o) => o.id === prOrder.id),
  );

  const foreignDetail = await call('GET', `/api/orders/${spbOrder.id}`, { token: manager });
  check('a manager cannot fetch a foreign-region order', foreignDetail.status === 404);

  const foreignCancel = await call('POST', `/api/orders/${spbOrder.id}/cancel`, {
    token: manager,
    body: { reason: 'Wrong region' },
  });
  check('a manager cannot cancel a foreign-region order', foreignCancel.status === 404);

  const adminForeignCancel = await call('POST', `/api/orders/${spbOrder.id}/cancel`, {
    token: admin,
    body: { reason: 'Wrong region' },
  });
  check('an admin cannot cancel a foreign-region order', adminForeignCancel.status === 404);

  const supportSpbReg = await call('POST', '/api/auth/register', {
    body: {
      email: `support-spb-${Date.now()}@example.com`,
      password: 'password123',
      role: 'support',
      region: 'spb',
    },
  });
  const supportSpbPayments = await call('GET', '/api/payments', { token: supportSpbReg.body.token });
  check('regional support sees regional payments', supportSpbPayments.status === 200 && supportSpbPayments.body.length === 0);

  const moscowSupportPayments = await call('GET', '/api/payments?orderId=' + spbOrder.id, { token: support });
  check('foreign-region payments are not leaked by order filter', moscowSupportPayments.body.length === 0);

  console.log(failures === 0 ? '\nSmoke test passed' : `\nSmoke test FAILED (${failures})`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error('Smoke test crashed:', error);
  process.exitCode = 1;
});
