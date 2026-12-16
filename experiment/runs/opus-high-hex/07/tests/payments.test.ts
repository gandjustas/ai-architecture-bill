import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CapturePayPalPayment } from '../src/payments/application/CapturePayPalPayment';
import { PayOrder } from '../src/payments/application/PayOrder';
import type { CardRefundRequest, OrderGateway, PayableOrder } from '../src/payments/application/ports';
import { RefundOrderPayment } from '../src/payments/application/RefundOrderPayment';
import {
  PAYMENT_REFUNDED,
  PAYMENT_SUCCEEDED,
  type PaymentRefunded,
  type PaymentSucceeded,
} from '../src/payments/contracts/events';
import { CardDetails } from '../src/payments/domain/CardDetails';
import { PayPalNotApprovedError, RefundFailedError } from '../src/payments/domain/errors';
import { FakePaymentGateway } from '../src/payments/infrastructure/FakePaymentGateway';
import { FakePayPalApi } from '../src/payments/infrastructure/paypal/FakePayPalApi';
import {
  fromPayPalAmount,
  PAYPAL_NOTE_TO_PAYER_MAX_LENGTH,
  PayPalGatewayAdapter,
  toPayPalAmount,
} from '../src/payments/infrastructure/paypal/PayPalGatewayAdapter';
import type { PayPalRefundCaptureRequest } from '../src/payments/infrastructure/paypal/PayPalOrdersApi';
import {
  customer,
  FixedClock,
  InMemoryPayments,
  NoTransaction,
  otherCustomer,
  RecordingPublisher,
  SequentialIds,
} from './fakes';

const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const VALID_CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const REASON = 'Товара нет на складе';

/** Заказ на стороне orders; событие об оплате переводит его в paid (как делает настоящий подписчик). */
class FakeOrders implements OrderGateway {
  order: PayableOrder = {
    orderId: ORDER_ID,
    customerId: customer.userId,
    amountMinor: 123_450,
    currency: 'RUB',
    status: 'pending_payment',
    minimumAmountMinor: 100_00,
    meetsMinimumAmount: true,
  };
  async lockForPayment(orderId: string): Promise<PayableOrder | null> {
    return orderId === this.order.orderId ? { ...this.order } : null;
  }
}

/** Карточный шлюз-заглушка, который запоминает запросы на возврат. */
class SpyCardGateway extends FakePaymentGateway {
  readonly refundRequests: CardRefundRequest[] = [];
  override async refund(request: CardRefundRequest) {
    this.refundRequests.push(request);
    return super.refund(request);
  }
}

/** PayPal-песочница, которая запоминает note_to_payer из запросов на возврат. */
class SpyPayPalApi extends FakePayPalApi {
  readonly refundNotes: (string | undefined)[] = [];
  override async refundCapture(captureId: string, request: PayPalRefundCaptureRequest, requestId: string) {
    this.refundNotes.push(request.note_to_payer);
    return super.refundCapture(captureId, request, requestId);
  }
}

