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

    const cancelled = await h.cancelOrder.execute(order.id, user.id, 'buyer');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledAt).not.toBeNull();
    expect((await h.products.findById(product.id))!.stock).toBe(10);
  });

  it('rejects cancellation of a paid or already-cancelled order', async () => {
    const { h, user, order } = await placeTestOrder();
    await h.orders.updateStatus(order.id, 'paid', { paidAt: new Date() });

    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer')).rejects.toThrow(ConflictError);
  });

  it('forbids cancelling someone else\'s order', async () => {
    const { h, order } = await placeTestOrder();
    const other = await seedUser(h, 'other@example.com');

    await expect(h.cancelOrder.execute(order.id, other.id, 'buyer')).rejects.toThrow(ForbiddenError);
  });

  it('lets an admin cancel another buyer\'s order', async () => {
    const { h, user, order } = await placeTestOrder();
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');

    const cancelled = await h.cancelOrder.execute(order.id, admin.id, 'admin');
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
});
