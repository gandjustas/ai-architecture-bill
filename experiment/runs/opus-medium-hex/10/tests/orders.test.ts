/**
 * Тесты домена и use cases на in-memory адаптерах — без Express и PostgreSQL.
 * Запуск: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Money } from '../src/shared/domain/money';
import { Actor } from '../src/shared/domain/actor';
import { parseRegion, Region } from '../src/shared/domain/region';
import { User } from '../src/users/domain/user';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../src/shared/domain/errors';
import { InProcessEventBus } from '../src/shared/infrastructure/inProcessEventBus';
import { Clock, IdGenerator, TransactionRunner } from '../src/shared/application/ports';
import { Product } from '../src/catalog/domain/product';
import { ProductRepository } from '../src/catalog/application/ports';
import { CatalogService } from '../src/catalog/application/catalogApi';
import { Cart } from '../src/orders/domain/cart';
import { Order } from '../src/orders/domain/order';
import { CartRepository, OrderRepository } from '../src/orders/application/ports';
import { AddItemToCart, GetCart } from '../src/orders/application/cartUseCases';
import { CurrencyMismatchError } from '../src/shared/domain/money';
import { calculateDiscount } from '../src/orders/domain/discountPolicy';
import { formatMoney } from '../src/notifications/domain/notification';
import { PayPalCreateOrderRequest } from '../src/payments/infrastructure/paypal/payPalApi';
import {
  CancelOrder,
  ListOrders,
  MarkOrderDelivered,
  RecordOrderPayment,
  PlaceOrder,
  ReturnOrderItems,
  StartOrderAssembly,
} from '../src/orders/application/orderUseCases';
import { OrdersPaymentService } from '../src/orders/application/ordersPaymentApi';
import { CatalogGatewayAdapter } from '../src/orders/infrastructure/catalogGatewayAdapter';
import { subscribeOrdersToPaymentEvents } from '../src/orders/infrastructure/paymentEventsSubscriber';
import { Payment } from '../src/payments/domain/payment';
import { Refund } from '../src/payments/domain/refund';
import { PaymentRepository, RefundRepository } from '../src/payments/application/ports';
import {
  CapturePayPalPayment,
  ListOrderPayments,
  ListOrderRefunds,
  PayByCard,
  RefundPayment,
  StartPayPalPayment,
} from '../src/payments/application/useCases';
import { subscribePaymentsToOrderEvents } from '../src/payments/infrastructure/orderEventsSubscriber';
import { NotifyOrderCancelled, NotifyRefundIssued } from '../src/notifications/application/useCases';
import { ConsoleNotificationSender } from '../src/notifications/infrastructure/consoleNotificationSender';
import { subscribeNotifications } from '../src/notifications/infrastructure/eventSubscriptions';
import { OrdersGatewayAdapter } from '../src/payments/infrastructure/ordersGatewayAdapter';
import { StubCardPaymentGateway } from '../src/payments/infrastructure/stubPaymentGateway';
import { FakePayPalApi } from '../src/payments/infrastructure/paypal/payPalApi';
import { PayPalGatewayAdapter, toPayPalValue } from '../src/payments/infrastructure/paypal/payPalGatewayAdapter';

// --- in-memory адаптеры ---------------------------------------------------
class MemoryProducts implements ProductRepository {
  readonly items = new Map<string, Product>();
  async findById(id: string) {
    return this.items.get(id) ?? null;
  }
  async findByIds(ids: readonly string[]) {
    return [...ids].sort().flatMap((id) => (this.items.has(id) ? [this.items.get(id)!] : []));
  }
  async list() {
    return [...this.items.values()];
  }
  async save(p: Product) {
    this.items.set(p.id, p);
  }
}

class MemoryCarts implements CartRepository {
  private readonly items = new Map<string, Cart>();
  async get(customerId: string) {
    return Cart.restore(customerId, this.items.get(customerId)?.lines ?? []);
  }
  async save(cart: Cart) {
    this.items.set(cart.customerId, Cart.restore(cart.customerId, cart.lines));
  }
}

class MemoryOrders implements OrderRepository {
  private readonly items = new Map<string, Order>();
  async findById(id: string) {
    return this.items.get(id) ?? null;
  }
  async listByCustomer(customerId: string) {
    return [...this.items.values()].filter((o) => o.customerId === customerId);
  }
  async listByDeliveryRegion(region: Region) {
    return [...this.items.values()].filter((o) => o.deliveryRegion === region);
  }
  async save(o: Order) {
    this.items.set(o.id, o);
  }
}

class MemoryPayments implements PaymentRepository {
  readonly items: Payment[] = [];
  async findById(id: string) {
    return this.items.find((p) => p.id === id) ?? null;
  }
  async save(p: Payment) {
    if (!this.items.includes(p)) this.items.push(p);
  }
  async listByOrder(orderId: string) {
    return this.items.filter((p) => p.orderId === orderId);
  }
}

class MemoryRefunds implements RefundRepository {
  readonly items: Refund[] = [];
  async save(r: Refund) {
    // По платежу может быть несколько возвратов; уникален ключ запроса.
    if (this.items.some((x) => x.requestKey === r.requestKey)) throw new ConflictError('уже возвращён');
    this.items.push(r);
  }
  async findByRequestKey(requestKey: string) {
    return this.items.find((r) => r.requestKey === requestKey) ?? null;
  }
  async listByOrder(orderId: string) {
    return this.items.filter((r) => r.orderId === orderId);
  }
}

/** Транзакция без отката данных, но с честной семантикой afterCommit. */
class MemoryTx implements TransactionRunner {
  private depth = 0;
  private queue: (() => Promise<void>)[] = [];

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.depth++;
    try {
      const result = await work();
      if (this.depth === 1) {
        const actions = this.queue;
        this.queue = [];
        for (const action of actions) await action();
      }
      return result;
    } catch (error) {
      if (this.depth === 1) this.queue = [];
      throw error;
    } finally {
      this.depth--;
    }
  }

  async afterCommit(action: () => Promise<void>) {
    if (this.depth > 0) this.queue.push(action);
    else await action();
  }
}

const tx = new MemoryTx();
const clock: Clock = { now: () => new Date('2026-06-01T00:00:00Z') };
let seq = 0;
const ids: IdGenerator = { next: () => `id-${++seq}` };

