import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CancelOrder } from '../src/orders/application/CancelOrder';
import { AddCartItem, GetCart } from '../src/orders/application/cartUseCases';
import { MarkOrderDelivered } from '../src/orders/application/MarkOrderDelivered';
import { MarkOrderPaid } from '../src/orders/application/MarkOrderPaid';
import { GetOrder, ListOrders } from '../src/orders/application/orderQueries';
import { OrdersFacade } from '../src/orders/application/OrdersFacade';
import { PlaceOrder } from '../src/orders/application/PlaceOrder';
import { ReturnOrderItems } from '../src/orders/application/ReturnOrderItems';
import { StartOrderAssembly } from '../src/orders/application/StartOrderAssembly';
import {
  ORDER_ASSEMBLY_STARTED,
  ORDER_CANCELLED,
  ORDER_ITEMS_RETURNED,
  ORDER_PAID,
  ORDER_PAYMENT_RECEIVED,
  ORDER_PLACED,
  type OrderCancelled,
  type OrderItemsReturned,
  type OrderPaid,
  type OrderPaymentReceived,
  type OrderPlaced,
} from '../src/orders/contracts/events';
import {
  EmptyCartError,
  MixedCurrencyOrderError,
  OrderAlreadyDeliveredError,
  OrderAssemblyStartedError,
  OrderBelowMinimumPaymentError,
  OrderNotAssemblableError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  OrderNotFoundError,
  OrderNotReturnableError,
  OrderOverpaymentError,
  PaymentAmountMismatchError,
  ReturnQuantityExceededError,
  UnknownPromoCodeError,
} from '../src/orders/domain/errors';
import { ForbiddenError, ValidationError } from '../src/shared/domain/errors';
import {
  address,
  admin,
  customer,
  FakeCatalog,
  FixedClock,
  InMemoryCartRepository,
  InMemoryOrderRepository,
  manager,
  NoTransaction,
  otherCustomer,
  otherRegionAddress,
  RecordingPublisher,
  SequentialIds,
} from './fakes';

