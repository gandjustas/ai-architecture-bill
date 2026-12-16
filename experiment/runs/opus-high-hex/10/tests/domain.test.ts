import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InsufficientStockError } from '../src/catalog/domain/errors';
import { Product } from '../src/catalog/domain/Product';
import {
  ItemNotInOrderError,
  MixedCurrencyOrderError,
  OrderNotReturnableError,
  ReturnQuantityExceededError,
  OrderAlreadyDeliveredError,
  OrderAlreadyPaidError,
  OrderAssemblyStartedError,
  OrderBelowMinimumPaymentError,
  OrderNotAssemblableError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  OrderOverpaymentError,
  PaymentAmountMismatchError,
  UnknownPromoCodeError,
} from '../src/orders/domain/errors';
import { DeliveryAddress } from '../src/orders/domain/DeliveryAddress';
import { maxDiscountFor } from '../src/orders/domain/Discount';
import { MAX_CANCELLATION_REASON_LENGTH, Order } from '../src/orders/domain/Order';
import { PromoCode } from '../src/orders/domain/PromoCode';
import { CardDetails } from '../src/payments/domain/CardDetails';
import { canActInRegion, regionScopeOf } from '../src/shared/application/Principal';
import { parseCurrency } from '../src/shared/domain/Currency';
import { parseRegion } from '../src/shared/domain/Region';
import { ValidationError } from '../src/shared/domain/errors';
import { CurrencyMismatchError, Money } from '../src/shared/domain/Money';

