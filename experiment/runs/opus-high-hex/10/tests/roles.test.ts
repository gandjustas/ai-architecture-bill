import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CancelOrder } from '../src/orders/application/CancelOrder';
import { AddCartItem } from '../src/orders/application/cartUseCases';
import { MarkOrderDelivered } from '../src/orders/application/MarkOrderDelivered';
import { MarkOrderPaid } from '../src/orders/application/MarkOrderPaid';
import { GetOrder, ListOrders } from '../src/orders/application/orderQueries';
import { PlaceOrder } from '../src/orders/application/PlaceOrder';
import { ORDER_CANCELLED, type OrderCancelled } from '../src/orders/contracts/events';
import { OrderNotFoundError } from '../src/orders/domain/errors';
import { GetPayment, ListPayments } from '../src/payments/application/GetPayment';
import { PayOrder } from '../src/payments/application/PayOrder';
import type { OrderGateway, PayableOrder } from '../src/payments/application/ports';
import { FakePaymentGateway } from '../src/payments/infrastructure/FakePaymentGateway';
import { FakePayPalApi } from '../src/payments/infrastructure/paypal/FakePayPalApi';
import { PayPalGatewayAdapter } from '../src/payments/infrastructure/paypal/PayPalGatewayAdapter';
import { hasPermission, type Permission, type Principal } from '../src/shared/application/Principal';
import { ForbiddenError, ValidationError } from '../src/shared/domain/errors';
import type { Page } from '../src/shared/domain/Page';
import { ChangeUserRegion, ChangeUserRole, ListUsers } from '../src/users/application/userAdministration';
import { Email } from '../src/users/domain/Email';
import { CannotChangeOwnRegionError, CannotChangeOwnRoleError } from '../src/users/domain/errors';
import { User } from '../src/users/domain/User';
import type { UserRepository } from '../src/users/domain/UserRepository';
import {
  address,
  admin,
  customer,
  FakeCatalog,
  FixedClock,
  InMemoryCartRepository,
  InMemoryOrderRepository,
  InMemoryPayments,
  manager,
  NoTransaction,
  otherCustomer,
  otherRegionAddress,
  RecordingPublisher,
  SequentialIds,
  support,
} from './fakes';

const MUG = '22222222-2222-4222-8222-222222222222';
const page: Page = { limit: 20, offset: 0 };

describe('role permissions', () => {
  const matrix: Array<[Principal, Permission, boolean]> = [
    [customer, 'orders.view_any', false],
    [customer, 'payments.view_any', false],
    [manager, 'orders.view_any', true],
    [manager, 'orders.cancel_any', true],
    [manager, 'orders.deliver', false],
    [manager, 'orders.return_items', true],
    [support, 'orders.return_items', false],
    [customer, 'orders.return_items', false],
    [admin, 'orders.return_items', true],
    [manager, 'payments.view_any', false],
    [support, 'payments.view_any', true],
    [support, 'orders.view_any', false],
    [support, 'orders.cancel_any', false],
    [admin, 'orders.view_any', true],
    [admin, 'orders.cancel_any', true],
    [admin, 'payments.view_any', true],
    [admin, 'users.manage', true],
  ];
  for (const [principal, permission, expected] of matrix) {
    it(`${principal.role} ${expected ? 'has' : 'does not have'} ${permission}`, () => {
      assert.equal(hasPermission(principal, permission), expected);
    });
  }
});

