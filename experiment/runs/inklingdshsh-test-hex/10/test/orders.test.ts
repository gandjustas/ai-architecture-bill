import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../src/shared/errors.js';
import { buildHarness, seedProduct, seedUser } from './helpers/harness.js';

describe('orders context — cart and placement', () => {
  it('adds items to the cart, merging quantities', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });

    await h.addCartItem.execute(user.id, product.id, 2);
    const items = await h.addCartItem.execute(user.id, product.id, 3);

    expect(items).toEqual([{ productId: product.id, quantity: 5 }]);
  });

  it('rejects cart additions beyond available stock', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 4 });

    await h.addCartItem.execute(user.id, product.id, 3);
    await expect(h.addCartItem.execute(user.id, product.id, 2)).rejects.toThrow(ConflictError);
  });

  it('rejects cart additions for unknown products', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.addCartItem.execute(user.id, 'no-such-product', 1)).rejects.toThrow(ValidationError);
  });

  it('rejects invalid quantities', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h);
    await expect(h.addCartItem.execute(user.id, product.id, 0)).rejects.toThrow(ValidationError);
    await expect(h.addCartItem.execute(user.id, product.id, 2.5)).rejects.toThrow(ValidationError);
  });

  it('removes items from the cart', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h);

    await h.addCartItem.execute(user.id, product.id, 2);
    const items = await h.removeCartItem.execute(user.id, product.id);
    expect(items).toEqual([]);
  });

  it('places an order: decrements stock, clears the cart, snapshots prices', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const p1 = await seedProduct(h, { name: 'A', priceKopecks: 10000, stock: 10 });
    const p2 = await seedProduct(h, { name: 'B', priceKopecks: 5000, stock: 5 });

    await h.addCartItem.execute(user.id, p1.id, 2);
    await h.addCartItem.execute(user.id, p2.id, 1);

    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    expect(order.status).toBe('pending_payment');
    expect(order.userId).toBe(user.id);
    expect(order.items).toHaveLength(2);
    const item1 = order.items.find((i) => i.productId === p1.id)!;
    expect(item1.quantity).toBe(2);
    expect(item1.priceKopecks).toBe(10000);
    expect(order.totalKopecks).toBe(2 * 10000 + 1 * 5000);

    // stock decremented and cart cleared
    expect((await h.products.findById(p1.id))!.stock).toBe(8);
    expect((await h.products.findById(p2.id))!.stock).toBe(4);
    expect(await h.getCart.execute(user.id)).toEqual([]);
  });

  it('refuses to place an order from an empty cart', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.placeOrder.execute(user.id, undefined, { region: 'Moscow' })).rejects.toThrow(ValidationError);
  });

  it('requires a delivery address at checkout and derives the delivery region from it', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 5 });
    await h.addCartItem.execute(user.id, product.id, 1);

    // missing / malformed address
    await expect(h.placeOrder.execute(user.id, undefined, undefined)).rejects.toThrow(ValidationError);
    await expect(h.placeOrder.execute(user.id, undefined, 'Moscow')).rejects.toThrow(ValidationError);

    // address without a region
    await expect(h.placeOrder.execute(user.id, undefined, { city: 'Moscow' })).rejects.toThrow(ValidationError);
    await expect(h.placeOrder.execute(user.id, undefined, { region: '   ' })).rejects.toThrow(ValidationError);

    // malformed optional fields
    await expect(h.placeOrder.execute(user.id, undefined, { region: 'Moscow', city: 42 })).rejects.toThrow(ValidationError);

    // nothing was created, stock untouched
    expect(await h.orders.findAll()).toHaveLength(0);
    expect((await h.products.findById(product.id))!.stock).toBe(5);

    // valid address → region stored on the order
    const order = await h.placeOrder.execute(user.id, undefined, { region: '  Moscow  ', street: 'Lenina 5' });
    expect(order.deliveryRegion).toBe('Moscow');
  });

  it('rejects an oversized region', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 5 });
    await h.addCartItem.execute(user.id, product.id, 1);
    await expect(h.placeOrder.execute(user.id, undefined, { region: 'x'.repeat(101) })).rejects.toThrow(ValidationError);
  });

  it('creates an order in the cart\'s single currency and refuses mixed currencies', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const usd = await h.createProduct.execute({ name: 'Usd', priceKopecks: 1000, stock: 5, currency: 'USD' });
    const eur = await h.createProduct.execute({ name: 'Eur', priceKopecks: 2000, stock: 5, currency: 'EUR' });

    // uniform cart — order carries the products' currency
    const rub = await seedProduct(h, { name: 'Rub', priceKopecks: 500, stock: 7 });
    await h.addCartItem.execute(user.id, rub.id, 1);
    await h.addCartItem.execute(user.id, usd.id, 1);

    // mixed cart — rejected before any stock is decremented
    await expect(h.placeOrder.execute(user.id, undefined, { region: 'Moscow' })).rejects.toThrow(ValidationError);
    expect((await h.products.findById(rub.id))!.stock).toBe(7);
    expect((await h.products.findById(usd.id))!.stock).toBe(5);
    expect(await h.orders.findAll()).toHaveLength(0);

    // uniform USD cart
    await h.removeCartItem.execute(user.id, rub.id);
    await h.addCartItem.execute(user.id, usd.id, 2);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(order.currency).toBe('USD');
    expect(order.totalKopecks).toBe(3 * 1000);
    expect((await h.products.findById(usd.id))!.stock).toBe(2);

    // a uniform EUR cart in isolation
    const user2 = await seedUser(h, 'user2@example.com');
    await h.addCartItem.execute(user2.id, eur.id, 1);
    const eurOrder = await h.placeOrder.execute(user2.id, undefined, { region: 'Moscow' });
    expect(eurOrder.currency).toBe('EUR');
  });

  it('rolls back stock and the cart when an item does not fit', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const p1 = await seedProduct(h, { name: 'A', priceKopecks: 10000, stock: 5 });
    const p2 = await seedProduct(h, { name: 'B', priceKopecks: 10000, stock: 5 });

    await h.addCartItem.execute(user.id, p1.id, 3);
    await h.addCartItem.execute(user.id, p2.id, 3);

    // admin reduces stock of p1 below the cart quantity (simulating a race)
    await h.products.update(p1.id, { stock: 1 });

    await expect(h.placeOrder.execute(user.id, undefined, { region: 'Moscow' })).rejects.toThrow(ConflictError);

    // nothing changed: both items' stock intact, cart not cleared, no order created
    expect((await h.products.findById(p1.id))!.stock).toBe(1);
    expect((await h.products.findById(p2.id))!.stock).toBe(5);
    expect((await h.getCart.execute(user.id)).length).toBe(2);
    expect(await h.orders.findAll()).toHaveLength(0);
  });
});