const KETTLE = '11111111-1111-4111-8111-111111111111';
const MUG = '22222222-2222-4222-8222-222222222222';
const BOOK = '33333333-3333-4333-8333-333333333333';
const LAMP = '44444444-4444-4444-8444-444444444444';
const PIN = '66666666-6666-4666-8666-666666666666';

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
    catalog.addProduct({ productId: KETTLE, name: 'Чайник', priceMinor: 250_000, currency: 'RUB', stock: 5 });
    catalog.addProduct({ productId: MUG, name: 'Кружка', priceMinor: 49_900, currency: 'RUB', stock: 10 });
    catalog.addProduct({ productId: BOOK, name: 'Book', priceMinor: 1_999, currency: 'USD', stock: 4 });
    catalog.addProduct({ productId: LAMP, name: 'Lamp', priceMinor: 4_500, currency: 'USD', stock: 2 });
    addCartItem = new AddCartItem(carts, catalog, tx);
    placeOrder = new PlaceOrder(carts, orders, catalog, events, tx, new SequentialIds(), clock);
    cancelOrder = new CancelOrder(orders, catalog, events, tx, clock);
  });

  it('places an order from the cart, deducts stock and empties the cart', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 2 });
    await addCartItem.execute(customer, { productId: MUG, quantity: 3 });

    const order = await placeOrder.execute(customer, { deliveryAddress: address });

    assert.equal(order.status, 'pending_payment');
    assert.equal(order.currency, 'RUB');
    // 6 497 ₽ — больше 5000 ₽, поэтому скидка 10%.
    assert.equal(order.subtotalMinor, 2 * 250_000 + 3 * 49_900);
    assert.deepEqual(order.discount, { kind: 'large_order', percent: 10, amountMinor: 64_970 });
    assert.equal(order.totalMinor, 649_700 - 64_970);
    assert.equal(catalog.products.get(KETTLE)?.stock, 3);
    assert.equal(catalog.products.get(MUG)?.stock, 7);
    assert.ok((await carts.get(customer.userId)).isEmpty());
    assert.equal(events.published[0]?.type, ORDER_PLACED);
    assert.equal(order.deliveryRegion, 'RU-MOW');
    assert.deepEqual(order.deliveryAddress, address);
    assert.equal((events.published[0] as OrderPlaced).deliveryRegion, 'RU-MOW');
  });

  it('takes the delivery region from the address and normalizes it', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, {
      deliveryAddress: { region: ' ru-spe ', city: 'Санкт-Петербург', line: 'Невский пр., д. 1' },
    });
    assert.equal(order.deliveryRegion, 'RU-SPE');
    assert.equal(order.deliveryAddress?.postalCode, null);
  });

  it('rejects an invalid delivery address before reserving stock', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    await assert.rejects(
      placeOrder.execute(customer, { deliveryAddress: { ...address, region: 'Moscow' } }),
      ValidationError,
    );
    await assert.rejects(placeOrder.execute(customer, { deliveryAddress: { ...address, city: ' ' } }), ValidationError);
    assert.equal(catalog.products.get(MUG)?.stock, 10);
    assert.equal(orders.orders.size, 0);
  });

  it('places an order in the currency of its products', async () => {
    await addCartItem.execute(customer, { productId: BOOK, quantity: 2 });
    await addCartItem.execute(customer, { productId: LAMP, quantity: 1 });

    const order = await placeOrder.execute(customer, { deliveryAddress: address });

    assert.equal(order.currency, 'USD');
    assert.equal(order.totalMinor, 2 * 1_999 + 4_500);
    const placed = events.published[0] as OrderPlaced;
    assert.equal(placed.currency, 'USD');
    assert.equal(placed.totalMinor, order.totalMinor);
  });

  it('does not let products in different currencies into one cart', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 1 });
    await assert.rejects(addCartItem.execute(customer, { productId: BOOK, quantity: 1 }), MixedCurrencyOrderError);

    const cart = await new GetCart(carts, catalog).execute(customer);
    assert.deepEqual(
      cart.items.map((item) => item.productId),
      [KETTLE],
    );
    assert.deepEqual(cart.totals, [{ currency: 'RUB', amountMinor: 250_000 }]);
    assert.equal(cart.mixedCurrencies, false);
  });

  it('refuses to place an order when a product in the cart has since changed currency', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 1 });
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    // Администратор перевёл кружку в евро уже после того, как она попала в корзину.
    catalog.addProduct({ productId: MUG, name: 'Кружка', priceMinor: 500, currency: 'EUR', stock: 10 });

    const cart = await new GetCart(carts, catalog).execute(customer);
    assert.equal(cart.mixedCurrencies, true);
    assert.equal(cart.totals.length, 2);

    await assert.rejects(placeOrder.execute(customer, { deliveryAddress: address }), MixedCurrencyOrderError);
    assert.equal(orders.orders.size, 0);
  });

  it('marks an order below the minimum amount as not payable and tells payments so', async () => {
    catalog.addProduct({ productId: PIN, name: 'Значок', priceMinor: 50_00, currency: 'RUB', stock: 10 });
    await addCartItem.execute(customer, { productId: PIN, quantity: 1 });

    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    assert.equal(order.minimumPaymentMinor, 100_00);
    assert.equal(order.meetsMinimumPayment, false);

    const forPayment = await new OrdersFacade(orders).lockOrderForPayment(order.id);
    assert.equal(forPayment?.meetsMinimumPayment, false);
    assert.equal(forPayment?.minimumPaymentMinor, 100_00);

    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());
    await assert.rejects(
      markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountMinor: 50_00, currency: 'RUB' }),
      OrderBelowMinimumPaymentError,
    );
    // Такой заказ можно отменить, остаток вернётся на склад.
    await cancelOrder.execute(customer, { orderId: order.id, reason: 'Не могу оплатить' });
    assert.equal(catalog.products.get(PIN)?.stock, 10);
  });

  it('applies promo code SALE20 entered at checkout to the order total', async () => {
    await addCartItem.execute(customer, { productId: BOOK, quantity: 2 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address, promoCode: 'sale20' });

    assert.equal(order.subtotalMinor, 3_998);
    assert.deepEqual(order.discount, { kind: 'promo_code', percent: 20, amountMinor: 800 });
    assert.equal(order.promoCode, 'SALE20');
    assert.equal(order.totalMinor, 3_198);
    const placed = events.published[0] as OrderPlaced;
    assert.equal(placed.subtotalMinor, 3_998);
    assert.equal(placed.discountMinor, 800);
    assert.equal(placed.totalMinor, 3_198);

    // Платёж, возврат и минимальная сумма работают с суммой после скидки.
    const forPayment = await new OrdersFacade(orders).lockOrderForPayment(order.id);
    assert.equal(forPayment?.amountMinor, 3_198);
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());
    await assert.rejects(
      markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountMinor: 3_998, currency: 'USD' }),
      OrderOverpaymentError,
    );
    await markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountMinor: 3_198, currency: 'USD' });
    const cancelled = await cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' });
    assert.equal(cancelled.refundMinor, 3_198);
    assert.equal((events.published.at(-1) as OrderCancelled).refundMinor, 3_198);
  });

  it('accepts several partial payments and marks the order paid when they reach the total', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 3 }); // 1 497 ₽
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());

    await markPaid.execute({ orderId: order.id, paymentId: 'card-1', amountMinor: 100_000, currency: 'RUB' });
    let current = await new GetOrder(orders).execute(customer, order.id);
    assert.equal(current.status, 'pending_payment');
    assert.equal(current.paidMinor, 100_000);
    assert.equal(current.outstandingMinor, 49_700);
    const received = events.published.at(-1) as OrderPaymentReceived;
    assert.equal(received.type, ORDER_PAYMENT_RECEIVED);
    assert.equal(received.outstandingMinor, 49_700);
    assert.equal((await new OrdersFacade(orders).lockOrderForPayment(order.id))?.outstandingMinor, 49_700);

    // Повторная доставка события не засчитывает платёж дважды.
    const published = events.published.length;
    await markPaid.execute({ orderId: order.id, paymentId: 'card-1', amountMinor: 100_000, currency: 'RUB' });
    assert.equal(events.published.length, published);

    // Переплата запрещена.
    await assert.rejects(
      markPaid.execute({ orderId: order.id, paymentId: 'paypal-1', amountMinor: 49_701, currency: 'RUB' }),
      OrderOverpaymentError,
    );

    await markPaid.execute({ orderId: order.id, paymentId: 'paypal-1', amountMinor: 49_700, currency: 'RUB' });
    current = await new GetOrder(orders).execute(customer, order.id);
    assert.equal(current.status, 'paid');
    assert.equal(current.outstandingMinor, 0);
    assert.deepEqual(
      current.payments.map((p) => [p.paymentId, p.amountMinor]),
      [
        ['card-1', 100_000],
        ['paypal-1', 49_700],
      ],
    );
    const paid = events.published.at(-1) as OrderPaid;
    assert.equal(paid.type, ORDER_PAID);
    assert.deepEqual(paid.paymentIds, ['card-1', 'paypal-1']);
  });

  it('cancels a partially paid order and requests a refund of everything received', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 3 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());
    await markPaid.execute({ orderId: order.id, paymentId: 'card-1', amountMinor: 30_000, currency: 'RUB' });
    await markPaid.execute({ orderId: order.id, paymentId: 'paypal-1', amountMinor: 20_000, currency: 'RUB' });

    const cancelled = await cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' });

    assert.equal(cancelled.refundMinor, 50_000);
    assert.equal((events.published.at(-1) as OrderCancelled).refundMinor, 50_000);
  });

  it('applies only the larger discount when both apply', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 3 }); // 7 500 ₽
    const order = await placeOrder.execute(customer, { deliveryAddress: address, promoCode: 'SALE20' });
    assert.deepEqual(order.discount, { kind: 'promo_code', percent: 20, amountMinor: 150_000 });
    assert.equal(order.totalMinor, 600_000);
  });

  it('rejects an unknown promo code before reserving stock', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    await assert.rejects(placeOrder.execute(customer, { deliveryAddress: address, promoCode: 'FREE100' }), UnknownPromoCodeError);
    assert.equal(orders.orders.size, 0);
    assert.equal(catalog.products.get(MUG)?.stock, 10);
    assert.equal((await carts.get(customer.userId)).isEmpty(), false);
  });

  it('checks the minimum payment against the total after discount', async () => {
    catalog.addProduct({ productId: PIN, name: 'Значок', priceMinor: 110_00, currency: 'RUB', stock: 10 });
    await addCartItem.execute(customer, { productId: PIN, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address, promoCode: 'SALE20' });

    assert.equal(order.totalMinor, 88_00);
    assert.equal(order.meetsMinimumPayment, false);
    const forPayment = await new OrdersFacade(orders).lockOrderForPayment(order.id);
    assert.equal(forPayment?.meetsMinimumPayment, false);
  });

  it('refuses to place an order from an empty cart', async () => {
    await assert.rejects(placeOrder.execute(customer, { deliveryAddress: address }), EmptyCartError);
  });

  it('cancels an unpaid order and returns stock to the warehouse', async () => {
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 2 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });

    const cancelled = await cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' });

    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancellationReason, 'Передумал');
    assert.equal(cancelled.refundMinor, null);
    assert.equal(catalog.products.get(KETTLE)?.stock, 5);
    assert.equal(events.published.at(-1)?.type, ORDER_CANCELLED);
  });

  it('cancels a paid order, returns stock and requests a refund of the full amount in the order currency', async () => {
    await addCartItem.execute(customer, { productId: BOOK, quantity: 2 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());
    await markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountMinor: order.totalMinor, currency: 'USD' });

    const cancelled = await cancelOrder.execute(customer, { orderId: order.id, reason: 'Нашёл дешевле' });

    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.refundMinor, order.totalMinor);
    assert.equal(catalog.products.get(BOOK)?.stock, 4);
    const event = events.published.at(-1) as OrderCancelled;
    assert.equal(event.type, ORDER_CANCELLED);
    assert.equal(event.refundMinor, order.totalMinor);
    assert.equal(event.currency, 'USD');
    assert.equal(event.reason, 'Нашёл дешевле');
  });

  it('requires a cancellation reason', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });

    await assert.rejects(cancelOrder.execute(customer, { orderId: order.id, reason: '  ' }), ValidationError);
    assert.equal((await orders.findById(order.id))?.status, 'pending_payment');
    assert.equal(catalog.products.get(MUG)?.stock, 9);
  });

  it('lets only staff with orders.assemble start assembly', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const startAssembly = new StartOrderAssembly(orders, events, new NoTransaction(), new FixedClock());

    await assert.rejects(startAssembly.execute(customer, order.id), ForbiddenError);
    await assert.rejects(startAssembly.execute(manager, order.id), ForbiddenError);
    const started = await startAssembly.execute(admin, order.id);

    assert.ok(started.assemblyStartedAt);
    assert.equal(events.published.at(-1)?.type, ORDER_ASSEMBLY_STARTED);
    await assert.rejects(startAssembly.execute(admin, order.id), OrderNotAssemblableError);
  });

  it('does not cancel a paid order once assembly has started', async () => {
    await addCartItem.execute(customer, { productId: BOOK, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const tx = new NoTransaction();
    await new MarkOrderPaid(orders, events, tx, new FixedClock()).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    await new StartOrderAssembly(orders, events, tx, new FixedClock()).execute(admin, order.id);
    const published = events.published.length;

    await assert.rejects(cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' }), OrderAssemblyStartedError);
    await assert.rejects(cancelOrder.execute(admin, { orderId: order.id, reason: 'Нет на складе' }), OrderAssemblyStartedError);

    assert.equal((await orders.findById(order.id))?.status, 'paid');
    assert.equal(catalog.products.get(BOOK)?.stock, 3);
    assert.equal(events.published.length, published); // возврат не запрошен
  });

  it('does not cancel an unpaid order once assembly has started', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    await new StartOrderAssembly(orders, events, new NoTransaction(), new FixedClock()).execute(admin, order.id);

    await assert.rejects(cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' }), OrderAssemblyStartedError);
    await assert.rejects(cancelOrder.execute(admin, { orderId: order.id, reason: 'Нет оплаты' }), OrderAssemblyStartedError);
    assert.equal((await orders.findById(order.id))?.status, 'pending_payment');
    assert.equal(catalog.products.get(MUG)?.stock, 9);
  });

  it('does not accept a payment in a currency other than the order currency', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const markPaid = new MarkOrderPaid(orders, events, new NoTransaction(), new FixedClock());

    await assert.rejects(
      markPaid.execute({ orderId: order.id, paymentId: 'pay-1', amountMinor: order.totalMinor, currency: 'EUR' }),
      PaymentAmountMismatchError,
    );
    assert.equal((await orders.findById(order.id))?.status, 'pending_payment');
  });

  it('does not cancel a delivered order', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const tx = new NoTransaction();
    await new MarkOrderPaid(orders, events, tx, new FixedClock()).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    const markDelivered = new MarkOrderDelivered(orders, events, tx, new FixedClock());
    await assert.rejects(markDelivered.execute(customer, order.id), { code: 'FORBIDDEN' });
    // Без начатой сборки доставить нельзя.
    await assert.rejects(markDelivered.execute(admin, order.id), OrderNotDeliverableError);
    await new StartOrderAssembly(orders, events, tx, new FixedClock()).execute(admin, order.id);
    await markDelivered.execute(admin, order.id);

    await assert.rejects(cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' }), OrderAlreadyDeliveredError);
    await assert.rejects(cancelOrder.execute(admin, { orderId: order.id, reason: 'Ошибка' }), OrderAlreadyDeliveredError);
    assert.equal(catalog.products.get(MUG)?.stock, 9);
  });

  it('cannot cancel an order twice', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    await cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' });
    await assert.rejects(cancelOrder.execute(customer, { orderId: order.id, reason: 'Ещё раз' }), OrderNotCancellableError);
    assert.equal(catalog.products.get(MUG)?.stock, 10);
  });

  it('shows customers only their own orders while admins see all orders of their region', async () => {
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const mine = await placeOrder.execute(customer, { deliveryAddress: address });
    await addCartItem.execute(otherCustomer, { productId: MUG, quantity: 1 });
    await placeOrder.execute(otherCustomer, { deliveryAddress: address });
    await addCartItem.execute(otherCustomer, { productId: MUG, quantity: 1 });
    await placeOrder.execute(otherCustomer, { deliveryAddress: otherRegionAddress });

    const listOrders = new ListOrders(orders);
    const page = { limit: 20, offset: 0 };
    assert.equal((await listOrders.execute(customer, { page })).length, 1);
    // Покупатель видит свои заказы в любом регионе — регион на него не влияет.
    assert.equal((await listOrders.execute(otherCustomer, { page })).length, 2);
    // Администратор московского региона не видит заказ с доставкой в Санкт-Петербург.
    const adminOrders = await listOrders.execute(admin, { page });
    assert.equal(adminOrders.length, 2);
    assert.ok(adminOrders.every((order) => order.deliveryRegion === 'RU-MOW'));
    assert.equal((await listOrders.execute({ ...admin, region: 'RU-SPE' }, { page })).length, 1);

    const getOrder = new GetOrder(orders);
    await assert.rejects(getOrder.execute(otherCustomer, mine.id), OrderNotFoundError);
    assert.equal((await getOrder.execute(admin, mine.id)).id, mine.id);
  });

  it('lets an administrator assemble, deliver and cancel only orders of their region', async () => {
    const otherAdmin = { ...admin, region: 'RU-SPE' };
    const tx = new NoTransaction();
    const startAssembly = new StartOrderAssembly(orders, events, tx, new FixedClock());
    const markDelivered = new MarkOrderDelivered(orders, events, tx, new FixedClock());
    await addCartItem.execute(customer, { productId: MUG, quantity: 2 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });

    await assert.rejects(getOrderAs(otherAdmin, order.id), OrderNotFoundError);
    await assert.rejects(cancelOrder.execute(otherAdmin, { orderId: order.id, reason: 'Нет на складе' }), OrderNotFoundError);
    await assert.rejects(startAssembly.execute(otherAdmin, order.id), OrderNotFoundError);

    await new MarkOrderPaid(orders, events, tx, new FixedClock()).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    await startAssembly.execute(admin, order.id);
    await assert.rejects(markDelivered.execute(otherAdmin, order.id), OrderNotFoundError);
    // Администратор без региона не работает ни с одним заказом.
    await assert.rejects(markDelivered.execute({ ...admin, region: null }, order.id), OrderNotFoundError);
    assert.equal((await markDelivered.execute(admin, order.id)).status, 'delivered');
  });

  it('returns part of a paid order with a discounted refund, puts items back in stock and keeps the order', async () => {
    const tx = new NoTransaction();
    const returnItems = new ReturnOrderItems(orders, catalog, events, tx, new SequentialIds(), new FixedClock());
    await addCartItem.execute(customer, { productId: KETTLE, quantity: 2 });
    await addCartItem.execute(customer, { productId: MUG, quantity: 3 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    // 649 700 − 10% = 584 730.
    await new MarkOrderPaid(orders, events, tx, new FixedClock()).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    assert.equal(catalog.products.get(KETTLE)?.stock, 3);

    const afterFirst = await returnItems.execute(manager, {
      orderId: order.id,
      items: [{ productId: KETTLE, quantity: 1 }],
      reason: 'Брак',
    });
    assert.equal(afterFirst.status, 'paid');
    assert.equal(afterFirst.returns[0]?.amountMinor, 225_000); // 250 000 − 10%
    assert.equal(afterFirst.refundedMinor, 225_000);
    assert.equal(afterFirst.items.find((i) => i.productId === KETTLE)?.returnedQuantity, 1);
    assert.equal(catalog.products.get(KETTLE)?.stock, 4);
    const event = events.published.at(-1) as OrderItemsReturned;
    assert.equal(event.type, ORDER_ITEMS_RETURNED);
    assert.equal(event.refundMinor, 225_000);
    assert.equal(event.reason, 'Брак');
    assert.deepEqual(event.items, [{ productId: KETTLE, quantity: 1 }]);

    const afterSecond = await returnItems.execute(admin, {
      orderId: order.id,
      items: [{ productId: MUG, quantity: 2 }],
      reason: 'Не подошли',
    });
    assert.equal(afterSecond.returns.length, 2);
    assert.equal(afterSecond.refundedMinor, 225_000 + 89_820); // 2 × 49 900 − 10%
    assert.equal(catalog.products.get(MUG)?.stock, 9);

    await assert.rejects(
      returnItems.execute(manager, { orderId: order.id, items: [{ productId: KETTLE, quantity: 2 }], reason: 'Брак' }),
      ReturnQuantityExceededError,
    );

    // Отмена после частичного возврата: на склад — только оставшееся, к возврату — только остаток оплаты.
    const cancelled = await cancelOrder.execute(customer, { orderId: order.id, reason: 'Передумал' });
    assert.equal(cancelled.refundMinor, order.totalMinor - 225_000 - 89_820);
    assert.equal(catalog.products.get(KETTLE)?.stock, 5);
    assert.equal(catalog.products.get(MUG)?.stock, 10);
  });

  it('lets only staff of the delivery region return items and only for a fully paid order', async () => {
    const tx = new NoTransaction();
    const returnItems = new ReturnOrderItems(orders, catalog, events, tx, new SequentialIds(), new FixedClock());
    await addCartItem.execute(customer, { productId: MUG, quantity: 2 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    const input = { orderId: order.id, items: [{ productId: MUG, quantity: 1 }], reason: 'Брак' };

    await assert.rejects(returnItems.execute(admin, input), OrderNotReturnableError);
    await new MarkOrderPaid(orders, events, tx, new FixedClock()).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });

    await assert.rejects(returnItems.execute(customer, input), ForbiddenError);
    await assert.rejects(returnItems.execute({ ...manager, region: 'RU-SPE' }, input), OrderNotFoundError);
    await assert.rejects(returnItems.execute({ ...admin, region: null }, input), OrderNotFoundError);
    assert.equal((await orders.findById(order.id))?.returns.length, 0);
    assert.equal(catalog.products.get(MUG)?.stock, 8);
  });

  function getOrderAs(principal: typeof admin, orderId: string) {
    return new GetOrder(orders).execute(principal, orderId);
  }
});
