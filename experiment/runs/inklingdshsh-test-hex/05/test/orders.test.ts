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

    const order = await h.placeOrder.execute(user.id);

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
    await expect(h.placeOrder.execute(user.id)).rejects.toThrow(ValidationError);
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
    await expect(h.placeOrder.execute(user.id)).rejects.toThrow(ValidationError);
    expect((await h.products.findById(rub.id))!.stock).toBe(7);
    expect((await h.products.findById(usd.id))!.stock).toBe(5);
    expect(await h.orders.findAll()).toHaveLength(0);

    // uniform USD cart
    await h.removeCartItem.execute(user.id, rub.id);
    await h.addCartItem.execute(user.id, usd.id, 2);
    const order = await h.placeOrder.execute(user.id);
    expect(order.currency).toBe('USD');
    expect(order.totalKopecks).toBe(3 * 1000);
    expect((await h.products.findById(usd.id))!.stock).toBe(2);

    // a uniform EUR cart in isolation
    const user2 = await seedUser(h, 'user2@example.com');
    await h.addCartItem.execute(user2.id, eur.id, 1);
    const eurOrder = await h.placeOrder.execute(user2.id);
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

    await expect(h.placeOrder.execute(user.id)).rejects.toThrow(ConflictError);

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
    const order = await h.placeOrder.execute(user.id);
    return { h, user, product, order };
  }

  it('cancels a pending order and returns stock to the catalog', async () => {
    const { h, user, product, order } = await placeTestOrder();

    const { order: cancelled, refund } = await h.cancelOrder.execute(order.id, user.id, 'buyer');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledAt).not.toBeNull();
    expect(refund).toBeNull();
    expect((await h.products.findById(product.id))!.stock).toBe(10);
    // buyer is notified
    expect(h.notifications.sent).toHaveLength(1);
    expect(h.notifications.sent[0]).toMatchObject({ recipientUserId: user.id, orderId: order.id, refunded: false });
  });

  it('rejects cancellation of an already-cancelled order', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.cancelOrder.execute(order.id, user.id, 'buyer');

    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer')).rejects.toThrow(ConflictError);
  });

  it('cancels a paid order: refunds via the original provider, returns stock, notifies the buyer', async () => {
    const { h, user, product, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    const { order: cancelled, refund } = await h.cancelOrder.execute(order.id, user.id, 'buyer');

    expect(cancelled.status).toBe('cancelled');
    expect(refund).not.toBeNull();
    expect(refund!.method).toBe('card');
    expect(refund!.amountKopecks).toBe(2 * 10000);
    expect(refund!.providerRef).toMatch(/^fake-refund-/);
    expect(h.gateway.refundCalls).toBe(1);
    expect(h.refunds.rows).toHaveLength(1);
    expect((await h.products.findById(product.id))!.stock).toBe(10);
    expect(h.notifications.sent).toHaveLength(1);
    expect(h.notifications.sent[0]).toMatchObject({
      recipientUserId: user.id,
      orderId: order.id,
      refunded: true,
      refundMethod: 'card',
      refundAmountKopecks: 2 * 10000,
    });
  });

  it('refunds through PayPal when the order was paid via PayPal', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    const { refund } = await h.cancelOrder.execute(order.id, user.id, 'buyer');

    expect(refund!.method).toBe('paypal');
    expect(refund!.providerRef).toMatch(/^PAYPAL-REFUND-/);
    expect(h.payPalGateway.refundCalls).toBe(1);
    expect(h.gateway.refundCalls).toBe(0);
  });

  it('keeps the order paid when the refund fails', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    h.gateway.failRefund = true;
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer')).rejects.toThrow();

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(h.refunds.rows).toHaveLength(0);
    expect(h.notifications.sent).toHaveLength(0);
  });

  it('rejects cancellation of a delivered order', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');
    await h.deliverOrder.execute(order.id, 'admin');

    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer')).rejects.toThrow(ConflictError);
    await expect(h.cancelOrder.execute(order.id, admin.id, 'admin')).rejects.toThrow(ConflictError);
  });

  it('forbids cancelling someone else\'s order', async () => {
    const { h, order } = await placeTestOrder();
    const other = await seedUser(h, 'other@example.com');

    await expect(h.cancelOrder.execute(order.id, other.id, 'buyer')).rejects.toThrow(ForbiddenError);
  });

  it('lets an admin cancel another buyer\'s order', async () => {
    const { h, user, order } = await placeTestOrder();
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');

    const { order: cancelled } = await h.cancelOrder.execute(order.id, admin.id, 'admin');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.userId).toBe(user.id);
  });

  it('rejects cancelling a missing order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.cancelOrder.execute('no-such-order', user.id, 'buyer')).rejects.toThrow(NotFoundError);
  });

  it('shows buyers only their own orders and admins everything', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    await h.addCartItem.execute(buyerB.id, product.id, 1);
    await h.placeOrder.execute(buyerA.id);
    await h.placeOrder.execute(buyerB.id);

    const aOrders = await h.listOrders.execute(buyerA.id, 'buyer');
    expect(aOrders).toHaveLength(1);
    expect(aOrders[0]!.userId).toBe(buyerA.id);

    const allOrders = await h.listOrders.execute(admin.id, 'admin');
    expect(allOrders).toHaveLength(2);
  });

  it('forbids a buyer from viewing another buyer\'s order, but admins can', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    const order = await h.placeOrder.execute(buyerA.id);

    await expect(h.getOrder.execute(order.id, buyerB.id, 'buyer')).rejects.toThrow(ForbiddenError);
    await expect(h.getOrder.execute(order.id, buyerA.id, 'buyer')).resolves.toMatchObject({ id: order.id });
    await expect(h.getOrder.execute(order.id, admin.id, 'admin')).resolves.toMatchObject({ id: order.id });
  });

  it('lets a manager see every order but not cancel anyone\'s order', async () => {
    const h = buildHarness();
    const buyerA = await seedUser(h, 'a@example.com');
    const buyerB = await seedUser(h, 'b@example.com');
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager');
    const product = await seedProduct(h, { stock: 20 });

    await h.addCartItem.execute(buyerA.id, product.id, 1);
    const order = await h.placeOrder.execute(buyerA.id);
    await h.addCartItem.execute(buyerB.id, product.id, 1);
    await h.placeOrder.execute(buyerB.id);

    const all = await h.listOrders.execute(manager.id, 'manager');
    expect(all).toHaveLength(2);
    await expect(h.getOrder.execute(order.id, manager.id, 'manager')).resolves.toMatchObject({ id: order.id });

    await expect(h.cancelOrder.execute(order.id, manager.id, 'manager')).rejects.toThrow(ForbiddenError);
  });

  it('forbids support from cancelling a paid order (no refund)', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support');
    const product = await seedProduct(h, { stock: 10 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id);
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    await expect(h.cancelOrder.execute(order.id, support.id, 'support')).rejects.toThrow(ForbiddenError);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(h.refunds.rows).toHaveLength(0);
  });

  it('forbids support from cancelling anyone\'s order, even unpaid', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support');
    const product = await seedProduct(h, { stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id);

    await expect(h.cancelOrder.execute(order.id, support.id, 'support')).rejects.toThrow(ForbiddenError);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('pending_payment');
    expect((await h.products.findById(product.id))!.stock).toBe(4);
  });

  it('still lets support view only their own orders (none) and own nothing', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support');
    const product = await seedProduct(h, { stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id);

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
    const order = await h.placeOrder.execute(user.id);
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
    const order = await h.placeOrder.execute(user.id);
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    await expect(h.deliverOrder.execute(order.id, 'buyer')).rejects.toThrow(ForbiddenError);
  });

  it('refuses to deliver a pending or cancelled order, and refuses double delivery', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { stock: 10 });
    await h.addCartItem.execute(user.id, product.id, 1);
    const pending = await h.placeOrder.execute(user.id);

    await expect(h.deliverOrder.execute(pending.id, 'admin')).rejects.toThrow(ConflictError);

    await h.cancelOrder.execute(pending.id, user.id, 'buyer');
    await expect(h.deliverOrder.execute(pending.id, 'admin')).rejects.toThrow(ConflictError);

    const paidProduct = await seedProduct(h, { name: 'B', stock: 5 });
    await h.addCartItem.execute(user.id, paidProduct.id, 1);
    const paid = await h.placeOrder.execute(user.id);
    await h.payOrder.execute({ orderId: paid.id, userId: user.id, method: 'card' });
    await h.deliverOrder.execute(paid.id, 'admin');
    await expect(h.deliverOrder.execute(paid.id, 'admin')).rejects.toThrow(ConflictError);
  });

  it('rejects missing orders', async () => {
    const h = buildHarness();
    await expect(h.deliverOrder.execute('no-such-order', 'admin')).rejects.toThrow(NotFoundError);
  });
});