describe('orders context — cancellation and visibility', () => {
  async function placeTestOrder(h = buildHarness()) {
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10, priceKopecks: 10000 });
    await h.addCartItem.execute(user.id, product.id, 2);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    return { h, user, product, order };
  }

  it('cancels a pending order and returns stock to the catalog', async () => {
    const { h, user, product, order } = await placeTestOrder();

    const { order: cancelled, refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledAt).not.toBeNull();
    expect(refunds).toHaveLength(0);
    expect((await h.products.findById(product.id))!.stock).toBe(10);
    // buyer is notified
    expect(h.notifications.sent).toHaveLength(1);
    expect(h.notifications.sent[0]).toMatchObject({ recipientUserId: user.id, orderId: order.id, refunded: false });
  });

  it('rejects cancellation of an already-cancelled order', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');

    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation')).rejects.toThrow(ConflictError);
  });

  it('cancels a paid order: refunds via the original provider, returns stock, notifies the buyer', async () => {
    const { h, user, product, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    const { order: cancelled, refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');

    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.method).toBe('card');
    expect(refunds[0]!.amountKopecks).toBe(2 * 10000);
    expect(refunds[0]!.providerRef).toMatch(/^fake-refund-/);
    expect(h.gateway.refundCalls).toBe(1);
    expect(h.refunds.rows).toHaveLength(1);
    expect((await h.products.findById(product.id))!.stock).toBe(10);
    expect(h.notifications.sent).toHaveLength(1);
    expect(h.notifications.sent[0]).toMatchObject({
      recipientUserId: user.id,
      orderId: order.id,
      refunded: true,
      refundAmountKopecks: 2 * 10000,
      refunds: [{ method: 'card', amountKopecks: 2 * 10000, providerRef: expect.stringMatching(/^fake-refund-/) }],
    });
  });

  it('refunds through PayPal when the order was paid via PayPal', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    const { refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');

    expect(refunds[0]!.method).toBe('paypal');
    expect(refunds[0]!.providerRef).toMatch(/^PAYPAL-REFUND-/);
    expect(h.payPalGateway.refundCalls).toBe(1);
    expect(h.gateway.refundCalls).toBe(0);
  });

  it('keeps the order paid when the refund fails', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    h.gateway.failRefund = true;
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation')).rejects.toThrow();

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(h.refunds.rows).toHaveLength(0);
    expect(h.notifications.sent).toHaveLength(0);
  });

  it('rejects cancellation of a delivered order', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    await h.deliverOrder.execute(order.id, 'admin');

    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation')).rejects.toThrow(ConflictError);
    await expect(h.cancelOrder.execute(order.id, admin.id, 'admin', 'test cancellation', 'Moscow')).rejects.toThrow(ConflictError);
  });

  it('forbids cancelling someone else\'s order', async () => {
    const { h, order } = await placeTestOrder();
    const other = await seedUser(h, 'other@example.com');

    await expect(h.cancelOrder.execute(order.id, other.id, 'buyer', 'test cancellation')).rejects.toThrow(ForbiddenError);
  });

  it('lets an admin cancel another buyer\'s order', async () => {
    const { h, user, order } = await placeTestOrder();
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');

    const { order: cancelled } = await h.cancelOrder.execute(order.id, admin.id, 'admin', 'test cancellation', 'Moscow');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.userId).toBe(user.id);
  });

  it('rejects cancelling a missing order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.cancelOrder.execute('no-such-order', user.id, 'buyer', 'test cancellation')).rejects.toThrow(NotFoundError);
  });

  it('shows buyers only their own orders and admins everything', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    await h.addCartItem.execute(buyerB.id, product.id, 1);
    await h.placeOrder.execute(buyerA.id, undefined, { region: 'Moscow' });
    await h.placeOrder.execute(buyerB.id, undefined, { region: 'Moscow' });

    const aOrders = await h.listOrders.execute(buyerA.id, 'buyer');
    expect(aOrders).toHaveLength(1);
    expect(aOrders[0]!.userId).toBe(buyerA.id);

    const allOrders = await h.listOrders.execute(admin.id, 'admin', 'Moscow');
    expect(allOrders).toHaveLength(2);
  });

  it('forbids a buyer from viewing another buyer\'s order, but admins can', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    const order = await h.placeOrder.execute(buyerA.id, undefined, { region: 'Moscow' });

    await expect(h.getOrder.execute(order.id, buyerB.id, 'buyer')).rejects.toThrow(ForbiddenError);
    await expect(h.getOrder.execute(order.id, buyerA.id, 'buyer')).resolves.toMatchObject({ id: order.id });
    await expect(h.getOrder.execute(order.id, admin.id, 'admin', 'Moscow')).resolves.toMatchObject({ id: order.id });
  });

  it('lets a manager see and cancel only orders in the manager\'s region', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    const order = await h.placeOrder.execute(buyerA.id, undefined, { region: 'Moscow' });
    await h.addCartItem.execute(buyerB.id, product.id, 1);
    const otherRegionOrder = await h.placeOrder.execute(buyerB.id, undefined, { region: 'SPb' });

    // manager sees only the Moscow order
    const all = await h.listOrders.execute(manager.id, 'manager', 'Moscow');
    expect(all).toHaveLength(1);
    expect(all[0]!.id).toBe(order.id);

    await expect(h.getOrder.execute(order.id, manager.id, 'manager', 'Moscow')).resolves.toMatchObject({ id: order.id });
    await expect(h.getOrder.execute(otherRegionOrder.id, manager.id, 'manager', 'Moscow')).rejects.toThrow(ForbiddenError);

    // manager can cancel the order in their region
    const { order: cancelled } = await h.cancelOrder.execute(order.id, manager.id, 'manager', 'test cancellation', 'Moscow');
    expect(cancelled.status).toBe('cancelled');

    // ...but not an order of another region
    await expect(h.cancelOrder.execute(otherRegionOrder.id, manager.id, 'manager', 'test cancellation', 'Moscow')).rejects.toThrow(ForbiddenError);
  });

  it('forbids an admin from seeing or cancelling orders of another region', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'a@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const product = await seedProduct(h, { stock: 10 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'SPb' });

    await expect(h.getOrder.execute(order.id, admin.id, 'admin', 'Moscow')).rejects.toThrow(ForbiddenError);
    await expect(h.listOrders.execute(admin.id, 'admin', 'Moscow')).resolves.toEqual([]);
    await expect(h.cancelOrder.execute(order.id, admin.id, 'admin', 'test cancellation', 'Moscow')).rejects.toThrow(ForbiddenError);
  });

  it('forbids support from cancelling a paid order (no refund)', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const product = await seedProduct(h, { stock: 10 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    await expect(h.cancelOrder.execute(order.id, support.id, 'support', 'test cancellation')).rejects.toThrow(ForbiddenError);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(h.refunds.rows).toHaveLength(0);
  });

  it('forbids support from cancelling anyone\'s order, even unpaid', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const product = await seedProduct(h, { stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });

    await expect(h.cancelOrder.execute(order.id, support.id, 'support', 'test cancellation')).rejects.toThrow(ForbiddenError);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('pending_payment');
    expect((await h.products.findById(product.id))!.stock).toBe(4);
  });

  it('still lets support view only their own orders (none) and own nothing', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const product = await seedProduct(h, { stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });

    // support is not an all-orders viewer
    await expect(h.getOrder.execute(order.id, support.id, 'support')).rejects.toThrow(ForbiddenError);
    await expect(h.listOrders.execute(support.id, 'support')).resolves.toEqual([]);
  });
});