describe('roles: orders', () => {
  let orders: InMemoryOrderRepository;
  let events: RecordingPublisher;
  let cancelOrder: CancelOrder;
  let listOrders: ListOrders;
  let getOrder: GetOrder;
  let customerOrderId: string;
  let otherOrderId: string;

  beforeEach(async () => {
    const tx = new NoTransaction();
    const clock = new FixedClock();
    const carts = new InMemoryCartRepository();
    const catalog = new FakeCatalog();
    orders = new InMemoryOrderRepository();
    events = new RecordingPublisher();
    catalog.addProduct({ productId: MUG, name: 'Кружка', priceMinor: 49_900, currency: 'RUB', stock: 10 });
    const addCartItem = new AddCartItem(carts, catalog, tx);
    const placeOrder = new PlaceOrder(carts, orders, catalog, events, tx, new SequentialIds(), clock);

    // Заказ покупателя — с доставкой в Москву (регион сотрудников из fakes), чужой — в Санкт-Петербург.
    await addCartItem.execute(customer, { productId: MUG, quantity: 1 });
    const order = await placeOrder.execute(customer, { deliveryAddress: address });
    await new MarkOrderPaid(orders, events, tx, clock).execute({
      orderId: order.id,
      paymentId: 'pay-1',
      amountMinor: order.totalMinor,
      currency: order.currency,
    });
    customerOrderId = order.id;

    await addCartItem.execute(otherCustomer, { productId: MUG, quantity: 2 });
    otherOrderId = (await placeOrder.execute(otherCustomer, { deliveryAddress: otherRegionAddress })).id;

    cancelOrder = new CancelOrder(orders, catalog, events, tx, clock);
    listOrders = new ListOrders(orders);
    getOrder = new GetOrder(orders);
    events.published.length = 0;
  });

  it('a customer sees only their own orders', async () => {
    const mine = await listOrders.execute(customer, { page });
    assert.deepEqual(
      mine.map((o) => o.id),
      [customerOrderId],
    );
    // Фильтр по чужому покупателю игнорируется.
    const sneaky = await listOrders.execute(customer, { page, customerId: otherCustomer.userId });
    assert.deepEqual(
      sneaky.map((o) => o.id),
      [customerOrderId],
    );
    await assert.rejects(getOrder.execute(customer, otherOrderId), OrderNotFoundError);
  });

  it('a customer sees their own orders whatever the delivery region', async () => {
    const theirs = await listOrders.execute(otherCustomer, { page });
    assert.deepEqual(
      theirs.map((o) => o.id),
      [otherOrderId],
    );
    assert.equal((await getOrder.execute(otherCustomer, otherOrderId)).deliveryRegion, 'RU-SPE');
  });

  it('a manager sees only orders of their region', async () => {
    const visible = await listOrders.execute(manager, { page });
    assert.deepEqual(
      visible.map((o) => o.id),
      [customerOrderId],
    );
    // Фильтр по покупателю не выводит за пределы региона.
    assert.equal((await listOrders.execute(manager, { page, customerId: otherCustomer.userId })).length, 0);
    assert.equal((await getOrder.execute(manager, customerOrderId)).id, customerOrderId);
    await assert.rejects(getOrder.execute(manager, otherOrderId), OrderNotFoundError);
  });

  it('a manager cancels an order of their region with a refund', async () => {
    const cancelled = await cancelOrder.execute(manager, { orderId: customerOrderId, reason: 'Товара нет на складе' });
    assert.equal(cancelled.status, 'cancelled');
    const event = events.published.at(-1) as OrderCancelled;
    assert.equal(event.cancelledBy, 'admin');
    assert.equal(event.refundMinor, cancelled.totalMinor);
  });

  it('a manager cannot cancel orders of another region and cannot deliver orders', async () => {
    await assert.rejects(cancelOrder.execute(manager, { orderId: otherOrderId, reason: 'Тест' }), OrderNotFoundError);
    const deliver = new MarkOrderDelivered(orders, events, new NoTransaction(), new FixedClock());
    await assert.rejects(deliver.execute(manager, customerOrderId), ForbiddenError);
    assert.equal((await orders.findById(otherOrderId))?.status, 'pending_payment');
    assert.equal((await orders.findById(customerOrderId))?.status, 'paid');
    assert.equal(events.published.length, 0);
  });

  it('an administrator cancels orders of their region only; a paid one is refunded', async () => {
    const cancelled = await cancelOrder.execute(admin, { orderId: customerOrderId, reason: 'Товара нет на складе' });
    assert.equal(cancelled.status, 'cancelled');
    const event = events.published.at(-1) as OrderCancelled;
    assert.equal(event.type, ORDER_CANCELLED);
    assert.equal(event.cancelledBy, 'admin');
    assert.equal(event.reason, 'Товара нет на складе');
    assert.equal(event.refundMinor, cancelled.totalMinor);

    await assert.rejects(cancelOrder.execute(admin, { orderId: otherOrderId, reason: 'Дубль' }), OrderNotFoundError);
    await assert.rejects(getOrder.execute(admin, otherOrderId), OrderNotFoundError);
    const spbAdmin: Principal = { ...admin, region: 'RU-SPE' };
    assert.equal((await cancelOrder.execute(spbAdmin, { orderId: otherOrderId, reason: 'Дубль' })).status, 'cancelled');
  });

  it('staff without an assigned region see and cancel nothing', async () => {
    for (const principal of [{ ...manager, region: null }, { ...admin, region: null }]) {
      assert.equal((await listOrders.execute(principal, { page })).length, 0);
      await assert.rejects(getOrder.execute(principal, customerOrderId), OrderNotFoundError);
      await assert.rejects(cancelOrder.execute(principal, { orderId: customerOrderId, reason: 'Тест' }), OrderNotFoundError);
    }
    assert.equal(events.published.length, 0);
  });

  it('support cannot see orders of customers or cancel them (so no refund is possible)', async () => {
    assert.equal((await listOrders.execute(support, { page })).length, 0);
    await assert.rejects(getOrder.execute(support, customerOrderId), OrderNotFoundError);
    await assert.rejects(cancelOrder.execute(support, { orderId: customerOrderId, reason: 'Тест' }), OrderNotFoundError);
    assert.equal((await orders.findById(customerOrderId))?.status, 'paid');
    assert.equal(events.published.length, 0, 'no OrderCancelled -> no refund');
  });

  it('a customer still cancels their own paid order with a refund', async () => {
    await cancelOrder.execute(customer, { orderId: customerOrderId, reason: 'Передумал' });
    const event = events.published.at(-1) as OrderCancelled;
    assert.equal(event.cancelledBy, 'customer');
    assert.equal(event.reason, 'Передумал');
    assert.notEqual(event.refundMinor, null);
  });
});