function setup() {
  const products = new MemoryProducts();
  const carts = new MemoryCarts();
  const orders = new MemoryOrders();
  const payments = new MemoryPayments();
  const bus = new InProcessEventBus();
  const catalog = new CatalogGatewayAdapter(new CatalogService(products, tx, clock));
  subscribeOrdersToPaymentEvents(bus, new RecordOrderPayment(orders, bus, tx, clock));
  const ordersGateway = new OrdersGatewayAdapter(new OrdersPaymentService(orders, tx));
  const paypal = new PayPalGatewayAdapter(new FakePayPalApi());
  const card = new StubCardPaymentGateway();
  const refunds = new MemoryRefunds();
  const sender = new ConsoleNotificationSender(() => undefined);
  const recipients = { emailOf: async (id: string) => `${id}@example.com` };
  subscribeNotifications(bus, {
    orderCancelled: new NotifyOrderCancelled(recipients, sender, tx),
    refundIssued: new NotifyRefundIssued(recipients, sender, tx),
  });
  const refundPayment = new RefundPayment(payments, refunds, card, paypal, bus, tx, ids, clock);
  subscribePaymentsToOrderEvents(bus, refundPayment);
  return {
    refundPayment,
    listOrderPayments: new ListOrderPayments(ordersGateway, payments),
    listOrderRefunds: new ListOrderRefunds(ordersGateway, refunds),
    products,
    carts,
    payments,
    refunds,
    sender,
    markDelivered: new MarkOrderDelivered(orders, bus, tx, clock),
    startAssembly: new StartOrderAssembly(orders, bus, tx, clock),
    addToCart: new AddItemToCart(carts, catalog, tx),
    getCart: new GetCart(carts, catalog),
    placeOrder: new PlaceOrder(carts, orders, catalog, bus, tx, ids, clock),
    cancelOrder: new CancelOrder(orders, catalog, bus, tx, clock),
    returnItems: new ReturnOrderItems(orders, catalog, bus, tx, ids, clock),
    listOrders: new ListOrders(orders),
    payByCard: new PayByCard(ordersGateway, card, payments, bus, tx, ids, clock),
    startPayPal: new StartPayPalPayment(ordersGateway, paypal, payments, bus, tx, ids, clock),
    capturePayPal: new CapturePayPalPayment(ordersGateway, paypal, payments, bus, tx, clock),
  };
}

const MOW = parseRegion('MOW');
const SPB = parseRegion('SPB');
const alice: Actor = { userId: 'alice', role: 'customer', region: null };
const bob: Actor = { userId: 'bob', role: 'customer', region: SPB };
const admin: Actor = { userId: 'root', role: 'admin', region: MOW };
const manager: Actor = { userId: 'mary', role: 'manager', region: MOW };
const support: Actor = { userId: 'sam', role: 'support', region: MOW };
const adminSpb: Actor = { userId: 'root-spb', role: 'admin', region: SPB };
const managerSpb: Actor = { userId: 'mike', role: 'manager', region: SPB };
const supportSpb: Actor = { userId: 'sue', role: 'support', region: SPB };
const toMoscow = { deliveryAddress: { region: 'mow', city: 'Москва', street: 'Тверская, 1', postalCode: '125009' } };
const toSpb = { deliveryAddress: { region: 'SPB', city: 'Санкт-Петербург', street: 'Невский, 1' } };
const goodCard = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123', holder: 'ALICE' };
const redirects = { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' };
const changedMind = 'Передумал покупать';

async function seed(ctx: ReturnType<typeof setup>, stock = 5) {
  await ctx.products.save(Product.create({ id: 'p1', name: 'Чайник', price: Money.of(199_900, 'RUB'), stock, now: clock.now() }));
  const cart = Cart.empty(alice.userId);
  cart.add('p1', 2);
  await ctx.carts.save(cart);
}

// --- тесты ----------------------------------------------------------------
test('оформление заказа списывает остатки и очищает корзину', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  assert.deepEqual(order.total, { amountMinor: 399_800, currency: 'RUB' });
  assert.equal(order.currency, 'RUB');
  assert.equal(order.status, 'PENDING_PAYMENT');
  assert.equal(ctx.products.items.get('p1')!.stock, 3);
  assert.ok((await ctx.carts.get(alice.userId)).isEmpty);
});

test('нельзя заказать больше, чем есть на складе', async () => {
  const ctx = setup();
  await seed(ctx, 1);
  await assert.rejects(ctx.placeOrder.execute(alice, toMoscow), ConflictError);
  assert.equal(ctx.products.items.get('p1')!.stock, 1);
});

test('отмена неоплаченного заказа возвращает остатки', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const cancelled = await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
});

test('оплата картой переводит заказ в PAID, повторная оплата запрещена', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.equal(payment.status, 'SUCCEEDED');
  assert.equal(payment.method, 'CARD');
  assert.deepEqual(payment.amount, { amountMinor: 399_800, currency: 'RUB' });
  const [paid] = await ctx.listOrders.execute(alice);
  assert.equal(paid.status, 'PAID');
  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard), ConflictError);
});

test('отмена неоплаченного заказа: уведомление без возврата', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal(ctx.refunds.items.length, 0);
  assert.equal(ctx.sender.sent.length, 1);
  assert.equal(ctx.sender.sent[0].recipientEmail, 'alice@example.com');
});

test('отмена оплаченного картой заказа: возврат на карту, остатки на склад, уведомления', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);

  const cancelled = await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
  assert.equal(ctx.refunds.items.length, 1);
  assert.equal(ctx.refunds.items[0].method, 'CARD');
  assert.ok(ctx.refunds.items[0].amount.equals(Money.of(399_800, 'RUB')));
  assert.equal(ctx.payments.items[0].status, 'REFUNDED');
  assert.deepEqual(
    ctx.sender.sent.map((n) => n.subject),
    [`Заказ ${order.id} отменён`, `Возврат по заказу ${order.id}`],
  );
  assert.match(ctx.sender.sent[1].body, /3 998,00 ₽ на банковскую карту/);
  // Причину отмены передаёт отменяющий — она попадает в заказ, возврат и оба уведомления.
  assert.equal(cancelled.cancellationReason, changedMind);
  assert.equal(ctx.refunds.items[0].reason, changedMind);
  assert.match(ctx.sender.sent[0].body, /Причина: Передумал покупать/);
  assert.match(ctx.sender.sent[1].body, /Причина возврата: Передумал покупать/);
});

test('отмена оплаченного через PayPal заказа: возврат через PayPal', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  await ctx.capturePayPal.execute(alice, started.id);

  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal(ctx.refunds.items[0].method, 'PAYPAL');
  assert.match(ctx.refunds.items[0].providerRefundId, /^REF-/);
  assert.match(ctx.sender.sent[1].body, /на счёт PayPal/);
});

test('доставленный заказ отменить нельзя; доставку отмечает только администратор', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await assert.rejects(ctx.markDelivered.execute(admin, order.id), ConflictError); // ещё не оплачен
  await ctx.payByCard.execute(alice, order.id, goodCard);
  await assert.rejects(ctx.markDelivered.execute(alice, order.id), ForbiddenError);
  await assert.rejects(
    ctx.markDelivered.execute(admin, order.id),
    (error: Error & { code?: string }) => error.code === 'ORDER_NOT_ASSEMBLED',
  );
  await ctx.startAssembly.execute(admin, order.id);

  const delivered = await ctx.markDelivered.execute(admin, order.id);
  assert.equal(delivered.status, 'DELIVERED');
  await assert.rejects(
    ctx.cancelOrder.execute(alice, order.id, changedMind),
    (error: Error & { code?: string }) => error.code === 'ORDER_ALREADY_DELIVERED',
  );
  assert.equal(ctx.refunds.items.length, 0);
  assert.equal(ctx.sender.sent.length, 0);
});