describe('payments: card and PayPal', () => {
  let orders: FakeOrders;
  let payments: InMemoryPayments;
  let events: RecordingPublisher;
  let payPalApi: SpyPayPalApi;
  let payOrder: PayOrder;
  let capture: CapturePayPalPayment;
  let refund: RefundOrderPayment;
  let cardGateway: SpyCardGateway;
  let payPalGateway: PayPalGatewayAdapter;
  let tx: NoTransaction;
  let clock: FixedClock;

  beforeEach(() => {
    orders = new FakeOrders();
    payments = new InMemoryPayments();
    events = new RecordingPublisher();
    payPalApi = new SpyPayPalApi('http://localhost:3000/paypal-sandbox');
    payPalGateway = new PayPalGatewayAdapter(payPalApi);
    cardGateway = new SpyCardGateway();
    tx = new NoTransaction();
    clock = new FixedClock();
    payOrder = new PayOrder({
      orders,
      payments,
      cardGateway,
      payPalGateway,
      payPalUrls: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' },
      events,
      tx,
      ids: new SequentialIds(),
      clock,
    });
    capture = new CapturePayPalPayment(orders, payments, payPalGateway, events, tx, clock);
    refund = new RefundOrderPayment(payments, cardGateway, payPalGateway, events, tx, clock);
  });

  it('refunds a card payment through the card gateway', async () => {
    const paid = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } });

    await refund.execute({ orderId: ORDER_ID, amountMinor: paid.amountMinor, currency: paid.currency, reason: REASON });

    const stored = (await payments.findById(paid.id))!;
    assert.equal(stored.status, 'refunded');
    assert.match(stored.toSnapshot().refundId ?? '', /^fake_re_/);
    assert.equal(stored.toSnapshot().refundReason, REASON);
    assert.equal(cardGateway.refundRequests[0]?.reason, REASON);
    const event = events.published.at(-1) as PaymentRefunded;
    assert.equal(event.type, PAYMENT_REFUNDED);
    assert.equal(event.method, 'card');
    assert.equal(event.reason, REASON);

    // Повторный вызов (например, повторная доставка события) ничего не делает.
    await refund.execute({ orderId: ORDER_ID, amountMinor: paid.amountMinor, currency: paid.currency, reason: REASON });
    assert.equal(events.published.filter((e) => e.type === PAYMENT_REFUNDED).length, 1);
  });

  it('refunds a PayPal payment through PayPal', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    await capture.execute(customer, started.id);

    await refund.execute({ orderId: ORDER_ID, amountMinor: started.amountMinor, currency: started.currency, reason: REASON });

    const stored = (await payments.findById(started.id))!;
    assert.equal(stored.status, 'refunded');
    assert.equal(stored.toSnapshot().refundReason, REASON);
    assert.equal(payPalApi.refundNotes[0], REASON, 'reason goes to PayPal as note_to_payer');
    const event = events.published.at(-1) as PaymentRefunded;
    assert.equal(event.method, 'paypal');
    assert.equal(event.reason, REASON);
  });

  it('truncates a long reason to the PayPal note_to_payer limit but stores it in full', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    await capture.execute(customer, started.id);
    const longReason = 'Причина '.repeat(50).trim();

    await refund.execute({ orderId: ORDER_ID, amountMinor: started.amountMinor, currency: started.currency, reason: longReason });

    assert.equal(payPalApi.refundNotes[0]?.length, PAYPAL_NOTE_TO_PAYER_MAX_LENGTH);
    assert.equal((await payments.findById(started.id))!.toSnapshot().refundReason, longReason);
  });

  it('fails the refund (and so the cancellation) when the provider rejects it', async () => {
    const paid = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } });
    const rejecting = new RefundOrderPayment(
      payments,
      { charge: (r) => cardGateway.charge(r), refund: async () => ({ status: 'failed', reason: 'issuer_unavailable' }) },
      payPalGateway,
      events,
      tx,
      clock,
    );

    await assert.rejects(
      rejecting.execute({ orderId: ORDER_ID, amountMinor: paid.amountMinor, currency: paid.currency, reason: REASON }),
      RefundFailedError,
    );
    assert.equal((await payments.findById(paid.id))!.status, 'succeeded');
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

  it('refuses to pay an order below the minimum amount without calling the provider', async () => {
    orders.order = { ...orders.order, amountMinor: 99_99, meetsMinimumAmount: false };

    await assert.rejects(
      payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } }),
      { code: 'ORDER_BELOW_MINIMUM_PAYMENT' },
    );
    await assert.rejects(payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } }), {
      code: 'ORDER_BELOW_MINIMUM_PAYMENT',
    });
    assert.equal(payments.items.size, 0, 'no payment, no charge, no PayPal checkout');
    assert.equal(events.published.length, 0);
  });

  it('lets only the payer confirm a PayPal payment', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    await assert.rejects(capture.execute(otherCustomer, started.id), { code: 'PAYMENT_NOT_FOUND' });
  });
});