describe('orders context — delivery', () => {
  it('admin marks a paid order as delivered', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    const delivered = await h.deliverOrder.execute(order.id, 'admin');
    expect(delivered.status).toBe('delivered');
    expect(delivered.deliveredAt).not.toBeNull();
    expect(delivered.paidAt).not.toBeNull();
  });

  it('buyer cannot mark an order delivered', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    await expect(h.deliverOrder.execute(order.id, 'buyer')).rejects.toThrow(ForbiddenError);
  });

  it('refuses to deliver a pending or cancelled order, and refuses double delivery', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const pending = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    await expect(h.deliverOrder.execute(pending.id, 'admin')).rejects.toThrow(ConflictError);

    await h.cancelOrder.execute(pending.id, user.id, 'buyer', 'test cancellation');
    await expect(h.deliverOrder.execute(pending.id, 'admin')).rejects.toThrow(ConflictError);

    const paidProduct = await seedProduct(h, { name: 'B', stock: 5 });
    await h.addCartItem.execute(user.id, paidProduct.id, 1);
    const paid = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: paid.id, userId: user.id, method: 'card' });
    await h.deliverOrder.execute(paid.id, 'admin');
    await expect(h.deliverOrder.execute(paid.id, 'admin')).rejects.toThrow(ConflictError);
  });

  it('rejects missing orders', async () => {
    const h = buildHarness();
    await expect(h.deliverOrder.execute('no-such-order', 'admin')).rejects.toThrow(NotFoundError);
  });
});

