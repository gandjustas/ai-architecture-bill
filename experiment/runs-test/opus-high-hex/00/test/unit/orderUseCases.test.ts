import { beforeEach, describe, expect, it } from 'vitest';
import { AddToCart, CancelOrder, ListOrders, PlaceOrder } from '../../src/orders/application';
import { ConflictError, NotFoundError } from '../../src/shared/domain/errors';
import type { Actor } from '../../src/shared/domain/Actor';
import { FakeTx, fixedClock, InMemoryCarts, InMemoryCatalog, InMemoryOrders, uuidIds } from '../fakes';

const alice: Actor = { userId: 'alice', role: 'customer' };
const bob: Actor = { userId: 'bob', role: 'customer' };
const admin: Actor = { userId: 'admin', role: 'admin' };

describe('order use cases (in-memory adapters)', () => {
  let catalog: InMemoryCatalog;
  let carts: InMemoryCarts;
  let orders: InMemoryOrders;
  let tx: FakeTx;
  let addToCart: AddToCart;
  let placeOrder: PlaceOrder;
  let cancelOrder: CancelOrder;

  beforeEach(() => {
    catalog = new InMemoryCatalog();
    carts = new InMemoryCarts();
    orders = new InMemoryOrders();
    tx = new FakeTx();
    [catalog, carts, orders].forEach((p) => tx.enlist(p));
    catalog.add({ id: 'kettle', name: 'Чайник', priceKopecks: 250_000, stock: 3 });
    catalog.add({ id: 'mug', name: 'Кружка', priceKopecks: 45_050, stock: 10 });
    addToCart = new AddToCart(carts, catalog);
    placeOrder = new PlaceOrder(carts, orders, catalog, tx, uuidIds, fixedClock);
    cancelOrder = new CancelOrder(orders, catalog, tx, fixedClock);
  });

  it('places an order from the cart, decrements stock and clears the cart', async () => {
    await addToCart.execute(alice, 'kettle', 2);
    await addToCart.execute(alice, 'mug', 3);
    const order = await placeOrder.execute(alice);

    expect(order.status).toBe('pending_payment');
    expect(order.totalKopecks).toBe(2 * 250_000 + 3 * 45_050);
    expect(catalog.products.get('kettle')!.stock).toBe(1);
    expect(catalog.products.get('mug')!.stock).toBe(7);
    expect((await carts.get('alice')).isEmpty).toBe(true);
  });

  it('rejects an empty cart', async () => {
    await expect(placeOrder.execute(alice)).rejects.toMatchObject({ code: 'cart_empty' });
  });

  it('does not change anything when stock is insufficient', async () => {
    await addToCart.execute(alice, 'kettle', 3);
    await addToCart.execute(bob, 'kettle', 1);
    await placeOrder.execute(bob); // остаток стал 2
    await expect(placeOrder.execute(alice)).rejects.toBeInstanceOf(ConflictError);
    expect(catalog.products.get('kettle')!.stock).toBe(2);
    expect((await carts.get('alice')).quantityOf('kettle')).toBe(3);
    expect(orders.data.size).toBe(1);
  });

  it('cancels an unpaid order and returns stock', async () => {
    await addToCart.execute(alice, 'kettle', 2);
    const order = await placeOrder.execute(alice);
    const cancelled = await cancelOrder.execute(alice, order.id);
    expect(cancelled.status).toBe('cancelled');
    expect(catalog.products.get('kettle')!.stock).toBe(3);
  });

  it('does not let another customer cancel the order', async () => {
    await addToCart.execute(alice, 'kettle', 1);
    const order = await placeOrder.execute(alice);
    await expect(cancelOrder.execute(bob, order.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await cancelOrder.execute(admin, order.id)).status).toBe('cancelled');
  });

  it('lists own orders for customers and all orders for admins', async () => {
    await addToCart.execute(alice, 'mug', 1);
    await placeOrder.execute(alice);
    await addToCart.execute(bob, 'mug', 1);
    await placeOrder.execute(bob);
    const list = new ListOrders(orders);
    expect((await list.execute(alice)).map((o) => o.customerId)).toEqual(['alice']);
    expect(await list.execute(admin)).toHaveLength(2);
  });
});