describe('payments: currency of the order', () => {
  let orders: FakeOrders;
  let payments: InMemoryPayments;
  let events: RecordingPublisher;
  let payPalApi: FakePayPalApi;
  let cardGateway: SpyCardGateway;
  let payPalGateway: PayPalGatewayAdapter;
  let payOrder: PayOrder;
  let capture: CapturePayPalPayment;
  let refund: RefundOrderPayment;

  beforeEach(() => {
    orders = new FakeOrders();
    payments = new InMemoryPayments();
    events = new RecordingPublisher();
    payPalApi = new FakePayPalApi('http://localhost:3000/paypal-sandbox');
    payPalGateway = new PayPalGatewayAdapter(payPalApi);
    cardGateway = new SpyCardGateway();
    const tx = new NoTransaction();
    const clock = new FixedClock();
    payOrder = new PayOrder({
      orders,
      payments,
      cardGateway,
      payPalGateway,
      payPalUrls: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cancel' },
      events,
      tx,
      ids: new SequentialIds(),
      clock,
    });
    capture = new CapturePayPalPayment(orders, payments, payPalGateway, events, tx, clock);
    refund = new RefundOrderPayment(payments, cardGateway, payPalGateway, events, tx, clock);
  });

  it('charges and refunds a card in the order currency', async () => {
    orders.order = { ...orders.order, amountMinor: 1_999, currency: 'USD' };

    const paid = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } });
    assert.equal(paid.currency, 'USD');
    assert.equal(paid.amountMinor, 1_999);
    const succeeded = events.published[0] as PaymentSucceeded;
    assert.equal(succeeded.currency, 'USD');

    await refund.execute({ orderId: ORDER_ID, amountMinor: 1_999, currency: 'USD', reason: REASON });
    assert.deepEqual(
      cardGateway.refundRequests.map((r) => [r.amountMinor, r.currency]),
      [[1_999, 'USD']],
    );
    assert.equal((events.published.at(-1) as PaymentRefunded).currency, 'USD');
  });

  it('pays and refunds via PayPal in the order currency', async () => {
    orders.order = { ...orders.order, amountMinor: 4_250, currency: 'EUR' };

    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    assert.equal(started.currency, 'EUR');
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    await capture.execute(customer, started.id);
    assert.equal((events.published[0] as PaymentSucceeded).currency, 'EUR');

    await refund.execute({ orderId: ORDER_ID, amountMinor: 4_250, currency: 'EUR', reason: REASON });
    const refunded = events.published.at(-1) as PaymentRefunded;
    assert.equal(refunded.currency, 'EUR');
    assert.equal(refunded.amountMinor, 4_250);
  });

  it('refuses to refund in a currency other than the payment currency', async () => {
    const paid = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'card', card: VALID_CARD } });

    await assert.rejects(
      refund.execute({ orderId: ORDER_ID, amountMinor: paid.amountMinor, currency: 'USD', reason: REASON }),
    );
    assert.equal(cardGateway.refundRequests.length, 0);
    assert.equal((await payments.findById(paid.id))!.status, 'succeeded');
  });

  it('does not capture PayPal money if the order currency no longer matches the payment', async () => {
    const started = await payOrder.execute(customer, { orderId: ORDER_ID, method: { type: 'paypal' } });
    payPalApi.approve(started.paypal!.checkoutId, { payerEmail: 'buyer@example.com', declineOnCapture: false });
    orders.order = { ...orders.order, currency: 'USD' };

    const result = await capture.execute(customer, started.id);
    assert.equal(result.status, 'declined');
    assert.equal(result.declineReason, 'order_not_payable');
  });

  it('card stub refuses a refund in a different currency than the charge', async () => {
    const gateway = new FakePaymentGateway();
    const card = CardDetails.create(VALID_CARD, new Date('2026-01-15T10:00:00Z'));
    const charge = await gateway.charge({
      idempotencyKey: 'k1',
      amountMinor: 1_000,
      currency: 'EUR',
      card,
      description: 'test',
    });
    assert.equal(charge.status, 'succeeded');
    if (charge.status !== 'succeeded') return;
    const result = await gateway.refund({
      idempotencyKey: 'r1',
      transactionId: charge.transactionId,
      amountMinor: 1_000,
      currency: 'RUB',
      reason: REASON,
    });
    assert.deepEqual(result, { status: 'failed', reason: 'currency_mismatch' });
  });
});

describe('PayPal adapter', () => {
  it('converts minor units to PayPal decimal amounts with the currency code', () => {
    assert.deepEqual(toPayPalAmount(123_450, 'RUB'), { currency_code: 'RUB', value: '1234.50' });
    assert.deepEqual(toPayPalAmount(5, 'USD'), { currency_code: 'USD', value: '0.05' });
    assert.deepEqual(toPayPalAmount(100, 'EUR'), { currency_code: 'EUR', value: '1.00' });
  });

  it('parses PayPal amounts back into minor units', () => {
    assert.deepEqual(fromPayPalAmount({ currency_code: 'USD', value: '1234.50' }), { amountMinor: 123_450, currency: 'USD' });
    assert.deepEqual(fromPayPalAmount({ currency_code: 'EUR', value: '7' }), { amountMinor: 700, currency: 'EUR' });
    assert.throws(() => fromPayPalAmount({ currency_code: 'GBP', value: '1.00' }));
    assert.throws(() => fromPayPalAmount({ currency_code: 'RUB', value: '1.005' }));
  });
});