describe('orders context — assembly start and cancellation rules', () => {
  it('lets an admin start assembly on a pending order (marker only, status untouched)', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    const started = await h.startAssembly.execute(order.id, 'admin');
    expect(started.status).toBe('pending_payment');
    expect(started.assemblyStartedAt).not.toBeNull();

    const stored = await h.orders.findById(order.id);
    expect(stored!.assemblyStartedAt).not.toBeNull();
  });

  it('lets an admin start assembly on a paid order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    const started = await h.startAssembly.execute(order.id, 'admin');
    expect(started.status).toBe('paid');
    expect(started.assemblyStartedAt).not.toBeNull();
  });

  it('refuses assembly for non-admins, missing, cancelled, delivered and already-started orders', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    await expect(h.startAssembly.execute(order.id, 'buyer')).rejects.toThrow(ForbiddenError);
    await expect(h.startAssembly.execute(order.id, 'manager')).rejects.toThrow(ForbiddenError);
    await expect(h.startAssembly.execute(order.id, 'support')).rejects.toThrow(ForbiddenError);
    await expect(h.startAssembly.execute('no-such-order', 'admin')).rejects.toThrow(NotFoundError);

    await h.startAssembly.execute(order.id, 'admin');
    await expect(h.startAssembly.execute(order.id, 'admin')).rejects.toThrow(ConflictError);

    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    await h.deliverOrder.execute(order.id, 'admin');
    await expect(h.startAssembly.execute(order.id, 'admin')).rejects.toThrow(/delivered/);
    await expect(h.startAssembly.execute(order.id, 'buyer')).rejects.toThrow(ForbiddenError);
  });

  it('rejects cancellation once assembly has started — for pending and paid orders', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });

    // pending
    await h.addCartItem.execute(user.id, product.id, 1);
    const pending = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.startAssembly.execute(pending.id, 'admin');
    await expect(h.cancelOrder.execute(pending.id, user.id, 'buyer', 'too late'))
      .rejects.toThrow(/assembly/);
    expect((await h.products.findById(product.id))!.stock).toBe(9); // not returned

    // paid
    await h.addCartItem.execute(user.id, product.id, 1);
    const paid = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: paid.id, userId: user.id, method: 'card' });
    await h.startAssembly.execute(paid.id, 'admin');
    await expect(h.cancelOrder.execute(paid.id, user.id, 'buyer', 'too late'))
      .rejects.toThrow(/assembly/);
    expect((await h.products.findById(product.id))!.stock).toBe(8);
    expect(h.refunds.rows).toHaveLength(0);
    expect((await h.orders.findById(paid.id))!.status).toBe('paid');
  });

  it('requires a cancellation reason, and the reason lands in the refund row and the notification', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    // missing, empty and oversized reasons are rejected
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', undefined)).rejects.toThrow(ValidationError);
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', '   ')).rejects.toThrow(ValidationError);
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', 'x'.repeat(501))).rejects.toThrow(ValidationError);
    // nothing changed
    expect((await h.orders.findById(order.id))!.status).toBe('paid');
    expect(h.refunds.rows).toHaveLength(0);

    const { order: cancelled, refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', '  buyer changed their mind  ');
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.reason).toBe('buyer changed their mind');
    expect(h.refunds.rows[0]!.reason).toBe('buyer changed their mind');
    const notification = h.notifications.sent[0]!;
    expect(notification.reason).toBe('buyer changed their mind');
    expect(notification.refunded).toBe(true);
  });

  it('sends the cancellation reason in the notification for unpaid orders', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    await h.cancelOrder.execute(order.id, user.id, 'buyer', 'changed my mind');
    const notification = h.notifications.sent[0]!;
    expect(notification.reason).toBe('changed my mind');
    expect(notification.refunded).toBe(false);
  });
});