test('отклонённый платёж сохраняется, заказ остаётся неоплаченным', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await assert.rejects(
    ctx.payByCard.execute(alice, order.id, { ...goodCard, number: '4000000000000002' }),
    (error: Error & { code?: string }) => error.code === 'PAYMENT_DECLINED',
  );
  assert.equal(ctx.payments.items[0].status, 'DECLINED');
  const [pending] = await ctx.listOrders.execute(alice);
  assert.equal(pending.status, 'PENDING_PAYMENT');
});

test('покупатель видит только свои заказы, администратор — все', async () => {
  const ctx = setup();
  await seed(ctx);
  await ctx.placeOrder.execute(alice, toMoscow);
  assert.equal((await ctx.listOrders.execute(bob)).length, 0);
  assert.equal((await ctx.listOrders.execute(alice)).length, 1);
  assert.equal((await ctx.listOrders.execute(admin)).length, 1);
});

// --- Регионы --------------------------------------------------------------------

const notFound = (error: Error & { code?: string }) => error.code === 'ORDER_NOT_FOUND';

test('регион доставки берётся из адреса, указанного при оформлении', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  assert.equal(order.deliveryRegion, 'MOW'); // 'mow' нормализован
  assert.deepEqual(order.deliveryAddress, { region: 'MOW', city: 'Москва', street: 'Тверская, 1', postalCode: '125009' });
});

test('без корректного адреса заказ не оформляется, остатки не тронуты', async () => {
  const ctx = setup();
  await seed(ctx);
  await assert.rejects(
    ctx.placeOrder.execute(alice, { deliveryAddress: { ...toMoscow.deliveryAddress, region: 'Мск!' } }),
    (error: Error & { code?: string }) => error.code === 'INVALID_REGION',
  );
  await assert.rejects(
    ctx.placeOrder.execute(alice, { deliveryAddress: { ...toMoscow.deliveryAddress, street: '  ' } }),
    (error: Error & { code?: string }) => error.code === 'INVALID_DELIVERY_ADDRESS',
  );
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
});

test('менеджер и администратор видят и отменяют только заказы своего региона доставки', async () => {
  const ctx = setup();
  await seed(ctx);
  const moscowOrder = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.addToCart.execute(alice, 'p1', 1);
  const spbOrder = await ctx.placeOrder.execute(alice, toSpb);

  assert.deepEqual((await ctx.listOrders.execute(manager)).map((o) => o.id), [moscowOrder.id]);
  assert.deepEqual((await ctx.listOrders.execute(managerSpb)).map((o) => o.id), [spbOrder.id]);
  assert.deepEqual((await ctx.listOrders.execute(adminSpb)).map((o) => o.id), [spbOrder.id]);
  assert.equal((await ctx.listOrders.execute(alice)).length, 2); // покупатель — все свои

  // Чужой регион: заказ для сотрудника «не найден» — ни отменить, ни собрать, ни доставить.
  await assert.rejects(ctx.cancelOrder.execute(adminSpb, moscowOrder.id, 'Нет в наличии'), notFound);
  await assert.rejects(ctx.startAssembly.execute(managerSpb, moscowOrder.id), notFound);
  await assert.rejects(ctx.markDelivered.execute(adminSpb, moscowOrder.id), notFound);
  await assert.rejects(ctx.cancelOrder.execute(admin, spbOrder.id, 'Нет в наличии'), notFound);

  // Свой регион: можно.
  const cancelled = await ctx.cancelOrder.execute(adminSpb, spbOrder.id, 'Нет в наличии');
  assert.equal(cancelled.status, 'CANCELLED');
  await ctx.startAssembly.execute(manager, moscowOrder.id);
});

test('сотрудник видит свои покупки в любом регионе, а сотрудник без региона — только свои', async () => {
  const ctx = setup();
  await seed(ctx);
  const moscowOrder = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.addToCart.execute(managerSpb, 'p1', 1);
  const ownOrder = await ctx.placeOrder.execute(managerSpb, toMoscow);

  assert.deepEqual(
    (await ctx.listOrders.execute(managerSpb)).map((o) => o.id),
    [ownOrder.id],
  );
  const noRegionAdmin: Actor = { userId: 'ghost', role: 'admin', region: null };
  assert.equal((await ctx.listOrders.execute(noRegionAdmin)).length, 0);
  await assert.rejects(ctx.cancelOrder.execute(noRegionAdmin, moscowOrder.id, 'тест'), notFound);
});

test('поддержка видит платежи только по заказам своего региона доставки', async () => {
  const ctx = setup();
  await seed(ctx);
  const moscowOrder = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, moscowOrder.id, goodCard);
  await ctx.addToCart.execute(alice, 'p1', 1);
  const spbOrder = await ctx.placeOrder.execute(alice, toSpb);
  await ctx.payByCard.execute(alice, spbOrder.id, goodCard);

  assert.equal((await ctx.listOrderPayments.execute(support, moscowOrder.id)).length, 1);
  await assert.rejects(ctx.listOrderPayments.execute(support, spbOrder.id), notFound);
  await assert.rejects(ctx.listOrderRefunds.execute(support, spbOrder.id), notFound);
  assert.equal((await ctx.listOrderPayments.execute(supportSpb, spbOrder.id)).length, 1);
  await assert.rejects(ctx.listOrderPayments.execute(supportSpb, moscowOrder.id), notFound);
  // Покупатель по-прежнему видит платежи своих заказов в любом регионе.
  assert.equal((await ctx.listOrderPayments.execute(alice, spbOrder.id)).length, 1);
});

test('возврат по чужому платежу — только администратор региона доставки заказа', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  const command = {
    orderId: order.id,
    paymentId: payment.id,
    amount: payment.amount,
    requestKey: `test:${payment.id}`,
    reason: 'тест',
    orderRegion: MOW,
  };

  await assert.rejects(
    ctx.refundPayment.execute({ ...command, initiatedBy: adminSpb }),
    (error: Error & { code?: string }) => error.code === 'FORBIDDEN_PAYMENTS_REFUND',
  );
  const refund = await ctx.refundPayment.execute({ ...command, initiatedBy: admin });
  assert.ok(refund);
});