describe('roles: payments', () => {
  const ORDER_ID = '55555555-5555-4555-8555-555555555555';
  const SPB_ORDER_ID = '77777777-7777-4777-8777-777777777777';
  let payments: InMemoryPayments;
  let paymentId: string;
  let spbPaymentId: string;

  beforeEach(async () => {
    payments = new InMemoryPayments();
    const payable = (orderId: string, customerId: string, deliveryRegion: string): PayableOrder => ({
      orderId,
      customerId,
      deliveryRegion,
      amountMinor: 49_900,
      paidMinor: 0,
      outstandingMinor: 49_900,
      currency: 'RUB',
      status: 'pending_payment',
      minimumAmountMinor: 100_00,
      meetsMinimumAmount: true,
    });
    const byId = new Map([
      [ORDER_ID, payable(ORDER_ID, customer.userId, 'RU-MOW')],
      [SPB_ORDER_ID, payable(SPB_ORDER_ID, otherCustomer.userId, 'RU-SPE')],
    ]);
    const orderGateway: OrderGateway = {
      lockForPayment: async (orderId) => {
        const order = byId.get(orderId);
        return order ? { ...order } : null;
      },
    };
    const payOrder = new PayOrder({
      orders: orderGateway,
      payments,
      cardGateway: new FakePaymentGateway(),
      payPalGateway: new PayPalGatewayAdapter(new FakePayPalApi('http://localhost:3000/paypal-sandbox')),
      payPalUrls: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' },
      events: new RecordingPublisher(),
      tx: new NoTransaction(),
      ids: new SequentialIds(),
      clock: new FixedClock(),
    });
    const card = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
    paymentId = (await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card } })).id;
    spbPaymentId = (await payOrder.execute(otherCustomer, { orderId: SPB_ORDER_ID, method: { type: 'card', card } })).id;
  });

  it('a payment remembers the delivery region of its order', async () => {
    assert.equal((await payments.findById(paymentId))?.orderRegion, 'RU-MOW');
    assert.equal((await new GetPayment(payments).execute(otherCustomer, spbPaymentId)).orderRegion, 'RU-SPE');
  });

  it('support sees payments of orders of their region only', async () => {
    const payment = await new GetPayment(payments).execute(support, paymentId);
    assert.equal(payment.status, 'succeeded');
    const found = await new ListPayments(payments).execute(support, { page });
    assert.deepEqual(
      found.map((p) => p.id),
      [paymentId],
    );
    await assert.rejects(new GetPayment(payments).execute(support, spbPaymentId), { code: 'PAYMENT_NOT_FOUND' });
    assert.equal((await new ListPayments(payments).execute(support, { page, orderId: SPB_ORDER_ID })).length, 0);

    const spbSupport: Principal = { ...support, region: 'RU-SPE' };
    assert.deepEqual(
      (await new ListPayments(payments).execute(spbSupport, { page })).map((p) => p.id),
      [spbPaymentId],
    );
  });

  it('support without an assigned region sees no payments of others', async () => {
    const noRegion: Principal = { ...support, region: null };
    await assert.rejects(new GetPayment(payments).execute(noRegion, paymentId), { code: 'PAYMENT_NOT_FOUND' });
    assert.equal((await new ListPayments(payments).execute(noRegion, { page })).length, 0);
  });

  it('customers and managers see only their own payments', async () => {
    await assert.rejects(new GetPayment(payments).execute(otherCustomer, paymentId), { code: 'PAYMENT_NOT_FOUND' });
    await assert.rejects(new GetPayment(payments).execute(manager, paymentId), { code: 'PAYMENT_NOT_FOUND' });
    assert.equal((await new ListPayments(payments).execute(otherCustomer, { page, orderId: ORDER_ID })).length, 0);
    assert.equal((await new ListPayments(payments).execute(manager, { page })).length, 0);
    // Покупатель видит свои платежи независимо от региона.
    assert.deepEqual(
      (await new ListPayments(payments).execute(customer, { page })).map((p) => p.id),
      [paymentId],
    );
  });
});