describe('orders context — discounts', () => {
  it('gives a 10% discount on orders above 5 000.00 (threshold is exclusive)', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    // 2 × 250_001 — just above the 5 000.00 threshold per item tier (subtotal 500_002)
    const product = await seedProduct(h, { priceKopecks: 250_001, stock: 3 });
    await h.addCartItem.execute(user.id, product.id, 2);

    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(order.subtotalKopecks).toBe(2 * 250_001);
    expect(order.discountKopecks).toBe(Math.floor((2 * 250_001 * 10) / 100));
    expect(order.totalKopecks).toBe(2 * 250_001 - Math.floor((2 * 250_001 * 10) / 100));
    expect(order.promoCode).toBeNull();

    // exactly 5 000.00 → no discount
    const exact = await seedProduct(h, { name: 'Exact', priceKopecks: 500_000, stock: 1 });
    await h.addCartItem.execute(user.id, exact.id, 1);
    const exactOrder = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(exactOrder.discountKopecks).toBe(0);
    expect(exactOrder.totalKopecks).toBe(500_000);
  });

  it('gives a 20% discount with the SALE20 code and records the code', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 100_000, stock: 2 });
    await h.addCartItem.execute(user.id, product.id, 1);

    const order = await h.placeOrder.execute(user.id, 'SALE20', { region: 'Moscow' });
    expect(order.discountKopecks).toBe(Math.floor(100_000 * 0.20));
    expect(order.totalKopecks).toBe(100_000 - 20_000);
    expect(order.promoCode).toBe('SALE20');
  });

  it('normalizes the promo code and rejects unknown codes without touching stock', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 120_000, stock: 5 });
    await h.addCartItem.execute(user.id, product.id, 1);

    const normalized = await h.placeOrder.execute(user.id, '  sale20  ', { region: 'Moscow' });
    expect(normalized.promoCode).toBe('SALE20');
    expect(normalized.discountKopecks).toBe(Math.floor(120_000 * 0.20));

    await h.addCartItem.execute(user.id, product.id, 1);
    await expect(h.placeOrder.execute(user.id, 'BOGO', { region: 'Moscow' })).rejects.toThrow(ValidationError);
    await expect(h.placeOrder.execute(user.id, 42, { region: 'Moscow' })).rejects.toThrow(ValidationError);
    // the bad attempt was rejected before any stock touched
    expect((await h.products.findById(product.id))!.stock).toBe(4);
    expect(await h.orders.findByUserId(user.id)).toHaveLength(1);
  });

  it('applies the larger discount — no stacking — and gives the promo 20% over the 10% tier', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 1_000_000, stock: 2 });
    await h.addCartItem.execute(user.id, product.id, 1);

    const order = await h.placeOrder.execute(user.id, 'SALE20', { region: 'Moscow' });
    // tier would give 100 000 (10%); SALE20 gives 200 000 (20%)
    expect(order.discountKopecks).toBe(200_000);
    expect(order.totalKopecks).toBe(800_000);
  });

  it('places a discounted order and deducts stock + clears the cart atomically', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 600_000, stock: 5 });
    await h.addCartItem.execute(user.id, product.id, 2);

    const order = await h.placeOrder.execute(user.id, 'SALE20', { region: 'Moscow' });
    // subtotal 1 200 000 → 20% = 240 000 → total 960 000
    expect(order.subtotalKopecks).toBe(1_200_000);
    expect(order.discountKopecks).toBe(240_000);
    expect(order.totalKopecks).toBe(960_000);
    expect((await h.products.findById(product.id))!.stock).toBe(3);
    expect((await h.carts.get(user.id))).toHaveLength(0);
  });
});