const now = new Date('2026-01-15T10:00:00Z');
const moscow = DeliveryAddress.create({ region: 'RU-MOW', city: 'Москва', line: 'ул. Тверская, д. 1' });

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
  // 4 499 ₽ — меньше порога скидки за крупный заказ, поэтому сумма равна сумме позиций.
  const place = () =>
    Order.place({
      id: 'o1',
      customerId: 'c1',
      deliveryAddress: moscow,
      now,
      items: [
        { productId: 'p1', productName: 'Чайник', unitPriceMinor: 200_000, currency: 'RUB', quantity: 2 },
        { productId: 'p2', productName: 'Кружка', unitPriceMinor: 49_900, currency: 'RUB', quantity: 1 },
      ],
    });

  it('computes the total in the currency of its items', () => {
    const order = place();
    assert.equal(order.subtotal.amountMinor, 449_900);
    assert.equal(order.discount, null);
    assert.equal(order.total.amountMinor, 449_900);
    assert.equal(order.currency, 'RUB');
    assert.equal(order.status, 'pending_payment');
  });

  it('does not mix currencies in one order', () => {
    assert.throws(
      () =>
        Order.place({
          id: 'o2',
          customerId: 'c1',
          deliveryAddress: moscow,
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
    order.recordPayment('pay-1', Money.of(449_900, 'RUB'), now);
    order.cancel('Нашёл дешевле', now);
    assert.equal(order.refundDue()?.amountMinor, 449_900);
    assert.equal(order.refundDue()?.currency, 'RUB');
  });

  it('a paid order cannot be cancelled once assembly has started', () => {
    const order = place();
    order.recordPayment('pay-1', Money.of(449_900, 'RUB'), now);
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
    order.recordPayment('pay-1', Money.of(449_900, 'RUB'), now);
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
    order.recordPayment('pay-1', Money.of(449_900, 'RUB'), now);
    assert.throws(() => order.markDelivered(now), OrderNotDeliverableError);
    order.startAssembly(now);
    order.markDelivered(now);
    assert.equal(order.status, 'delivered');
    assert.throws(() => order.cancel('Передумал', now), OrderAlreadyDeliveredError);
    assert.throws(() => order.startAssembly(now), OrderNotAssemblableError);
  });

  it('rejects a payment in a different currency, a zero payment and an overpayment', () => {
    assert.throws(() => place().recordPayment('pay-1', Money.of(449_900, 'EUR'), now), PaymentAmountMismatchError);
    assert.throws(() => place().recordPayment('pay-1', Money.of(0, 'RUB'), now), ValidationError);
    assert.throws(() => place().recordPayment('pay-1', Money.of(449_901, 'RUB'), now), OrderOverpaymentError);
  });

  it('is paid in parts, by several payments, and becomes paid when they reach the total', () => {
    const order = place();
    assert.equal(order.recordPayment('card-1', Money.of(100_000, 'RUB'), now), true);
    assert.equal(order.status, 'pending_payment');
    assert.equal(order.paidAmount.amountMinor, 100_000);
    assert.equal(order.outstanding.amountMinor, 349_900);
    assert.equal(order.paidAt, null);

    // Повтор того же платежа не засчитывается второй раз.
    assert.equal(order.recordPayment('card-1', Money.of(100_000, 'RUB'), now), false);
    assert.equal(order.paidAmount.amountMinor, 100_000);

    // Переплата запрещена: платёж больше остатка отклоняется, ничего не меняя.
    assert.throws(() => order.recordPayment('paypal-1', Money.of(349_901, 'RUB'), now), OrderOverpaymentError);
    assert.equal(order.paidAmount.amountMinor, 100_000);

    order.recordPayment('paypal-1', Money.of(349_900, 'RUB'), now);
    assert.equal(order.status, 'paid');
    assert.equal(order.isFullyPaid, true);
    assert.equal(order.paidAt, now);
    assert.deepEqual(
      order.payments.map((p) => p.paymentId),
      ['card-1', 'paypal-1'],
    );
    assert.throws(() => order.recordPayment('card-2', Money.of(1, 'RUB'), now), OrderAlreadyPaidError);
  });

  it('refunds everything received when a partially paid order is cancelled', () => {
    const order = place();
    order.recordPayment('card-1', Money.of(100_000, 'RUB'), now);
    order.recordPayment('paypal-1', Money.of(50_000, 'RUB'), now);
    order.cancel('Передумал', now);
    assert.equal(order.refundDue()?.amountMinor, 150_000);

    const restored = Order.restore(order.toSnapshot());
    assert.equal(restored.refundDue()?.amountMinor, 150_000);
    assert.equal(restored.payments.length, 2);
  });

  it('rejects an inconsistent set of payments on restore', () => {
    const order = place();
    order.recordPayment('card-1', Money.of(100_000, 'RUB'), now);
    const snapshot = order.toSnapshot();
    assert.throws(() =>
      Order.restore({ ...snapshot, payments: [...snapshot.payments, { paymentId: 'x', amountMinor: 400_000, paidAt: now }] }),
    );
    assert.throws(() => Order.restore({ ...snapshot, status: 'paid', paidAt: now }));
  });

  it('cannot be paid when the total is below the minimum (100 RUB, 2 USD, 2 EUR)', () => {
    const single = (unitPriceMinor: number, currency: 'RUB' | 'USD' | 'EUR') =>
      Order.place({
        id: 'o-min',
        customerId: 'c1',
        deliveryAddress: moscow,
        now,
        items: [{ productId: 'p1', productName: 'Значок', unitPriceMinor, currency, quantity: 1 }],
      });

    const cheap = single(99_99, 'RUB');
    assert.equal(cheap.meetsMinimumPayment(), false);
    assert.throws(() => cheap.recordPayment('pay-1', Money.of(99_99, 'RUB'), now), OrderBelowMinimumPaymentError);
    assert.equal(cheap.status, 'pending_payment');
    cheap.cancel('Сумма меньше минимальной', now); // неоплачиваемый заказ можно отменить

    const exact = single(100_00, 'RUB');
    assert.equal(exact.meetsMinimumPayment(), true);
    exact.recordPayment('pay-1', Money.of(100_00, 'RUB'), now);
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

  it('takes its delivery region from the delivery address and keeps it on restore', () => {
    const order = place();
    assert.equal(order.deliveryRegion, 'RU-MOW');
    assert.equal(Order.restore(order.toSnapshot()).deliveryRegion, 'RU-MOW');
    // Заказ, оформленный до появления адресов: региона нет, сотрудники регионов его не видят.
    const legacy = Order.restore({ ...order.toSnapshot(), deliveryAddress: null });
    assert.equal(legacy.deliveryRegion, null);
  });
});

describe('Order item returns', () => {
  const KETTLE = 'p-kettle';
  const MUG = 'p-mug';
  // 6 499 ₽ > 5000 ₽ — скидка 10%: subtotal 649 900, total 584 910.
  const paidOrder = () => {
    const order = Order.place({
      id: 'o-ret',
      customerId: 'c1',
      deliveryAddress: moscow,
      now,
      items: [
        { productId: KETTLE, productName: 'Чайник', unitPriceMinor: 300_000, currency: 'RUB', quantity: 2 },
        { productId: MUG, productName: 'Кружка', unitPriceMinor: 49_900, currency: 'RUB', quantity: 1 },
      ],
    });
    order.recordPayment('pay-1', Money.of(300_000, 'RUB'), now);
    order.recordPayment('pay-2', order.outstanding, now);
    return order;
  };

  it('refunds returned items at their price after the order discount, several times, up to the paid amount', () => {
    const order = paidOrder();
    assert.equal(order.total.amountMinor, 584_910);

    const first = order.returnItems('r1', [{ productId: KETTLE, quantity: 1 }], 'Брак', now);
    assert.equal(first.amountMinor, 270_000); // 300 000 − 10%
    const second = order.returnItems('r2', [{ productId: MUG, quantity: 1 }], 'Не подошла', now);
    assert.equal(second.amountMinor, 44_910);
    const third = order.returnItems('r3', [{ productId: KETTLE, quantity: 1 }], 'Брак', now);
    assert.equal(third.amountMinor, 270_000);

    assert.equal(order.refundedAmount.amountMinor, order.paidAmount.amountMinor, 'everything returned = everything paid');
    assert.equal(order.status, 'paid', 'the order is not cancelled');
    assert.equal(order.returnedQuantityOf(KETTLE), 2);
    assert.deepEqual(order.remainingLines(), []);
    assert.throws(() => order.returnItems('r4', [{ productId: MUG, quantity: 1 }], 'Ещё раз', now), ReturnQuantityExceededError);
  });

  it('never loses or adds a kopeck to rounding: the sum of returns equals the discounted total', () => {
    const order = Order.place({
      id: 'o-round',
      customerId: 'c1',
      deliveryAddress: moscow,
      now,
      promoCode: PromoCode.parse('SALE20'),
      items: [{ productId: KETTLE, productName: 'Значок', unitPriceMinor: 33_333, currency: 'RUB', quantity: 3 }],
    });
    assert.equal(order.total.amountMinor, 79_999);
    order.recordPayment('pay-1', order.total, now);

    const amounts = ['r1', 'r2', 'r3'].map(
      (id) => order.returnItems(id, [{ productId: KETTLE, quantity: 1 }], 'Возврат', now).amountMinor,
    );
    assert.deepEqual(amounts, [26_666, 26_666, 26_667]);
    assert.equal(amounts.reduce((a, b) => a + b, 0), 79_999);
  });

  it('accepts returns only for a fully paid order and only for items of the order', () => {
    const unpaid = place();
    assert.throws(() => unpaid.returnItems('r1', [{ productId: 'p1', quantity: 1 }], 'Брак', now), OrderNotReturnableError);

    const order = paidOrder();
    assert.throws(() => order.returnItems('r1', [], 'Брак', now), ValidationError);
    assert.throws(() => order.returnItems('r1', [{ productId: 'p-unknown', quantity: 1 }], 'Брак', now), ItemNotInOrderError);
    assert.throws(() => order.returnItems('r1', [{ productId: KETTLE, quantity: 3 }], 'Брак', now), ReturnQuantityExceededError);
    assert.throws(() => order.returnItems('r1', [{ productId: KETTLE, quantity: 0 }], 'Брак', now), ValidationError);
    assert.throws(
      () => order.returnItems('r1', [{ productId: KETTLE, quantity: 1 }, { productId: KETTLE, quantity: 1 }], 'Брак', now),
      ValidationError,
    );
    assert.throws(() => order.returnItems('r1', [{ productId: KETTLE, quantity: 1 }], ' ', now), ValidationError);
    assert.equal(order.returns.length, 0);
  });

  it('refunds only what is left when a partially returned order is cancelled', () => {
    const order = paidOrder();
    order.returnItems('r1', [{ productId: KETTLE, quantity: 1 }], 'Брак', now);
    order.cancel('Передумал', now);
    assert.equal(order.refundDue()?.amountMinor, 584_910 - 270_000);
    assert.deepEqual(order.remainingLines(), [
      { productId: KETTLE, quantity: 1 },
      { productId: MUG, quantity: 1 },
    ]);
  });

  it('keeps returns on restore and rejects inconsistent ones', () => {
    const order = paidOrder();
    order.returnItems('r1', [{ productId: KETTLE, quantity: 1 }], 'Брак', now);
    const restored = Order.restore(order.toSnapshot());
    assert.equal(restored.refundedAmount.amountMinor, 270_000);
    assert.equal(restored.returnedQuantityOf(KETTLE), 1);

    const snapshot = order.toSnapshot();
    assert.throws(() => Order.restore({ ...snapshot, returns: [{ ...snapshot.returns[0]!, amountMinor: 300_000 }] }));
    assert.throws(() =>
      Order.restore({ ...snapshot, returns: [{ ...snapshot.returns[0]!, items: [{ productId: KETTLE, quantity: 3 }] }] }),
    );
  });

  const place = () =>
    Order.place({
      id: 'o-unpaid',
      customerId: 'c1',
      deliveryAddress: moscow,
      now,
      items: [{ productId: 'p1', productName: 'Чайник', unitPriceMinor: 200_000, currency: 'RUB', quantity: 1 }],
    });
});

describe('DeliveryAddress and Region', () => {
  it('normalizes the region code and requires city and street', () => {
    const a = DeliveryAddress.create({ region: ' ru-spe ', city: ' Санкт-Петербург ', line: 'Невский пр., д. 1', postalCode: '' });
    assert.equal(a.region, 'RU-SPE');
    assert.equal(a.city, 'Санкт-Петербург');
    assert.equal(a.postalCode, null);
    assert.throws(() => DeliveryAddress.create({ region: 'Москва', city: 'Москва', line: 'x' }), ValidationError);
    assert.throws(() => DeliveryAddress.create({ region: 'RU-MOW', city: ' ', line: 'x' }), ValidationError);
    assert.throws(() => DeliveryAddress.create({ region: 'RU-MOW', city: 'Москва', line: '' }), ValidationError);
    assert.throws(() => parseRegion('RUS-MOW'), ValidationError);
    assert.equal(parseRegion('us-ca'), 'US-CA');
  });
});

describe('Regional access', () => {
  const staff = (role: 'manager' | 'support' | 'admin', region: string | null) => ({ userId: 'u', role, region });

  it('grants a regional permission only when the regions match', () => {
    assert.equal(canActInRegion(staff('manager', 'RU-MOW'), 'orders.cancel_any', 'RU-MOW'), true);
    assert.equal(canActInRegion(staff('manager', 'RU-MOW'), 'orders.cancel_any', 'RU-SPE'), false);
    assert.equal(canActInRegion(staff('manager', null), 'orders.view_any', 'RU-MOW'), false);
    assert.equal(canActInRegion(staff('admin', 'RU-MOW'), 'orders.view_any', null), false);
    assert.equal(canActInRegion(staff('support', 'RU-MOW'), 'orders.view_any', 'RU-MOW'), false);
    assert.equal(canActInRegion(staff('support', 'RU-MOW'), 'payments.view_any', 'RU-MOW'), true);
  });

  it('scopes lists by region: undefined — own data only, null — nothing', () => {
    assert.equal(regionScopeOf({ userId: 'c', role: 'customer', region: 'RU-MOW' }, 'orders.view_any'), undefined);
    assert.equal(regionScopeOf(staff('manager', null), 'orders.view_any'), null);
    assert.equal(regionScopeOf(staff('admin', 'RU-SPE'), 'orders.view_any'), 'RU-SPE');
  });
});

describe('Order discounts', () => {
  const single = (unitPriceMinor: number, currency: 'RUB' | 'USD' | 'EUR' = 'RUB', promo?: string) =>
    Order.place({
      id: 'o-disc',
      customerId: 'c1',
      deliveryAddress: moscow,
      now,
      promoCode: PromoCode.parse(promo),
      items: [{ productId: 'p1', productName: 'Товар', unitPriceMinor, currency, quantity: 1 }],
    });

  it('gives 10% for an order over 5000 RUB (100 USD / 100 EUR), strictly over the threshold', () => {
    assert.equal(single(5000_00).discount, null, 'exactly 5000 RUB is not "over"');
    const big = single(5000_01);
    assert.equal(big.discount?.kind, 'large_order');
    assert.equal(big.discount?.percent, 10);
    assert.equal(big.discount?.amount.amountMinor, 500_00); // 500 000.1 копейки -> 500 000
    assert.equal(big.total.amountMinor, 5000_01 - 500_00);

    assert.equal(single(100_00, 'USD').discount, null);
    assert.equal(single(100_01, 'USD').discount?.percent, 10);
    assert.equal(single(100_01, 'EUR').discount?.percent, 10);
  });

  it('gives 20% for promo code SALE20, case-insensitive', () => {
    const order = single(1000_00, 'RUB', ' sale20 ');
    assert.equal(order.promoCode, 'SALE20');
    assert.equal(order.discount?.kind, 'promo_code');
    assert.equal(order.discount?.percent, 20);
    assert.equal(order.total.amountMinor, 800_00);
  });

  it('does not stack discounts: the larger one applies', () => {
    const order = single(10_000_00, 'RUB', 'SALE20');
    assert.equal(order.discount?.kind, 'promo_code');
    assert.equal(order.discount?.percent, 20);
    assert.equal(order.total.amountMinor, 8_000_00, 'not 70% of the sum');
  });

  it('rejects an unknown promo code and treats an empty one as absent', () => {
    assert.throws(() => PromoCode.parse('SALE99'), UnknownPromoCodeError);
    assert.equal(PromoCode.parse('  '), null);
    assert.equal(PromoCode.parse(undefined), null);
  });

  it('never discounts more than 50% of the sum', () => {
    assert.equal(maxDiscountFor(Money.of(1_001, 'RUB')).amountMinor, 500);
    for (const subtotal of [1, 3, 99_99, 5000_01, 123_456_789]) {
      const order = single(subtotal, 'RUB', 'SALE20');
      assert.ok(order.discount!.amount.amountMinor * 2 <= subtotal);
      assert.equal(order.total.amountMinor, subtotal - order.discount!.amount.amountMinor);
    }
  });

  it('pays, refunds and checks the minimum against the total after discount', () => {
    const order = single(5_500_00); // 5 500 ₽ -> 10% -> 4 950 ₽
    assert.throws(() => order.recordPayment('pay-1', Money.of(5_500_00, 'RUB'), now), OrderOverpaymentError);
    order.recordPayment('pay-1', Money.of(4_950_00, 'RUB'), now);
    order.cancel('Передумал', now);
    assert.equal(order.refundDue()?.amountMinor, 4_950_00);

    // 110 ₽ с промокодом — 88 ₽ к оплате, это меньше минимума в 100 ₽.
    const cheap = single(110_00, 'RUB', 'SALE20');
    assert.equal(cheap.total.amountMinor, 88_00);
    assert.equal(cheap.meetsMinimumPayment(), false);
    assert.throws(() => cheap.recordPayment('pay-1', Money.of(88_00, 'RUB'), now), OrderBelowMinimumPaymentError);
    // 125 ₽ с промокодом — ровно 100 ₽, оплатить можно.
    assert.equal(single(125_00, 'RUB', 'SALE20').meetsMinimumPayment(), true);
  });

  it('keeps the discount fixed at placement through a snapshot round trip', () => {
    const order = single(6_000_00, 'RUB', 'SALE20');
    const restored = Order.restore(order.toSnapshot());
    assert.equal(restored.total.amountMinor, 4_800_00);
    assert.deepEqual(restored.discount, order.discount);
    assert.equal(restored.promoCode, 'SALE20');

    assert.throws(() => Order.restore({ ...order.toSnapshot(), discountMinor: 3_000_01, totalMinor: 2_999_99 }));
    assert.throws(() => Order.restore({ ...order.toSnapshot(), totalMinor: 6_000_00 }));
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
