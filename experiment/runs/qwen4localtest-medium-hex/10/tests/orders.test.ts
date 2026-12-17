import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getPaymentRow,
  getRefundRow,
  getStock,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';
const DECLINED_CARD = '5111111111111111';

describe('orders context: cart, checkout, payment, cancellation', () => {
  let env: TestEnv;
  let adminToken: string;
  let buyerToken: string;
  let buyerId: string;
  let otherBuyerToken: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    const buyer = await registerAndLogin(env, uniqueEmail('buyer'));
    buyerToken = buyer.token;
    buyerId = buyer.id;
    otherBuyerToken = (await registerAndLogin(env, uniqueEmail('other'))).token;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  // ------------------------------------------------------------ cart ----

  it('manages the buyer cart: add, merge quantities, remove, clear', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Cart item',
      priceCents: 25000,
      stock: 100,
    });

    const add1 = await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 2 });
    expect(add1.status).toBe(201);

    // Adding the same product again accumulates the quantity.
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 3 });

    const cart = await env.api().get('/api/cart').set(auth(buyerToken));
    expect(cart.status).toBe(200);
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.items[0].quantity).toBe(5);

    const removed = await env.api().delete(`/api/cart/items/${product.id}`).set(auth(buyerToken));
    expect(removed.status).toBe(204);

    const emptyCart = await env.api().get('/api/cart').set(auth(buyerToken));
    expect(emptyCart.body.items).toHaveLength(0);

    // Adding to cart and then clearing it.
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const cleared = await env.api().delete('/api/cart').set(auth(buyerToken));
    expect(cleared.status).toBe(204);
    const cartAfterClear = await env.api().get('/api/cart').set(auth(buyerToken));
    expect(cartAfterClear.body.items).toHaveLength(0);
  });

  it('rejects adding a non-existing product or a non-positive quantity', async () => {
    const res = await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 });
    expect(res.status).toBe(404);

    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Qty check',
      priceCents: 100,
      stock: 5,
    });
    const zero = await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 0 });
    expect(zero.status).toBe(400);
  });

  // -------------------------------------------------------- checkout ----

  it('creates a pending order from the cart and deducts stock', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Notebook',
      priceCents: 49900,
      stock: 10,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 2 });

    const res = await env.api().post('/api/orders').set(auth(buyerToken));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.totalCents).toBe(2 * 49900);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].priceCents).toBe(49900);
    expect(res.body.items[0].quantity).toBe(2);

    expect(await getStock(env, product.id)).toBe(8);

    // The cart is emptied after checkout.
    const cart = await env.api().get('/api/cart').set(auth(buyerToken));
    expect(cart.body.items).toHaveLength(0);
  });

  it('rejects checkout with an empty cart (400)', async () => {
    const res = await env.api().post('/api/orders').set(auth(otherBuyerToken));
    expect(res.status).toBe(400);
  });

  it('rejects checkout when stock is insufficient and leaves stock unchanged', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Rare book',
      priceCents: 100000,
      stock: 1,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(otherBuyerToken))
      .send({ productId: product.id, quantity: 5 });

    const res = await env.api().post('/api/orders').set(auth(otherBuyerToken));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('OUT_OF_STOCK');
    expect(await getStock(env, product.id)).toBe(1);
  });

  it('rolls back stock reservations of earlier items when a later item is out of stock', async () => {
    const available = await createProductAsAdmin(env, adminToken, {
      name: 'Available item',
      priceCents: 5000,
      stock: 2,
    });
    const soldOut = await createProductAsAdmin(env, adminToken, {
      name: 'Sold out item',
      priceCents: 7000,
      stock: 0,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(otherBuyerToken))
      .send({ productId: available.id, quantity: 1 });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(otherBuyerToken))
      .send({ productId: soldOut.id, quantity: 1 });

    const res = await env.api().post('/api/orders').set(auth(otherBuyerToken));
    expect(res.status).toBe(409);

    // The reservation of the first item must have been compensated.
    expect(await getStock(env, available.id)).toBe(2);

    // Clean the cart for subsequent tests.
    await env.api().delete('/api/cart').set(auth(otherBuyerToken));
  });

  // -------------------------------------------------------- payment ----

  it('pays a pending order with an approved card', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Monitor',
      priceCents: 1599900,
      stock: 3,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(pay.status).toBe(200);
    expect(pay.body.status).toBe('paid');

    // Paying again is not allowed.
    const payAgain = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(payAgain.status).toBe(409);
  });

  it('keeps the order pending when the gateway declines the card', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Keyboard',
      priceCents: 79900,
      stock: 3,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: DECLINED_CARD });
    expect(pay.status).toBe(402);
    expect(pay.body.error).toBe('PAYMENT_DECLINED');

    const fetched = await env.api().get(`/api/orders/${order.id}`).set(auth(buyerToken));
    expect(fetched.body.status).toBe('pending');
  });

  it('rejects a malformed card number with 400', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Mouse',
      priceCents: 29900,
      stock: 3,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const res = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: '12345' });
    expect(res.status).toBe(400);
  });

  // ------------------------------------------------------- paypal -----

  it('pays a pending order via PayPal when the buyer selects the method', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'PayPal item',
      priceCents: 250000,
      stock: 2,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal', payerEmail: 'buyer@example.com' });
    expect(pay.status).toBe(200);
    expect(pay.body.status).toBe('paid');

    // The payment is recorded with the paypal method and the payer email.
    const payment = await getPaymentRow(env, order.id);
    expect(payment.method).toBe('paypal');
    expect(payment.details).toBe('buyer@example.com');
    expect(payment.status).toBe('approved');
    expect(payment.amount_cents).toBe(250000);
    expect(payment.currency).toBe('RUB');
  });

  it('keeps the order pending when PayPal declines the payment', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'PayPal declined item',
      priceCents: 33000,
      stock: 2,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal', payerEmail: 'anyone@declined.example.com' });
    expect(pay.status).toBe(402);
    expect(pay.body.error).toBe('PAYMENT_DECLINED');

    const fetched = await env.api().get(`/api/orders/${order.id}`).set(auth(buyerToken));
    expect(fetched.body.status).toBe('pending');

    const payment = await getPaymentRow(env, order.id);
    expect(payment.method).toBe('paypal');
    expect(payment.status).toBe('declined');
  });

  it('validates PayPal input: invalid email -> 400, missing email -> 400', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'PayPal validation item',
      priceCents: 11000,
      stock: 5,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const invalidEmail = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal', payerEmail: 'not-an-email' });
    expect(invalidEmail.status).toBe(400);

    const missingEmail = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal' });
    expect(missingEmail.status).toBe(400);
  });

  it('rejects an unknown payment method or missing card data with 400', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Method validation item',
      priceCents: 12000,
      stock: 5,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const unknownMethod = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'bitcoin' });
    expect(unknownMethod.status).toBe(400);

    const noCard = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card' });
    expect(noCard.status).toBe(400);
  });

  // ------------------------------------------------------ currency -----

  it('rejects mixing products with different currencies in one order', async () => {
    const rub = await createProductAsAdmin(env, adminToken, {
      name: 'RUB item',
      priceCents: 10000,
      stock: 5,
      currency: 'RUB',
    });
    const usd = await createProductAsAdmin(env, adminToken, {
      name: 'USD item',
      priceCents: 2000,
      stock: 5,
      currency: 'USD',
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: rub.id, quantity: 1 });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: usd.id, quantity: 1 });

    const res = await env.api().post('/api/orders').set(auth(buyerToken));
    expect(res.status).toBe(400);

    // Nothing was reserved: stock is unchanged.
    expect(await getStock(env, rub.id)).toBe(5);
    expect(await getStock(env, usd.id)).toBe(5);

    await env.api().delete('/api/cart').set(auth(buyerToken));
  });

  it('processes an order entirely in one currency: payment and refund in the order currency', async () => {
    const eur = await createProductAsAdmin(env, adminToken, {
      name: 'EUR gadget',
      priceCents: 12345,
      stock: 3,
      currency: 'EUR',
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: eur.id, quantity: 2 });

    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    expect(order.currency).toBe('EUR');
    expect(order.totalCents).toBe(2 * 12345);

    // Payment in the order currency.
    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(pay.status).toBe(200);
    const payment = await getPaymentRow(env, order.id);
    expect(payment.currency).toBe('EUR');
    expect(payment.amount_cents).toBe(2 * 12345);

    // Refund in the order currency through the same provider.
    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(200);
    const refund = await getRefundRow(env, order.id);
    expect(refund.currency).toBe('EUR');
    expect(refund.amount_cents).toBe(2 * 12345);
    expect(refund.method).toBe('card');
    expect(await getStock(env, eur.id)).toBe(3);
  });

  it('pays a USD order via PayPal in USD', async () => {
    const usd = await createProductAsAdmin(env, adminToken, {
      name: 'USD service',
      priceCents: 9900,
      stock: 2,
      currency: 'USD',
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: usd.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    expect(order.currency).toBe('USD');

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal', payerEmail: 'ok@example.com' });
    expect(pay.status).toBe(200);

    const payment = await getPaymentRow(env, order.id);
    expect(payment.method).toBe('paypal');
    expect(payment.currency).toBe('USD');
    expect(payment.amount_cents).toBe(9900);
  });

  // -------------------------------------------------------- cancel -----

  it('cancels a pending order and returns stock to the warehouse', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Headphones',
      priceCents: 89900,
      stock: 4,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 3 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    expect(await getStock(env, product.id)).toBe(1);

    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');
    expect(await getStock(env, product.id)).toBe(4);

    // A cancelled order cannot be cancelled or paid again.
    const cancelAgain = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancelAgain.status).toBe(409);

    const payCancelled = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(payCancelled.status).toBe(409);

    // The buyer was notified about the cancellation (no refund involved).
    const notifications = env.container.notifications.notificationsFor(buyerId);
    const notification = notifications.find((n) => n.orderId === order.id);
    expect(notification).toBeDefined();
    expect(notification!.refunded).toBe(false);
  });

  it('cancels a paid order: refund via the card provider, stock returned, buyer notified', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'USB cable',
      priceCents: 99900,
      stock: 2,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    expect(await getStock(env, product.id)).toBe(1);

    await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');

    // Stock is returned to the warehouse.
    expect(await getStock(env, product.id)).toBe(2);

    // A refund was created through the same provider the buyer paid with.
    const refund = await getRefundRow(env, order.id);
    expect(refund.method).toBe('card');
    expect(refund.currency).toBe('RUB');
    expect(refund.amount_cents).toBe(99900);
    expect(refund.reason).toBe('test cancellation');
    const payment = await getPaymentRow(env, order.id);
    expect(payment.status).toBe('approved');
    expect(refund.payment_id).toBe(payment.id); // refund linked to the payment

    // The buyer was notified about the cancellation with a refund.
    const notifications = env.container.notifications.notificationsFor(buyerId);
    const notification = notifications.find((n) => n.orderId === order.id);
    expect(notification).toBeDefined();
    expect(notification!.refunded).toBe(true);
    expect(notification!.totalCents).toBe(99900);
    expect(notification!.reason).toBe('test cancellation');
    expect(notification!.message).toContain('test cancellation');
  });

  it('refunds a paid order through PayPal when the order was paid with PayPal', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'PayPal cancel item',
      priceCents: 45000,
      stock: 2,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 2 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'paypal', payerEmail: 'buyer@example.com' });

    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');

    // Stock of both units is returned.
    expect(await getStock(env, product.id)).toBe(2);

    // The refund went through the PayPal provider.
    const refund = await getRefundRow(env, order.id);
    expect(refund.method).toBe('paypal');
    expect(refund.currency).toBe('RUB');
    expect(refund.amount_cents).toBe(2 * 45000);

    const notifications = env.container.notifications.notificationsFor(buyerId);
    const notification = notifications.find((n) => n.orderId === order.id);
    expect(notification!.refunded).toBe(true);
  });

  it('marks a paid order as delivered (admin only) and forbids cancellation afterwards', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Delivery item',
      priceCents: 15000,
      stock: 3,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    // A buyer cannot deliver the order.
    const buyerDeliver = await env
      .api()
      .post(`/api/orders/${order.id}/deliver`)
      .set(auth(buyerToken));
    expect(buyerDeliver.status).toBe(403);

    // An administrator delivers it.
    const deliver = await env
      .api()
      .post(`/api/orders/${order.id}/deliver`)
      .set(auth(adminToken));
    expect(deliver.status).toBe(200);
    expect(deliver.body.status).toBe('delivered');

    // A delivered order cannot be cancelled.
    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(buyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(409);

    // Delivering twice is rejected as well.
    const deliverAgain = await env
      .api()
      .post(`/api/orders/${order.id}/deliver`)
      .set(auth(adminToken));
    expect(deliverAgain.status).toBe(409);
  });

  it('rejects delivering an order that is not paid', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Undelivered item',
      priceCents: 13000,
      stock: 3,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const deliver = await env
      .api()
      .post(`/api/orders/${order.id}/deliver`)
      .set(auth(adminToken));
    expect(deliver.status).toBe(409);
  });

  // ---------------------------------------------------- visibility -----

  it('prevents a buyer from viewing or cancelling another buyer\'s order', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Webcam cover',
      priceCents: 49900,
      stock: 5,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    const view = await env.api().get(`/api/orders/${order.id}`).set(auth(otherBuyerToken));
    expect(view.status).toBe(403);

    const cancel = await env.api().post(`/api/orders/${order.id}/cancel`).set(auth(otherBuyerToken)).send({ reason: 'test cancellation' });
    expect(cancel.status).toBe(403);
  });

  it('shows each buyer only their own orders, and the admin sees all orders', async () => {
    // Create one order for buyer and one for otherBuyer.
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Listing item',
      priceCents: 15000,
      stock: 20,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const buyerOrder = (await env.api().post('/api/orders').set(auth(buyerToken))).body;

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(otherBuyerToken))
      .send({ productId: product.id, quantity: 1 });
    const otherOrder = (await env.api().post('/api/orders').set(auth(otherBuyerToken))).body;

    const buyerList = await env.api().get('/api/orders').set(auth(buyerToken));
    expect(buyerList.status).toBe(200);
    const buyerIds = buyerList.body.map((o: { id: string }) => o.id);
    expect(buyerIds).toContain(buyerOrder.id);
    expect(buyerIds).not.toContain(otherOrder.id);

    const otherList = await env.api().get('/api/orders').set(auth(otherBuyerToken));
    const otherIds = otherList.body.map((o: { id: string }) => o.id);
    expect(otherIds).toContain(otherOrder.id);
    expect(otherIds).not.toContain(buyerOrder.id);

    const adminList = await env.api().get('/api/orders').set(auth(adminToken));
    expect(adminList.status).toBe(200);
    const adminIds = adminList.body.map((o: { id: string }) => o.id);
    expect(adminIds).toContain(buyerOrder.id);
    expect(adminIds).toContain(otherOrder.id);
  });
});