test('сотруднику нужен регион, покупателю — нет', () => {
  const base = { id: 'u-1', email: 'staff@example.com', passwordHash: 'x', createdAt: clock.now() };
  assert.throws(
    () => User.register({ ...base, role: 'manager', region: null }),
    (error: Error & { code?: string }) => error.code === 'REGION_REQUIRED',
  );
  assert.equal(User.register({ ...base, role: 'manager', region: SPB }).toActor().region, 'SPB');
  assert.equal(User.register({ ...base, role: 'customer', region: null }).toActor().region, null);
});

// --- Сборка и причина отмены ---------------------------------------------------

const assemblyStarted = (error: Error & { code?: string }) => error.code === 'ORDER_ASSEMBLY_STARTED';

test('оплаченный заказ после начала сборки отменить нельзя: ни денег, ни остатков не трогаем', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);

  const assembling = await ctx.startAssembly.execute(manager, order.id);
  assert.equal(assembling.assemblyStarted, true);
  assert.equal(assembling.cancellable, false);
  assert.equal(assembling.status, 'PAID');

  await assert.rejects(ctx.cancelOrder.execute(alice, order.id, changedMind), assemblyStarted);
  await assert.rejects(ctx.cancelOrder.execute(admin, order.id, 'Нет на складе'), assemblyStarted);
  assert.equal(ctx.products.items.get('p1')!.stock, 3);
  assert.equal(ctx.refunds.items.length, 0);
  assert.equal(ctx.payments.items[0].status, 'SUCCEEDED');
  assert.equal(ctx.sender.sent.length, 0);
});

test('неоплаченный заказ после начала сборки тоже отменить нельзя, но оплатить можно', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.startAssembly.execute(admin, order.id);

  await assert.rejects(ctx.cancelOrder.execute(alice, order.id, changedMind), assemblyStarted);
  assert.equal(ctx.products.items.get('p1')!.stock, 3);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.equal(payment.status, 'SUCCEEDED');
});

test('сборку начинают менеджер и администратор, один раз и только у действующего заказа', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await assert.rejects(ctx.startAssembly.execute(alice, order.id), ForbiddenError);
  await assert.rejects(ctx.startAssembly.execute(support, order.id), ForbiddenError);

  await ctx.startAssembly.execute(manager, order.id);
  await assert.rejects(
    ctx.startAssembly.execute(admin, order.id),
    (error: Error & { code?: string }) => error.code === 'ORDER_ASSEMBLY_ALREADY_STARTED',
  );

  await ctx.addToCart.execute(alice, 'p1', 1);
  const other = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.cancelOrder.execute(alice, other.id, changedMind);
  await assert.rejects(
    ctx.startAssembly.execute(manager, other.id),
    (error: Error & { code?: string }) => error.code === 'ORDER_NOT_ASSEMBLABLE',
  );
});

test('без причины заказ не отменить', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  for (const reason of ['', '   ', 'x'.repeat(501)]) {
    await assert.rejects(ctx.cancelOrder.execute(alice, order.id, reason), ValidationError);
  }
  const [still] = await ctx.listOrders.execute(alice);
  assert.equal(still.status, 'PENDING_PAYMENT');

  const cancelled = await ctx.cancelOrder.execute(alice, order.id, '  Нашёл дешевле  ');
  assert.equal(cancelled.cancellationReason, 'Нашёл дешевле');
  assert.match(ctx.sender.sent[0].body, /Причина: Нашёл дешевле\./);
});

test('причина отмены администратором приходит покупателю в возврате', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  await ctx.capturePayPal.execute(alice, started.id);

  await ctx.cancelOrder.execute(admin, order.id, 'Товар снят с продажи');
  assert.equal(ctx.refunds.items[0].reason, 'Товар снят с продажи');
  assert.match(ctx.sender.sent[1].body, /на счёт PayPal.*Причина возврата: Товар снят с продажи/);
});

// --- Роли --------------------------------------------------------------------

test('менеджер видит все заказы, но не может отменить чужой', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const all = await ctx.listOrders.execute(manager);
  assert.deepEqual(all.map((o) => o.id), [order.id]);
  await assert.rejects(ctx.cancelOrder.execute(manager, order.id, changedMind), ForbiddenError);
  await assert.rejects(ctx.markDelivered.execute(manager, order.id), ForbiddenError);
  assert.equal(ctx.products.items.get('p1')!.stock, 3);
});

test('администратор отменяет чужой оплаченный заказ: возврат и остатки', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);

  const cancelled = await ctx.cancelOrder.execute(admin, order.id, 'Товар повреждён на складе');
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
  assert.equal(ctx.refunds.items.length, 1);
  assert.equal(ctx.payments.items[0].status, 'REFUNDED');
  assert.ok(ctx.sender.sent.every((n) => n.recipientEmail === 'alice@example.com'));
});

test('поддержка видит платежи и возвраты по любому заказу, но не чужие заказы', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);

  const payments = await ctx.listOrderPayments.execute(support, order.id);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].status, 'SUCCEEDED');
  await assert.rejects(ctx.listOrderPayments.execute(bob, order.id), NotFoundError);
  await assert.rejects(ctx.listOrderPayments.execute(manager, order.id), NotFoundError);

  assert.equal((await ctx.listOrders.execute(support)).length, 0);
  await assert.rejects(ctx.cancelOrder.execute(support, order.id, changedMind), NotFoundError);

  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal((await ctx.listOrderRefunds.execute(support, order.id)).length, 1);
});

test('поддержка не может сделать возврат', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);

  await assert.rejects(
    ctx.refundPayment.execute({
      orderId: order.id,
      paymentId: payment.id,
      amount: payment.amount,
      requestKey: `test:${payment.id}`,
      reason: 'попытка возврата поддержкой',
      initiatedBy: support,
      orderRegion: MOW,
    }),
    (error: Error & { code?: string }) => error.code === 'FORBIDDEN_PAYMENTS_REFUND',
  );
  assert.equal(ctx.refunds.items.length, 0);
  assert.equal(ctx.payments.items[0].status, 'SUCCEEDED');
});

// --- PayPal ------------------------------------------------------------------

test('копейки переводятся в формат сумм PayPal', () => {
  assert.equal(toPayPalValue(Money.of(399_800, 'RUB')), '3998.00');
  assert.equal(toPayPalValue(Money.of(5, 'USD')), '0.05');
});

test('PayPal: создание платежа, подтверждение и списание переводят заказ в PAID', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);

  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  assert.equal(started.method, 'PAYPAL');
  assert.equal(started.status, 'PENDING');
  assert.match(started.approvalUrl ?? '', /^https:\/\//);
  assert.equal((await ctx.listOrders.execute(alice))[0].status, 'PENDING_PAYMENT');

  const captured = await ctx.capturePayPal.execute(alice, started.id);
  assert.equal(captured.status, 'SUCCEEDED');
  assert.equal(captured.approvalUrl, null);
  assert.equal((await ctx.listOrders.execute(alice))[0].status, 'PAID');

  // Повторный capture идемпотентен.
  assert.equal((await ctx.capturePayPal.execute(alice, started.id)).status, 'SUCCEEDED');
});

