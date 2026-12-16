import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InsufficientStockError } from '../src/catalog/domain/errors';
import { Product } from '../src/catalog/domain/Product';
import {
  MixedCurrencyOrderError,
  OrderAlreadyDeliveredError,
  OrderAssemblyStartedError,
  OrderBelowMinimumPaymentError,
  OrderNotAssemblableError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  PaymentAmountMismatchError,
} from '../src/orders/domain/errors';
import { MAX_CANCELLATION_REASON_LENGTH, Order } from '../src/orders/domain/Order';
import { CardDetails } from '../src/payments/domain/CardDetails';
import { parseCurrency } from '../src/shared/domain/Currency';
import { ValidationError } from '../src/shared/domain/errors';
import { CurrencyMismatchError, Money } from '../src/shared/domain/Money';

const now = new Date('2026-01-15T10:00:00Z');

describe('Currency', () => {
  it('supports RUB, USD and EUR only', () => {
    assert.equal(parseCurrency('USD'), 'USD');
    assert.throws(() => parseCurrency('GBP'), ValidationError);
    assert.throws(() => parseCurrency('usd'), ValidationError);
  });
});

describe('Money', () => {
  it('accepts only non-negative integer minor units', () => {
    assert.equal(Money.of(12_345, 'RUB').amountMinor, 12_345);
    assert.throws(() => Money.of(1.5, 'RUB'), ValidationError);
    assert.throws(() => Money.of(-1, 'USD'), ValidationError);
  });

  it('multiplies without floating point errors', () => {
    assert.equal(Money.of(1999, 'EUR').multiply(3).amountMinor, 5997);
  });

  it('never combines different currencies', () => {
    assert.throws(() => Money.of(100, 'RUB').add(Money.of(100, 'USD')), CurrencyMismatchError);
    assert.equal(Money.of(100, 'RUB').equals(Money.of(100, 'EUR')), false);
  });
});

describe('Product', () => {
  const product = () => Product.create({ id: 'p1', name: 'Чайник', priceMinor: 250_000, currency: 'RUB', stock: 3, now });

  it('reserves and releases stock', () => {
    const p = product();
    p.reserve(2, now);
    assert.equal(p.stock, 1);
    p.release(2, now);
    assert.equal(p.stock, 3);
  });

  it('never lets stock go negative', () => {
    const p = product();
    assert.throws(() => p.reserve(4, now), InsufficientStockError);
    assert.equal(p.stock, 3);
  });

  it('requires a positive price in a supported currency', () => {
    assert.throws(
      () => Product.create({ id: 'p2', name: 'X', priceMinor: 0, currency: 'RUB', stock: 1, now }),
      ValidationError,
    );
    assert.throws(
      () => Product.create({ id: 'p2', name: 'X', priceMinor: 100, currency: 'JPY', stock: 1, now }),
      ValidationError,
    );
  });

  it('changes price together with currency', () => {
    const p = product();
    p.changePrice(1_999, 'USD', now);
    assert.equal(p.price.amountMinor, 1_999);
    assert.equal(p.price.currency, 'USD');
  });
});