class InMemoryUsers implements UserRepository {
  readonly users = new Map<string, User>();
  async findById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
  async findByEmail(email: Email): Promise<User | null> {
    return [...this.users.values()].find((u) => u.email.equals(email)) ?? null;
  }
  lockById(id: string): Promise<User | null> {
    return this.findById(id);
  }
  async list(p: Page): Promise<User[]> {
    return [...this.users.values()].slice(p.offset, p.offset + p.limit);
  }
  async add(user: User): Promise<void> {
    this.users.set(user.id, user);
  }
  async update(user: User): Promise<void> {
    this.users.set(user.id, user);
  }
}

describe('roles: assignment', () => {
  let users: InMemoryUsers;
  let changeRole: ChangeUserRole;

  beforeEach(async () => {
    users = new InMemoryUsers();
    const createdAt = new Date('2026-01-15T10:00:00Z');
    for (const principal of [customer, admin]) {
      await users.add(
        User.register({
          id: principal.userId,
          email: Email.create(`${principal.role}@example.com`),
          passwordHash: 'hash',
          role: principal.role,
          createdAt,
        }),
      );
    }
    changeRole = new ChangeUserRole(users, new NoTransaction());
  });

  it('an administrator assigns manager and support roles', async () => {
    assert.equal((await changeRole.execute(admin, { userId: customer.userId, role: 'manager' })).role, 'manager');
    assert.equal((await changeRole.execute(admin, { userId: customer.userId, role: 'support' })).role, 'support');
    assert.equal((await users.findById(customer.userId))?.role, 'support');
  });

  it('only an administrator manages roles', async () => {
    await assert.rejects(changeRole.execute(manager, { userId: customer.userId, role: 'admin' }), ForbiddenError);
    await assert.rejects(changeRole.execute(support, { userId: customer.userId, role: 'admin' }), ForbiddenError);
    await assert.rejects(new ListUsers(users).execute(manager, page), ForbiddenError);
    assert.equal((await new ListUsers(users).execute(admin, page)).length, 2);
  });

  it('rejects unknown roles and changing your own role', async () => {
    await assert.rejects(changeRole.execute(admin, { userId: customer.userId, role: 'owner' }), ValidationError);
    await assert.rejects(changeRole.execute(admin, { userId: admin.userId, role: 'customer' }), CannotChangeOwnRoleError);
  });

  it('an administrator assigns and removes regions of other users', async () => {
    const changeRegion = new ChangeUserRegion(users, new NoTransaction());
    assert.equal((await changeRegion.execute(admin, { userId: customer.userId, region: ' ru-spe ' })).region, 'RU-SPE');
    assert.equal((await users.findById(customer.userId))?.region, 'RU-SPE');
    assert.equal((await changeRegion.execute(admin, { userId: customer.userId, region: null })).region, null);

    await assert.rejects(changeRegion.execute(admin, { userId: customer.userId, region: 'Moscow' }), ValidationError);
    await assert.rejects(changeRegion.execute(admin, { userId: admin.userId, region: 'RU-SPE' }), CannotChangeOwnRegionError);
    await assert.rejects(changeRegion.execute(manager, { userId: customer.userId, region: 'RU-MOW' }), ForbiddenError);
  });
});
