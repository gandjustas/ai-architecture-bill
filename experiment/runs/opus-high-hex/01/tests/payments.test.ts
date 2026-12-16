import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CapturePayPalPayment } from '../src/payments/application/CapturePayPalPayment';
import { PayOrder } from '../src/payments/application/PayOrder';
import type { OrderGateway, PayableOrder } from '../src/payments/application/ports';
import { PAYMENT_SUCCEEDED } from '../src/payments/contracts/events';
import { OrderAlreadyPaidError, PayPalNotApprovedError } from '../src/payments/domain/errors';
import type { Payment } from '../src/payments/domain/Payment';
import type { PaymentRepository } from '../src/payments/domain/PaymentRepository';
import { FakePaymentGateway } from '../src/payments/infrastructure/FakePaymentGateway';
import { FakePayPalApi } from '../src/payments/infrastructure/paypal/FakePayPalApi';
import {
  kopecksToPayPalAmount,
  PayPalGatewayAdapter,
} from '../src/payments/infrastructure/paypal/PayPalGatewayAdapter';
import { customer, FixedClock, NoTransaction, otherCustomer, RecordingPublisher, SequentialIds } from './fakes';

const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const VALID_CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };

class InMemoryPayments implements PaymentRepository {
  readonly items = new Map<string, Payment>();
  async add(payment: Payment): Promise<void> {
    if (payment.isSucceeded() && [...this.items.values()].some((p) => p.orderId === payment.orderId && p.isSucceeded())) {
      throw new OrderAlreadyPaidError(payment.orderId);
    }
    this.items.set(payment.id, payment);
  }
  async update(payment: Payment): Promise<void> {
    this.items.set(payment.id, payment);
  }
  async findById(id: string): Promise<Payment | null> {
    return this.items.get(id) ?? null;
  }
  lockById(id: string): Promise<Payment | null> {
    return this.findById(id);
  }
  async findByOrderId(orderId: string): Promise<Payment[]> {
    return [...this.items.values()].filter((p) => p.orderId === orderId);
  }
}

/** Заказ на стороне orders; событие об оплате переводит его в paid (как делает настоящий подписчик). */
class FakeOrders implements OrderGateway {
  order: PayableOrder = { orderId: ORDER_ID, customerId: customer.userId, amountKopecks: 123_450, status: 'pending_payment' };
  async lockForPayment(orderId: string): Promise<PayableOrder | null> {
    return orderId === this.order.orderId ? { ...this.order } : null;
  }
}

describe('payments: card and PayPal', () => {
  let orders: FakeOrders;
  let payments: InMemoryPayments;
  let events: RecordingPublisher;
  let payPalApi: FakePayPalApi;
  let payOrder: PayOrder;
  let capture: CapturePayPalPayment;

  beforeEach(() => {
    orders = new FakeOrders();
    payments = new InMemoryPayments();
    events = new RecordingPublisher();
    payPalApi = new FakePayPalApi('http://localhost:3000/paypal-sandbox');
    const payPalGateway = new PayPalGatewayAdapter(payPalApi);
    const tx = new NoTransaction();
    const clock = new FixedClock();
    payOrder = new PayOrder({
      orders,
      payments,
      cardGateway: new FakePaymentGateway(),
      payPalGateway,
      payPalUrls: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' },
      events,
      tx,
      ids: new SequentialIds(),
      clock,
    });
    capture = new CapturePayPalPayment(orders, payments, payPalGateway, events, tx, clock);
  });

  it('pays by card in one step', async () => {
    const payment = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } });
    assert.equal(payment.method, 'card');
    assert.equal(payment.status, 'succeeded');
    assert.deepEqual(payment.card, { brand: 'visa', last4: '4242' });
    assert.equal(events.published[0]?.type, PAYMENT_SUCCEEDED);
  });

  it('records a declined card payment without paying the order', async () => {
    const payment = await payOrder.execute(customer, {
      orderId: ORDER_ID,
      method: { type: 'card', card: { ...VALID_CARD, number: '4000000000000002' } },
    });
    assert.equal(payment.status, 'declined');
    assert.equal(events.published.length, 0);
  });

  it('pays via PayPal: checkout -> buyer approval -> capture', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    assert.equal(started.method, 'paypal');
    assert.equal(started.status, 'pending');
    assert.ok(started.nextAction?.url.startsWith('http://localhost:3000/paypal-sandbox/checkoutnow?token='));
    assert.equal(events.published.length, 0);

    await assert.rejects(capture.execute(customer, started.id), PayPalNotApprovedError);

    const returnUrl = payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    assert.ok(returnUrl.startsWith('https://shop.example/return?token='));

    const completed = await capture.execute(customer, started.id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.paypal?.payerEmail, 'buyer@example.com');
    assert.equal(completed.nextAction, null);
    assert.equal(events.published[0]?.type, PAYMENT_SUCCEEDED);

    // Повторное подтверждение идемпотентно и не публикует второе событие.
    await capture.execute(customer, started.id);
    assert.equal(events.published.length, 1);
  });

  it('declines a PayPal payment when the funding source is declined', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: true });
    const result = await capture.execute(customer, started.id);
    assert.equal(result.status, 'declined');
    assert.equal(result.declineReason, 'paypal_instrument_declined');
  });

  it('does not capture PayPal money if the order was cancelled meanwhile', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    orders.order = { ...orders.order, status: 'cancelled' };

    const result = await capture.execute(customer, started.id);
    assert.equal(result.status, 'declined');
    assert.equal(result.declineReason, 'order_not_payable');
    assert.equal(events.published.length, 0);
  });

  it('lets only the payer confirm a PayPal payment', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    await assert.rejects(capture.execute(otherCustomer, started.id), { code: 'PAYMENT_NOT_FOUND' });
  });
});

describe('PayPal adapter', () => {
  it('converts kopecks to PayPal decimal amounts', () => {
    assert.equal(kopecksToPayPalAmount(123_450), '1234.50');
    assert.equal(kopecksToPayPalAmount(5), '0.05');
  });
});