describe('Order', () => {
  const place = () =>
    Order.place({
      id: 'o1',
      customerId: 'c1',
      now,
      items: [
        { productId: 'p1', productName: 'Чайник', unitPriceMinor: 250_000, currency: 'RUB', quantity: 2 },
        { productId: 'p2', productName: 'Кружка', unitPriceMinor: 49_900, currency: 'RUB', quantity: 1 },
      ],
    });

  it('computes the total in the currency of its items', () => {
    const order = place();
    assert.equal(order.total.amountMinor, 549_900);
    assert.equal(order.currency, 'RUB');
    assert.equal(order.status, 'pending_payment');
  });

  it('does not mix currencies in one order', () => {
    assert.throws(
      () =>
        Order.place({
          id: 'o2',
          customerId: 'c1',
          now,
          items: [
            { productId: 'p1', productName: 'Чайник', unitPriceMinor: 250_000, currency: 'RUB', quantity: 1 },
            { productId: 'p3', productName: 'Book', unitPriceMinor: 1_999, currency: 'USD', quantity: 1 },
          ],
        }),
      MixedCurrencyOrderError,
    );
  });

  it('an unpaid order is cancelled without a refund and keeps the reason', () => {
    const order = place();
    order.cancel('Передумал', now);
    assert.equal(order.status, 'cancelled');
    assert.equal(order.cancellationReason, 'Передумал');
    assert.equal(order.refundDue(), null);
    assert.throws(() => order.cancel('Ещё раз', now), OrderNotCancellableError);
  });

  it('requires a non-blank cancellation reason', () => {
    const order = place();
    assert.throws(() => order.cancel('   ', now), ValidationError);
    assert.throws(() => order.cancel('x'.repeat(MAX_CANCELLATION_REASON_LENGTH + 1), now), ValidationError);
    assert.equal(order.status, 'pending_payment');
  });

  it('a paid order is cancelled with a full refund in the order currency', () => {
    const order = place();
    order.markPaid(Money.of(549_900, 'RUB'), now);
    order.cancel('Нашёл дешевле', now);
    assert.equal(order.refundDue()?.amountMinor, 549_900);
    assert.equal(order.refundDue()?.currency, 'RUB');
  });

  it('a paid order cannot be cancelled once assembly has started', () => {
    const order = place();
    order.markPaid(Money.of(549_900, 'RUB'), now);
    order.startAssembly(now);
    assert.equal(order.isAssemblyStarted, true);
    assert.throws(() => order.cancel('Передумал', now), OrderAssemblyStartedError);
    assert.equal(order.status, 'paid');
    assert.equal(order.cancellationReason, null);
  });

  it('an unpaid order cannot be cancelled once assembly has started, but can still be paid', () => {
    const order = place();
    order.startAssembly(now);
    assert.throws(() => order.cancel('Передумал', now), OrderAssemblyStartedError);
    assert.equal(order.status, 'pending_payment');
    order.markPaid(Money.of(549_900, 'RUB'), now);
    assert.equal(order.status, 'paid');
  });

  it('assembly starts only once and never for a cancelled order', () => {
    const order = place();
    order.startAssembly(now);
    assert.throws(() => order.startAssembly(now), OrderNotAssemblableError);

    const cancelled = place();
    cancelled.cancel('Передумал', now);
    assert.throws(() => cancelled.startAssembly(now), OrderNotAssemblableError);
  });

  it('is delivered only when paid and assembled, and then cannot be cancelled', () => {
    const order = place();
    assert.throws(() => order.markDelivered(now), OrderNotDeliverableError);
    order.markPaid(Money.of(549_900, 'RUB'), now);
    assert.throws(() => order.markDelivered(now), OrderNotDeliverableError);
    order.startAssembly(now);
    order.markDelivered(now);
    assert.equal(order.status, 'delivered');
    assert.throws(() => order.cancel('Передумал', now), OrderAlreadyDeliveredError);
    assert.throws(() => order.startAssembly(now), OrderNotAssemblableError);
  });

  it('rejects a payment for a different amount or in a different currency', () => {
    assert.throws(() => place().markPaid(Money.of(1, 'RUB'), now), PaymentAmountMismatchError);
    assert.throws(() => place().markPaid(Money.of(549_900, 'EUR'), now), PaymentAmountMismatchError);
  });

  it('cannot be paid when the total is below the minimum (100 RUB, 2 USD, 2 EUR)', () => {
    const single = (unitPriceMinor: number, currency: 'RUB' | 'USD' | 'EUR') =>
      Order.place({
        id: 'o-min',
        customerId: 'c1',
        now,
        items: [{ productId: 'p1', productName: 'Значок', unitPriceMinor, currency, quantity: 1 }],
      });

    const cheap = single(99_99, 'RUB');
    assert.equal(cheap.meetsMinimumPayment(), false);
    assert.throws(() => cheap.markPaid(Money.of(99_99, 'RUB'), now), OrderBelowMinimumPaymentError);
    assert.equal(cheap.status, 'pending_payment');
    cheap.cancel('Сумма меньше минимальной', now); // неоплачиваемый заказ можно отменить

    const exact = single(100_00, 'RUB');
    assert.equal(exact.meetsMinimumPayment(), true);
    exact.markPaid(Money.of(100_00, 'RUB'), now);
    assert.equal(exact.status, 'paid');

    assert.equal(single(1_99, 'USD').meetsMinimumPayment(), false);
    assert.equal(single(2_00, 'USD').meetsMinimumPayment(), true);
    assert.equal(single(1_99, 'EUR').meetsMinimumPayment(), false);
    assert.equal(single(2_00, 'EUR').meetsMinimumPayment(), true);
    // 2 USD меньше 100 RUB по сумме в копейках, но минимум считается в валюте заказа.
    assert.equal(single(2_00, 'USD').minimumPayment.amountMinor, 2_00);
  });

  it('survives a snapshot round trip', () => {
    const order = place();
    const restored = Order.restore(order.toSnapshot());
    assert.ok(restored.total.equals(order.total));

    order.startAssembly(now);
    assert.equal(Order.restore(order.toSnapshot()).isAssemblyStarted, true);
    const cancelled = place();
    cancelled.cancel('Передумал', now);
    assert.equal(Order.restore(cancelled.toSnapshot()).cancellationReason, 'Передумал');
  });
});

describe('CardDetails', () => {
  const valid = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123' };

  it('accepts a valid card and exposes only brand and last 4 digits', () => {
    const card = CardDetails.create(valid, now);
    assert.deepEqual(JSON.parse(JSON.stringify(card)), { brand: 'visa', last4: '4242' });
  });

  it('rejects an invalid number and an expired card', () => {
    assert.throws(() => CardDetails.create({ ...valid, number: '4242424242424241' }, now), ValidationError);
    assert.throws(() => CardDetails.create({ ...valid, expYear: 2025 }, now), ValidationError);
  });
});