test('PayPal: если заказ отменили до списания, платёж прерывается без списания', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  await ctx.cancelOrder.execute(alice, order.id, changedMind);

  await assert.rejects(ctx.capturePayPal.execute(alice, started.id), ConflictError);
  assert.equal(ctx.payments.items[0].status, 'CANCELLED');
  assert.equal(ctx.payments.items[0].providerTransactionId, null);
});

test('PayPal: отказ провайдера сохраняется, заказ можно оплатить картой', async () => {
  const ctx = setup();
  // 1 500 000 ₽ — выше порога, на котором заглушка PayPal отклоняет списание.
  await ctx.products.save(Product.create({ id: 'p1', name: 'Рояль', price: Money.of(150_000_000, 'RUB'), stock: 1, now: clock.now() }));
  const cart = Cart.empty(alice.userId);
  cart.add('p1', 1);
  await ctx.carts.save(cart);
  const order = await ctx.placeOrder.execute(alice, toMoscow);

  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  await assert.rejects(
    ctx.capturePayPal.execute(alice, started.id),
    (error: Error & { code?: string }) => error.code === 'PAYMENT_DECLINED',
  );
  assert.equal(ctx.payments.items[0].status, 'DECLINED');

  const byCard = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.equal(byCard.status, 'SUCCEEDED');
});

test('PayPal: чужой платёж подтвердить нельзя', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  await assert.rejects(ctx.capturePayPal.execute(bob, started.id), NotFoundError);
});

// --- Многовалютность -----------------------------------------------------------
async function addProduct(ctx: ReturnType<typeof setup>, id: string, amountMinor: number, currency: 'RUB' | 'USD' | 'EUR') {
  await ctx.products.save(Product.create({ id, name: id, price: Money.of(amountMinor, currency), stock: 10, now: clock.now() }));
}

test('Money: суммы в разных валютах не складываются', () => {
  assert.throws(() => Money.of(100, 'RUB').add(Money.of(100, 'USD')), CurrencyMismatchError);
  assert.ok(!Money.of(100, 'USD').equals(Money.of(100, 'EUR')));
});

test('в корзину нельзя добавить товар в другой валюте', async () => {
  const ctx = setup();
  await addProduct(ctx, 'rub', 10_000, 'RUB');
  await addProduct(ctx, 'usd', 1_000, 'USD');
  await ctx.addToCart.execute(alice, 'rub', 1);
  await assert.rejects(
    ctx.addToCart.execute(alice, 'usd', 1),
    (error: Error & { code?: string }) => error.code === 'MIXED_CURRENCIES',
  );
  const cart = await ctx.getCart.execute(alice);
  assert.equal(cart.items.length, 1);
  assert.equal(cart.currency, 'RUB');
  assert.deepEqual(cart.total, { amountMinor: 10_000, currency: 'RUB' });
});

test('если валюта товара сменилась после добавления в корзину, заказ не оформляется', async () => {
  const ctx = setup();
  await addProduct(ctx, 'a', 1_000, 'EUR');
  await addProduct(ctx, 'b', 2_000, 'EUR');
  await ctx.addToCart.execute(alice, 'a', 1);
  await ctx.addToCart.execute(alice, 'b', 1);
  ctx.products.items.get('b')!.changePrice(Money.of(2_000, 'USD'), clock.now());

  const cart = await ctx.getCart.execute(alice);
  assert.equal(cart.mixedCurrencies, true);
  assert.equal(cart.total, null);
  await assert.rejects(
    ctx.placeOrder.execute(alice, toMoscow),
    (error: Error & { code?: string }) => error.code === 'MIXED_CURRENCIES',
  );
});

test('заказ в USD: оплата и возврат проходят в долларах', async () => {
  const ctx = setup();
  await addProduct(ctx, 'book', 4_999, 'USD');
  await ctx.addToCart.execute(alice, 'book', 2);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  assert.equal(order.currency, 'USD');
  assert.deepEqual(order.total, { amountMinor: 9_998, currency: 'USD' });

  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.deepEqual(payment.amount, { amountMinor: 9_998, currency: 'USD' });

  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.ok(ctx.refunds.items[0].amount.equals(Money.of(9_998, 'USD')));
  assert.match(ctx.sender.sent[1].body, /99,98 \$/);
});

test('PayPal получает сумму в валюте заказа', async () => {
  class SpyPayPalApi extends FakePayPalApi {
    readonly created: PayPalCreateOrderRequest[] = [];
    override async createOrder(request: PayPalCreateOrderRequest) {
      this.created.push(request);
      return super.createOrder(request);
    }
  }
  const api = new SpyPayPalApi();
  await new PayPalGatewayAdapter(api).createCheckout({
    amount: Money.of(4_999, 'EUR'),
    reference: 'p-1',
    description: 'test',
    ...redirects,
  });
  assert.deepEqual(api.created[0].purchase_units[0].amount, { currency_code: 'EUR', value: '49.99' });
});

test('форматирование сумм в уведомлениях', () => {
  assert.equal(formatMoney(Money.of(399_800, 'RUB')), '3 998,00 ₽');
  assert.equal(formatMoney(Money.of(4_999, 'USD')), '49,99 $');
  assert.equal(formatMoney(Money.of(100_000_05, 'EUR')), '100 000,05 €');
});

// --- Минимальная сумма оплаты ----------------------------------------------------

const belowMinimum = (error: Error & { code?: string }) => error.code === 'PAYMENT_BELOW_MINIMUM';

test('заказ меньше 100 ₽ оплатить нельзя ни картой, ни через PayPal', async () => {
  const ctx = setup();
  await addProduct(ctx, 'cheap', 99_99, 'RUB');
  await ctx.addToCart.execute(alice, 'cheap', 1);
  const order = await ctx.placeOrder.execute(alice, toMoscow);

  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard), belowMinimum);
  await assert.rejects(ctx.startPayPal.execute(alice, order.id, redirects), belowMinimum);
  assert.equal(ctx.payments.items.length, 0); // до провайдера дело не дошло
  const [pending] = await ctx.listOrders.execute(alice);
  assert.equal(pending.status, 'PENDING_PAYMENT');
});

test('ровно 100 ₽ оплатить можно', async () => {
  const ctx = setup();
  await addProduct(ctx, 'hundred', 100_00, 'RUB');
  await ctx.addToCart.execute(alice, 'hundred', 1);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.equal(payment.status, 'SUCCEEDED');
});

test('минимум для USD и EUR — 2 единицы валюты', async () => {
  for (const currency of ['USD', 'EUR'] as const) {
    const ctx = setup();
    await addProduct(ctx, 'low', 1_99, currency);
    await addProduct(ctx, 'ok', 2_00, currency);

    await ctx.addToCart.execute(alice, 'low', 1);
    const low = await ctx.placeOrder.execute(alice, toMoscow);
    await assert.rejects(ctx.payByCard.execute(alice, low.id, goodCard), belowMinimum);

    await ctx.addToCart.execute(alice, 'ok', 1);
    const ok = await ctx.placeOrder.execute(alice, toMoscow);
    const payment = await ctx.payByCard.execute(alice, ok.id, goodCard);
    assert.deepEqual(payment.amount, { amountMinor: 2_00, currency });
  }
});

