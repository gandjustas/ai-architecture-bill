import { beforeEach, describe, expect, it } from 'vitest';
import { AddToCart, CancelOrder, ListOrders, MarkOrderDelivered, PlaceOrder, type OrderCancelled } from '../../src/orders/application';
import { ConflictError, ExternalServiceError, ForbiddenError, NotFoundError } from '../../src/shared/domain/errors';
import type { Actor } from '../../src/shared/domain/Actor';
import { FakeEvents, FakePayments, FakeTx, fixedClock, InMemoryCarts, InMemoryCatalog, InMemoryOrders, TEST_ADDRESS, TEST_REGION, uuidIds } from '../fakes';

const alice: Actor = { userId: 'alice', role: 'customer' };
const bob: Actor = { userId: 'bob', role: 'customer' };
const admin: Actor = { userId: 'admin', role: 'admin', region: TEST_REGION };

describe('order use cases (in-memory adapters)', () => {
  let catalog: InMemoryCatalog;
  let carts: InMemoryCarts;
  let orders: InMemoryOrders;
  let tx: FakeTx;
  let payments: FakePayments;
  let events: FakeEvents;
  let addToCart: AddToCart;
  let placeOrder: PlaceOrder;
  let cancelOrder: CancelOrder;

  beforeEach(() => {
    catalog = new InMemoryCatalog();
    carts = new InMemoryCarts();
    orders = new InMemoryOrders();
    tx = new FakeTx();
    payments = new FakePayments();
    events = new FakeEvents();
    [catalog, carts, orders, payments, events].forEach((p) => tx.enlist(p));
    catalog.add({ id: 'kettle', name: 'Чайник', priceKopecks: 250_000, currency: 'RUB', stock: 3 });
    catalog.add({ id: 'mug', name: 'Кружка', priceKopecks: 45_050, currency: 'RUB', stock: 10 });
    addToCart = new AddToCart(carts, catalog);
    placeOrder = new PlaceOrder(carts, orders, catalog, tx, uuidIds, fixedClock);
    cancelOrder = new CancelOrder(orders, catalog, payments, events, tx, fixedClock);
  });

  it('places an order from the cart, decrements stock and clears the cart', async () => {
    await addToCart.execute(alice, 'kettle', 2);
    await addToCart.execute(alice, 'mug', 3);
    const order = await placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS });

    expect(order.status).toBe('pending_payment');
    // 6351,50 ₽ > 5000 ₽ — скидка 10% за крупный заказ.
    expect(order.subtotalKopecks).toBe(2 * 250_000 + 3 * 45_050);
    expect(order.discount).toEqual({ kind: 'large_order', percent: 10, amountKopecks: 63_515, promoCode: null });
    expect(order.totalKopecks).toBe(571_635);
    expect(catalog.products.get('kettle')!.stock).toBe(1);
    expect(catalog.products.get('mug')!.stock).toBe(7);
    expect((await carts.get('alice')).isEmpty).toBe(true);
  });

  it('rejects an empty cart', async () => {
    await expect(placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS })).rejects.toMatchObject({ code: 'cart_empty' });
  });

  it('does not change anything when stock is insufficient', async () => {
    await addToCart.execute(alice, 'kettle', 3);
    await addToCart.execute(bob, 'kettle', 1);
    await placeOrder.execute(bob, { deliveryAddress: TEST_ADDRESS }); // остаток стал 2
    await expect(placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS })).rejects.toBeInstanceOf(ConflictError);
    expect(catalog.products.get('kettle')!.stock).toBe(2);
    expect((await carts.get('alice')).quantityOf('kettle')).toBe(3);
    expect(orders.data.size).toBe(1);
  });

  it('cancels an unpaid order and returns stock', async () => {
    await addToCart.execute(alice, 'kettle', 2);
    const order = await placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS });
    const cancelled = await cancelOrder.execute(alice, order.id, 'Передумал');
    expect(cancelled.status).toBe('cancelled');
    expect(catalog.products.get('kettle')!.stock).toBe(3);
  });

  it('does not let another customer cancel the order', async () => {
    await addToCart.execute(alice, 'kettle', 1);
    const order = await placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS });
    await expect(cancelOrder.execute(bob, order.id, 'Передумал')).rejects.toBeInstanceOf(NotFoundError);
    expect((await cancelOrder.execute(admin, order.id, 'Передумал')).status).toBe('cancelled');
  });

  it('lists own orders for customers and all orders for admins', async () => {
    await addToCart.execute(alice, 'mug', 1);
    await placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS });
    await addToCart.execute(bob, 'mug', 1);
    await placeOrder.execute(bob, { deliveryAddress: TEST_ADDRESS });
    const list = new ListOrders(orders);
    expect((await list.execute(alice)).map((o) => o.customerId)).toEqual(['alice']);
    expect(await list.execute(admin)).toHaveLength(2);
  });

  async function paidOrder(actor: Actor, productId = 'kettle', quantity = 2) {
    await addToCart.execute(actor, productId, quantity);
    const order = await placeOrder.execute(actor, { deliveryAddress: TEST_ADDRESS });
    const stored = orders.data.get(order.id)!;
    stored.recordPayment('payment-1', stored.totalKopecks, fixedClock.now());
    return order;
  }

  it('cancels an unpaid order without a refund and publishes OrderCancelled', async () => {
    await addToCart.execute(alice, 'mug', 1);
    const order = await placeOrder.execute(alice, { deliveryAddress: TEST_ADDRESS });
    await cancelOrder.execute(alice, order.id, 'Передумал');
    expect(payments.refunds).toEqual([]);
    expect(events.published).toHaveLength(1);
    expect((events.published[0] as OrderCancelled).payload).toMatchObject({ orderId: order.id, wasPaid: false, paidKopecks: 0, refunds: [] });
  });

  it('cancels a paid order: refunds the full amount, returns stock and publishes the event', async () => {
    const order = await paidOrder(alice);
    expect(catalog.products.get('kettle')!.stock).toBe(1);

    const cancelled = await cancelOrder.execute(alice, order.id, 'Передумал');
    expect(cancelled).toMatchObject({ status: 'cancelled', refunds: [{ refundId: 'refund-1', paymentId: 'payment-1', amountKopecks: 500_000 }] });
    expect(payments.refunds).toEqual([expect.objectContaining({ orderId: order.id, paymentId: 'payment-1', amountKopecks: 500_000 })]);
    expect(catalog.products.get('kettle')!.stock).toBe(3);
    expect((events.published[0] as OrderCancelled).payload).toMatchObject({
      wasPaid: true,
      paidKopecks: 500_000,
      refunds: [{ refundId: 'refund-1', paymentId: 'payment-1', amountKopecks: 500_000, currency: 'RUB', method: 'card' }],
      cancelledBy: 'customer',
    });
  });

  it('keeps a paid order untouched when the refund fails', async () => {
    const order = await paidOrder(alice);
    payments.failWith = 'refund_declined_by_issuer';
    await expect(cancelOrder.execute(alice, order.id, 'Передумал')).rejects.toBeInstanceOf(ExternalServiceError);
    expect(orders.data.get(order.id)!.status).toBe('paid');
    expect(catalog.products.get('kettle')!.stock).toBe(1);
    expect(events.published).toEqual([]);
  });

  it('does not cancel a delivered order; only admins mark orders delivered', async () => {
    const order = await paidOrder(alice);
    const deliver = new MarkOrderDelivered(orders, tx, fixedClock);
    await expect(deliver.execute(alice, order.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await deliver.execute(admin, order.id)).status).toBe('delivered');

    await expect(cancelOrder.execute(alice, order.id, 'Передумал')).rejects.toMatchObject({ code: 'order_not_cancellable' });
    await expect(cancelOrder.execute(admin, order.id, 'Передумал')).rejects.toBeInstanceOf(ConflictError);
    expect(payments.refunds).toEqual([]);
    expect(catalog.products.get('kettle')!.stock).toBe(1);
  });
});
