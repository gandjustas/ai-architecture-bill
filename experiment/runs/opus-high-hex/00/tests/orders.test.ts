import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CancelOrder } from '../src/orders/application/CancelOrder';
import { AddCartItem } from '../src/orders/application/cartUseCases';
import { MarkOrderPaid } from '../src/orders/application/MarkOrderPaid';
import { GetOrder, ListOrders } from '../src/orders/application/orderQueries';
import { PlaceOrder } from '../src/orders/application/PlaceOrder';
import { ORDER_CANCELLED, ORDER_PLACED } from '../src/orders/contracts/events';
import { EmptyCartError, OrderNotCancellableError, OrderNotFoundError } from '../src/orders/domain/errors';
import {
  admin,
  customer,
  FakeCatalog,
  FixedClock,
  InMemoryCartRepository,
  InMemoryOrderRepository,
  NoTransaction,
  otherCustomer,
  RecordingPublisher,
  SequentialIds,
} from './fakes';

const KETTLE = '11111111-1111-4111-8111-111111111111';
const MUG = '22222222-2222-4222-8222-222222222222';

describe('orders use cases', () => {
  let carts: InMemoryCartRepository;
  let orders: InMemoryOrderRepository;
  let catalog: FakeCatalog;
  let events: RecordingPublisher;
  let addCartItem: AddCartItem;
  let placeOrder: PlaceOrder;
  let cancelOrder: CancelOrder;

  beforeEach(() => {
    const tx = new NoTransaction();
    const clock = new FixedClock();
    carts = new InMemoryCartRepository();
    orders = new InMemoryOrderRepository();
    catalog = new FakeCatalog();
    events = new RecordingPublisher();
    catalog.addProduct({ productId: KETTLE, name: 'Чайник', priceKopecks: 250_000, stock: 5 });
    catalog.addProduct({ productId: MUG, name: 'Кружка', priceKopecks: 49_900, stock: 10 });
    addCartItem = new AddCartItem(carts, catalog, tx);
    placeOrder = new PlaceOrder(carts, orders, catalog, events, tx, new SequentialIds(), clock);
    cancelOrder = new CancelOrder(orders, catalog, events, tx, clock);
  });

  it('places an order from the cart, deducts stock and empties the cart', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 2 });
    await addCartItem.execute(customer, { productId: MUG, quantity: 3 });

    const order = await placeOrder.execute(customer);

    assert.equal(order.status, 'pending_payment');
    assert.equal(order.totalKopecks, 2 * 250_000 + 3 * 49_900);
    assert.equal(catalog.products.get(KETTLE)?.stock, 3);
    assert.equal(catalog.products.get(MUG)?.stock, 7);
    assert.ok((await carts.get(customer.userId)).isEmpty());
    assert.equal(events.published[0]?.type, ORDER_PLACED);
  });

  it('refuses to place an order from an empty cart', async () => {
    await assert.rejects(placeOrder.execute(customer), EmptyCartError);
  });

  it('cancels an unpaid order and returns stock to the warehouse', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 2 });
    const order = await placeOrder.execute(customer);

    const cancelled = await cancelOrder.execute(customer, order.id);

    assert.equal(cancelled.status, 'cancelled');
    assert.equal(catalog.products.get(KETTLE)?.stock, 5);
    assert.equal(events.published.at(-1)?.type, ORDER_CANCELLED);
  });

  it('does not cancel a paid order', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer);
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());
    await markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountKopecks: order.totalKopecks });

    await assert.rejects(cancelOrder.execute(customer, order.id), OrderNotCancellableError);
    assert.equal(catalog.products.get(MUG)?.stock, 9);
  });

  it('shows customers only their own orders while admins see all', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const mine = await placeOrder.execute(customer);
    await addCartItem.execute(otherCustomer, { productId: MUG, quantity: 1 });
    await placeOrder.execute(otherCustomer);

    const listOrders = new ListOrders(orders);
    const page = { limit: 20, offset: 0 };
    assert.equal((await listOrders.execute(customer, { page })).length, 1);
    assert.equal((await listOrders.execute(admin, { page })).length, 2);

    const getOrder = new GetOrder(orders);
    await assert.rejects(getOrder.execute(otherCustomer, mine.id), OrderNotFoundError);
    assert.equal((await getOrder.execute(admin, mine.id)).id, mine.id);
  });
});