// --- Оплата частями ---------------------------------------------------------------

const rubles = (major: number) => ({ amountMinor: major * 100, currency: 'RUB' as const });
const codeIs = (code: string) => (error: Error & { code?: string }) => error.code === code;

test('оплата частями разными способами: заказ оплачен, когда сумма платежей достигла суммы заказа', async () => {
  const ctx = setup();
  await seed(ctx); // 3998 ₽
  const order = await ctx.placeOrder.execute(alice, toMoscow);

  const first = await ctx.payByCard.execute(alice, order.id, goodCard, rubles(1_000));
  assert.deepEqual(first.amount, rubles(1_000));
  let [current] = await ctx.listOrders.execute(alice);
  assert.equal(current.status, 'PENDING_PAYMENT');
  assert.deepEqual(current.paidAmount, rubles(1_000));
  assert.deepEqual(current.outstanding, rubles(2_998));

  // Остаток — через PayPal, сумма по умолчанию = весь остаток.
  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  assert.deepEqual(started.amount, rubles(2_998));
  await ctx.capturePayPal.execute(alice, started.id);

  [current] = await ctx.listOrders.execute(alice);
  assert.equal(current.status, 'PAID');
  assert.deepEqual(current.outstanding, rubles(0));
  assert.deepEqual(current.payments.map((p) => p.amount), [rubles(1_000), rubles(2_998)]);
  const history = await ctx.listOrderPayments.execute(alice, order.id);
  assert.deepEqual(history.map((p) => [p.method, p.status]), [['CARD', 'SUCCEEDED'], ['PAYPAL', 'SUCCEEDED']]);
});

test('переплата запрещена: платёж больше остатка отклоняется до обращения к провайдеру', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard, rubles(3_000));

  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard, rubles(999)), codeIs('ORDER_OVERPAYMENT'));
  await assert.rejects(
    ctx.startPayPal.execute(alice, order.id, redirects, rubles(1_000)),
    codeIs('ORDER_OVERPAYMENT'),
  );
  assert.equal(ctx.payments.items.length, 1); // лишних попыток нет

  // Ровно остаток — можно, после этого заказ оплачен и больше не принимает платежей.
  await ctx.payByCard.execute(alice, order.id, goodCard, rubles(998));
  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard, rubles(1)), codeIs('ORDER_NOT_PAYABLE'));
  const [paid] = await ctx.listOrders.execute(alice);
  assert.equal(paid.status, 'PAID');
});

test('часть оплаты: в валюте заказа и больше нуля', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard, rubles(0)), codeIs('INVALID_PAYMENT_AMOUNT'));
  await assert.rejects(
    ctx.payByCard.execute(alice, order.id, goodCard, { amountMinor: 1_000, currency: 'USD' }),
    codeIs('PAYMENT_CURRENCY_MISMATCH'),
  );
  assert.equal(ctx.payments.items.length, 0);
});

test('PayPal-платёж, ставший больше остатка, пока покупатель подтверждал, прерывается без списания', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const started = await ctx.startPayPal.execute(alice, order.id, redirects); // на весь остаток 3998 ₽
  await ctx.payByCard.execute(alice, order.id, goodCard, rubles(500)); // тем временем часть оплатили картой

  await assert.rejects(ctx.capturePayPal.execute(alice, started.id), codeIs('PAYMENT_CANCELLED'));
  assert.equal(ctx.payments.items.find((p) => p.id === started.id)!.status, 'CANCELLED');
  const [current] = await ctx.listOrders.execute(alice);
  assert.deepEqual(current.paidAmount, rubles(500));
  assert.equal(current.status, 'PENDING_PAYMENT');
});

test('отмена частично оплаченного заказа возвращает все успешные платежи через их провайдеров', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard, rubles(1_000));
  const started = await ctx.startPayPal.execute(alice, order.id, redirects, rubles(500));
  await ctx.capturePayPal.execute(alice, started.id);
  await ctx.payByCard.execute(alice, order.id, { ...goodCard, number: '4000000000000002' }, rubles(100)).catch(() => {});

  const cancelled = await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
  // Вернули оба успешных платежа, каждый — своим способом и на свою сумму; отклонённый не трогали.
  assert.deepEqual(
    ctx.refunds.items.map((r) => [r.method, r.amount.amountMinor]),
    [['CARD', 1_000_00], ['PAYPAL', 500_00]],
  );
  assert.deepEqual(
    ctx.payments.items.map((p) => p.status),
    ['REFUNDED', 'REFUNDED', 'DECLINED'],
  );
  // Письмо об отмене + по письму на каждый возврат.
  assert.deepEqual(
    ctx.sender.sent.map((n) => n.subject),
    [`Заказ ${order.id} отменён`, `Возврат по заказу ${order.id}`, `Возврат по заказу ${order.id}`],
  );
  assert.match(ctx.sender.sent[0].body, /Деньги будут возвращены/);
});

test('Order: платёж засчитывается один раз, переплата отклоняется агрегатом', () => {
  const now = clock.now();
  const order = Order.place({
    id: 'o-1',
    customerId: 'alice',
    lines: [{ productId: 'p', productName: 'p', unitPrice: Money.of(1_000_00, 'RUB'), quantity: 1 }],
    deliveryAddress: { region: MOW, city: 'Москва', street: 'Тверская, 1', postalCode: null },
    now,
  });
  assert.deepEqual(order.recordPayment('pay-1', Money.of(400_00, 'RUB'), now), { completedPayment: false });
  assert.deepEqual(order.recordPayment('pay-1', Money.of(400_00, 'RUB'), now), { completedPayment: false }); // повтор
  assert.ok(order.paidAmount.equals(Money.of(400_00, 'RUB')));
  assert.throws(() => order.recordPayment('pay-2', Money.of(600_01, 'RUB'), now), codeIs('ORDER_OVERPAYMENT'));
  assert.deepEqual(order.recordPayment('pay-2', Money.of(600_00, 'RUB'), now), { completedPayment: true });
  assert.equal(order.status, 'PAID');
  assert.deepEqual(order.cancel('тест', now).refunds.map((r) => r.paymentId), ['pay-1', 'pay-2']);
});

// --- Скидки ---------------------------------------------------------------------

test('скидки: правила политики', () => {
  const rub = (major: number) => Money.of(major * 100, 'RUB');
  // До 5000 ₽ включительно без промокода — без скидки; строго больше — 10%.
  assert.equal(calculateDiscount(rub(5_000), null), null);
  const volume = calculateDiscount(Money.of(5_000_01, 'RUB'), null)!;
  assert.equal(volume.kind, 'VOLUME');
  assert.equal(volume.percent, 10);
  assert.ok(volume.amount.equals(Money.of(500_01, 'RUB'))); // 500,001 ₽ → округление в пользу покупателя
  // Промокод: 20%, регистр и пробелы не важны.
  const promo = calculateDiscount(rub(1_000), '  sale20 ')!;
  assert.deepEqual([promo.kind, promo.percent, promo.promoCode], ['PROMO_CODE', 20, 'SALE20']);
  assert.ok(promo.amount.equals(rub(200)));
  // Не складываются: при сумме > 5000 ₽ и промокоде — 20%, а не 30%.
  const both = calculateDiscount(rub(10_000), 'SALE20')!;
  assert.equal(both.percent, 20);
  assert.ok(both.amount.equals(rub(2_000)));
  // Порог для USD/EUR — 100.
  assert.equal(calculateDiscount(Money.of(100_00, 'USD'), null), null);
  assert.equal(calculateDiscount(Money.of(100_01, 'EUR'), null)!.percent, 10);
  // Неизвестный промокод — ошибка, пустой — нет промокода.
  assert.throws(() => calculateDiscount(rub(1_000), 'FREE100'), ValidationError);
  assert.equal(calculateDiscount(rub(1_000), '   '), null);
  // Потолок 50%: даже 1 копейку со скидкой 20% не обнулить сверх половины.
  const tiny = calculateDiscount(Money.of(1, 'RUB'), 'SALE20');
  assert.equal(tiny, null); // ceil(0,2) = 1 коп., но потолок floor(0,5) = 0 → скидки нет
  assert.ok(calculateDiscount(Money.of(3, 'RUB'), 'SALE20')!.amount.equals(Money.of(1, 'RUB')));
});

test('скидка 10% на заказ больше 5000 ₽: оплата и возврат — по сумме после скидки', async () => {
  const ctx = setup();
  await addProduct(ctx, 'tv', 3_000_00, 'RUB');
  await ctx.addToCart.execute(alice, 'tv', 2); // 6000 ₽
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  assert.deepEqual(order.subtotal, { amountMinor: 6_000_00, currency: 'RUB' });
  assert.deepEqual(order.discount, {
    kind: 'VOLUME',
    percent: 10,
    amount: { amountMinor: 600_00, currency: 'RUB' },
    promoCode: null,
  });
  assert.deepEqual(order.total, { amountMinor: 5_400_00, currency: 'RUB' });

  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.deepEqual(payment.amount, { amountMinor: 5_400_00, currency: 'RUB' });

  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.ok(ctx.refunds.items[0].amount.equals(Money.of(5_400_00, 'RUB')));
  assert.match(ctx.sender.sent[1].body, /5 400,00 ₽/);
});

test('промокод SALE20 вводится при оформлении; PayPal получает сумму после скидки', async () => {
  const ctx = setup();
  await addProduct(ctx, 'book', 1_000_00, 'RUB');
  await ctx.addToCart.execute(alice, 'book', 1);
  const order = await ctx.placeOrder.execute(alice, { ...toMoscow, promoCode: 'SALE20' });
  assert.equal(order.discount?.promoCode, 'SALE20');
  assert.deepEqual(order.total, { amountMinor: 800_00, currency: 'RUB' });

  const started = await ctx.startPayPal.execute(alice, order.id, redirects);
  assert.deepEqual(started.amount, { amountMinor: 800_00, currency: 'RUB' });
  const captured = await ctx.capturePayPal.execute(alice, started.id);
  assert.equal(captured.status, 'SUCCEEDED');
});

test('неизвестный промокод: заказ не оформляется, остатки и корзина не тронуты', async () => {
  const ctx = setup();
  await seed(ctx);
  await assert.rejects(
    ctx.placeOrder.execute(alice, { ...toMoscow, promoCode: 'SALE99' }),
    (error: Error & { code?: string }) => error.code === 'PROMO_CODE_INVALID',
  );
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
  assert.equal((await ctx.carts.get(alice.userId)).isEmpty, false);
});

test('минимальная сумма проверяется после скидки', async () => {
  const ctx = setup();
  await addProduct(ctx, 'pen', 120_00, 'RUB');
  await ctx.addToCart.execute(alice, 'pen', 1);
  const order = await ctx.placeOrder.execute(alice, { ...toMoscow, promoCode: 'SALE20' }); // 120 ₽ − 20% = 96 ₽ < 100 ₽
  assert.deepEqual(order.total, { amountMinor: 96_00, currency: 'RUB' });
  await assert.rejects(ctx.payByCard.execute(alice, order.id, goodCard), belowMinimum);

  await ctx.addToCart.execute(alice, 'pen', 1);
  const plain = await ctx.placeOrder.execute(alice, toMoscow); // без промокода 120 ₽ — можно
  const payment = await ctx.payByCard.execute(alice, plain.id, goodCard);
  assert.equal(payment.status, 'SUCCEEDED');
});

// --- Частичные возвраты позиций ------------------------------------------------------

const broken = 'Брак';

test('возврат части позиций: сумма с учётом скидки, заказ не отменяется, товар — на склад', async () => {
  const ctx = setup();
  await addProduct(ctx, 'tv', 3_000_00, 'RUB'); // остаток 10
  await ctx.addToCart.execute(alice, 'tv', 2); // 6000 ₽ − 10% = 5400 ₽
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);
  assert.equal(ctx.products.items.get('tv')!.stock, 8);

  const afterFirst = await ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'tv', quantity: 1 }], reason: broken });
  assert.equal(afterFirst.status, 'PAID'); // заказ не отменён
  assert.deepEqual(afterFirst.returns[0].amount, rubles(2_700)); // 3000 ₽ со скидкой 10%
  assert.deepEqual(afterFirst.refundedAmount, rubles(2_700));
  assert.equal(afterFirst.lines[0].returnedQuantity, 1);
  assert.equal(ctx.products.items.get('tv')!.stock, 9);
  assert.deepEqual(ctx.refunds.items.map((r) => [r.amount.amountMinor, r.reason]), [[2_700_00, broken]]);
  assert.equal(ctx.payments.items[0].status, 'SUCCEEDED'); // возвращена только часть платежа
  assert.ok(ctx.payments.items[0].refundedAmount.equals(Money.of(2_700_00, 'RUB')));
  assert.match(ctx.sender.sent.at(-1)!.body, /Причина возврата: Брак/);

  // Второй возврат по тому же заказу и платежу.
  const afterSecond = await ctx.returnItems.execute(admin, order.id, { items: [{ productId: 'tv', quantity: 1 }], reason: broken });
  assert.deepEqual(afterSecond.refundedAmount, rubles(5_400)); // ровно оплаченное
  assert.equal(ctx.payments.items[0].status, 'REFUNDED');
  assert.equal(ctx.products.items.get('tv')!.stock, 10);

  // Больше, чем заказано, не вернуть.
  await assert.rejects(
    ctx.returnItems.execute(admin, order.id, { items: [{ productId: 'tv', quantity: 1 }], reason: broken }),
    codeIs('RETURN_QUANTITY_EXCEEDED'),
  );
  assert.equal(ctx.refunds.items.length, 2);
});

test('сумма нескольких возвратов не теряет и не добавляет копеек на округлении', async () => {
  const ctx = setup();
  await addProduct(ctx, 'mug', 333_33, 'RUB');
  await ctx.addToCart.execute(alice, 'mug', 3); // 999,99 ₽ − 20% (200,00 ₽) = 799,99 ₽
  const order = await ctx.placeOrder.execute(alice, { ...toMoscow, promoCode: 'SALE20' });
  assert.deepEqual(order.total, { amountMinor: 799_99, currency: 'RUB' });
  await ctx.payByCard.execute(alice, order.id, goodCard);

  for (let i = 0; i < 3; i++) {
    await ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'mug', quantity: 1 }], reason: broken });
  }
  const amounts = ctx.refunds.items.map((r) => r.amount.amountMinor);
  assert.deepEqual(amounts, [266_66, 266_66, 266_67]);
  assert.equal(amounts.reduce((a, b) => a + b, 0), 799_99);
});

test('возврат распределяется по платежам; отмена после него возвращает только остаток', async () => {
  const ctx = setup();
  await seed(ctx); // 2 × 1999 ₽ = 3998 ₽, остаток на складе 3
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard, rubles(1_000));
  const started = await ctx.startPayPal.execute(alice, order.id, redirects); // 2998 ₽
  await ctx.capturePayPal.execute(alice, started.id);

  const returned = await ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'p1', quantity: 1 }], reason: broken });
  // 1999 ₽: сначала исчерпывается карта (1000 ₽), остальное — с PayPal.
  assert.deepEqual(
    returned.returns[0].refunds.map((r) => r.amount),
    [rubles(1_000), rubles(999)],
  );
  assert.deepEqual(
    ctx.refunds.items.map((r) => [r.method, r.amount.amountMinor]),
    [['CARD', 1_000_00], ['PAYPAL', 999_00]],
  );
  assert.equal(ctx.products.items.get('p1')!.stock, 4);
  assert.deepEqual(ctx.payments.items.map((p) => p.status), ['REFUNDED', 'SUCCEEDED']);

  // Сборка не начата — заказ можно отменить: вернётся только невозвращённый остаток PayPal
  // и только оставшаяся позиция.
  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  assert.deepEqual(
    ctx.refunds.items.map((r) => [r.method, r.amount.amountMinor]),
    [['CARD', 1_000_00], ['PAYPAL', 999_00], ['PAYPAL', 1_999_00]],
  );
  assert.deepEqual(ctx.payments.items.map((p) => p.status), ['REFUNDED', 'REFUNDED']);
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
});

test('возврат позиций доставленного заказа', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  await ctx.payByCard.execute(alice, order.id, goodCard);
  await ctx.startAssembly.execute(manager, order.id);
  await ctx.markDelivered.execute(admin, order.id);

  const view = await ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'p1', quantity: 2 }], reason: broken });
  assert.equal(view.status, 'DELIVERED');
  assert.deepEqual(view.refundedAmount, rubles(3_998));
  assert.equal(ctx.payments.items[0].status, 'REFUNDED');
  assert.equal(ctx.products.items.get('p1')!.stock, 5);
});

test('возврат позиций: права, регион и проверки', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const one = { items: [{ productId: 'p1', quantity: 1 }], reason: broken };

  // Неоплаченный заказ — нечего возвращать.
  await assert.rejects(ctx.returnItems.execute(manager, order.id, one), codeIs('ORDER_NOT_RETURNABLE'));
  await ctx.payByCard.execute(alice, order.id, goodCard);

  // Покупатель и поддержка — без права; сотрудник другого региона заказа «не видит».
  await assert.rejects(ctx.returnItems.execute(alice, order.id, one), ForbiddenError);
  await assert.rejects(ctx.returnItems.execute(support, order.id, one), ForbiddenError);
  await assert.rejects(ctx.returnItems.execute(managerSpb, order.id, one), notFound);
  await assert.rejects(ctx.returnItems.execute(adminSpb, order.id, one), notFound);

  // Проверки состава возврата.
  await assert.rejects(ctx.returnItems.execute(manager, order.id, { ...one, reason: '  ' }), codeIs('RETURN_REASON_REQUIRED'));
  await assert.rejects(ctx.returnItems.execute(manager, order.id, { items: [], reason: broken }), codeIs('RETURN_ITEMS_REQUIRED'));
  await assert.rejects(
    ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'nope', quantity: 1 }], reason: broken }),
    codeIs('RETURN_ITEM_NOT_IN_ORDER'),
  );
  await assert.rejects(
    ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'p1', quantity: 0 }], reason: broken }),
    codeIs('INVALID_RETURN_QUANTITY'),
  );
  await assert.rejects(
    ctx.returnItems.execute(manager, order.id, { items: [{ productId: 'p1', quantity: 3 }], reason: broken }),
    codeIs('RETURN_QUANTITY_EXCEEDED'),
  );
  assert.equal(ctx.refunds.items.length, 0);
  assert.equal(ctx.products.items.get('p1')!.stock, 3);

  // Отменённый заказ — тоже нельзя.
  await ctx.cancelOrder.execute(alice, order.id, changedMind);
  await assert.rejects(ctx.returnItems.execute(admin, order.id, one), codeIs('ORDER_NOT_RETURNABLE'));
});

test('повторная обработка возврата не возвращает деньги второй раз', async () => {
  const ctx = setup();
  await seed(ctx);
  const order = await ctx.placeOrder.execute(alice, toMoscow);
  const payment = await ctx.payByCard.execute(alice, order.id, goodCard);
  const command = {
    orderId: order.id,
    paymentId: payment.id,
    amount: rubles(500),
    requestKey: `return:r-1:${payment.id}`,
    reason: broken,
    initiatedBy: manager,
    orderRegion: MOW,
  };
  const first = await ctx.refundPayment.execute(command);
  const again = await ctx.refundPayment.execute(command);
  assert.equal(again!.id, first!.id);
  assert.equal(ctx.refunds.items.length, 1);
  assert.ok(ctx.payments.items[0].refundedAmount.equals(Money.of(500_00, 'RUB')));
  // Больше невозвращённого остатка платежа — нельзя.
  await assert.rejects(
    ctx.refundPayment.execute({ ...command, requestKey: 'other', amount: rubles(3_499) }),
    codeIs('REFUND_EXCEEDS_PAYMENT'),
  );
});
