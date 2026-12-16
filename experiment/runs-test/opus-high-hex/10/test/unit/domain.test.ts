import { TEST_ADDRESS } from '../fakes';
import { describe, expect, it } from 'vitest';
import { Product } from '../../src/catalog/domain/Product';
import { InsufficientStockError } from '../../src/catalog/domain/errors';
import { Cart } from '../../src/orders/domain/Cart';
import { Order, parseCancellationReason } from '../../src/orders/domain/Order';
import { commonCurrency } from '../../src/orders/domain/currency';
import { MixedCurrenciesError } from '../../src/orders/domain/errors';
import { Card } from '../../src/payments/domain/Card';
import { MINIMUM_PAYMENT_KOPECKS, Payment, assertOrderPayable } from '../../src/payments/domain/Payment';
import { OrderAmountBelowMinimumError } from '../../src/payments/domain/errors';
import { ConflictError, ValidationError } from '../../src/shared/domain/errors';
import { assertPasswordPolicy, normalizeEmail } from '../../src/users/domain/User';

const now = new Date('2026-06-01T12:00:00Z');

describe('users domain', () => {
  it('normalizes email and rejects invalid ones', () => {
    expect(normalizeEmail('  Foo@Example.COM ')).toBe('foo@example.com');
    expect(() => normalizeEmail('not-an-email')).toThrow(ValidationError);
  });

  it('enforces password policy', () => {
    expect(() => assertPasswordPolicy('short')).toThrow(ValidationError);
    expect(() => assertPasswordPolicy('long-enough-password')).not.toThrow();
  });
});

describe('Product', () => {
  const make = (stock = 5) => Product.create({ id: 'p1', name: 'Чайник', priceKopecks: 199_990, currency: 'RUB', stock, now });

  it('stores price in integer kopecks', () => {
    expect(make().priceKopecks).toBe(199_990);
    expect(() => Product.create({ id: 'p', name: 'x', priceKopecks: 10.5, currency: 'RUB', stock: 1, now })).toThrow(ValidationError);
    expect(() => Product.create({ id: 'p', name: 'x', priceKopecks: -1, currency: 'RUB', stock: 1, now })).toThrow(ValidationError);
  });

  it('reserves and releases stock', () => {
    const p = make(5);
    p.reserve(3, now);
    expect(p.stock).toBe(2);
    p.release(3, now);
    expect(p.stock).toBe(5);
  });

  it('refuses to reserve more than available', () => {
    const p = make(2);
    expect(() => p.reserve(3, now)).toThrow(InsufficientStockError);
    expect(p.stock).toBe(2);
  });
});

describe('Cart', () => {
  it('accumulates quantities and removes lines', () => {
    const cart = Cart.empty('u1');
    cart.add('p1', 2);
    cart.add('p1', 3);
    cart.add('p2', 1);
    expect(cart.quantityOf('p1')).toBe(5);
    cart.setQuantity('p2', 0);
    expect(cart.items).toEqual([{ productId: 'p1', quantity: 5 }]);
    cart.clear();
    expect(cart.isEmpty).toBe(true);
  });

  it('rejects non-positive quantities', () => {
    const cart = Cart.empty('u1');
    expect(() => cart.add('p1', 0)).toThrow(ValidationError);
    expect(() => cart.add('p1', 1.5)).toThrow(ValidationError);
  });
});

describe('Order', () => {
  const place = () =>
    Order.place({
      id: 'o1',
      customerId: 'u1',
      lines: [
        { productId: 'p1', productName: 'A', unitPriceKopecks: 10_050, currency: 'RUB', quantity: 2 },
        { productId: 'p2', productName: 'B', unitPriceKopecks: 99, currency: 'RUB', quantity: 1 },
      ],
      deliveryAddress: TEST_ADDRESS, now,
    });

  it('calculates total in kopecks and starts as pending payment', () => {
    const order = place();
    expect(order.totalKopecks).toBe(20_199);
    expect(order.status).toBe('pending_payment');
  });

  it('can be cancelled while unpaid without a refund', () => {
    const order = place();
    expect(order.requiresRefundOnCancel).toBe(false);
    order.cancel({ now, reason: 'Передумал' });
    expect(order.status).toBe('cancelled');
    expect(order.refunds).toEqual([]);
    expect(() => order.cancel({ now, reason: 'Передумал' })).toThrow(ConflictError);
  });

  it('can be cancelled after payment only together with a refund', () => {
    const paid = place();
    paid.recordPayment('pay1', 20_199, now);
    expect(paid.status).toBe('paid');
    expect(() => paid.recordPayment('pay2', 20_199, now)).toThrow(ConflictError);
    expect(paid.requiresRefundOnCancel).toBe(true);
    expect(() => paid.cancel({ now, reason: 'Передумал' })).toThrow(ConflictError);
    expect(() => paid.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'r', paymentId: 'pay1', amountKopecks: 20_199, currency: 'USD' }] })).toThrow(ConflictError);
    expect(() => paid.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'r', paymentId: 'pay1', amountKopecks: 100, currency: 'RUB' }] })).toThrow(ConflictError);
    paid.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'ref1', paymentId: 'pay1', amountKopecks: 20_199, currency: 'RUB' }] });
    expect(paid.status).toBe('cancelled');
    expect(paid.refunds.map((r) => r.refundId)).toEqual(['ref1']);
  });

  it('can start assembly while pending or paid, once; then it cannot be cancelled', () => {
    const unpaid = place();
    expect(unpaid.isAssemblyStarted).toBe(false);
    unpaid.startAssembly(now);
    expect(unpaid.assemblyStartedAt).toEqual(now);
    expect(() => unpaid.startAssembly(now)).toThrow(ConflictError);
    expect(() => unpaid.assertCancellable()).toThrow(expect.objectContaining({ code: 'order_assembly_started' }));
    expect(() => unpaid.cancel({ now, reason: 'Передумал' })).toThrow(ConflictError);
    expect(unpaid.status).toBe('pending_payment');

    const paid = place();
    paid.recordPayment('pay1', 20_199, now);
    paid.startAssembly(now);
    expect(() =>
      paid.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'r', paymentId: 'pay1', amountKopecks: 20_199, currency: 'RUB' }] }),
    ).toThrow(expect.objectContaining({ code: 'order_assembly_started' }));
    expect(paid.status).toBe('paid');
    expect(paid.refunds).toEqual([]);

    const cancelled = place();
    cancelled.cancel({ now, reason: 'Передумал' });
    expect(() => cancelled.startAssembly(now)).toThrow(expect.objectContaining({ code: 'order_not_assemblable' }));
  });

  it('keeps the cancellation reason given by the canceller', () => {
    expect(parseCancellationReason('  Не нужен\n больше ')).toBe('Не нужен больше');
    expect(() => parseCancellationReason('   ')).toThrow(ValidationError);
    expect(() => parseCancellationReason('x'.repeat(256))).toThrow(ValidationError);

    const order = place();
    expect(() => order.cancel({ now, reason: '' })).toThrow(ValidationError);
    expect(order.status).toBe('pending_payment');
    order.cancel({ now, reason: 'Ошибся с размером' });
    expect(order.cancellationReason).toBe('Ошибся с размером');
  });

  it('can be delivered only after payment and cannot be cancelled after delivery', () => {
    const order = place();
    expect(() => order.markDelivered(now)).toThrow(ConflictError);
    order.recordPayment('pay1', 20_199, now);
    order.markDelivered(now);
    expect(order.status).toBe('delivered');
    expect(order.deliveredAt).toEqual(now);
    expect(() => order.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'ref', paymentId: 'pay1', amountKopecks: 20_199, currency: 'RUB' }] })).toThrow(ConflictError);
    expect(() => order.markDelivered(now)).toThrow(ConflictError);
  });

  it('is visible to its owner and to admins of its delivery region only', () => {
    const order = place();
    expect(order.isVisibleTo({ userId: 'u1', role: 'customer' })).toBe(true);
    expect(order.isVisibleTo({ userId: 'u2', role: 'customer' })).toBe(false);
    expect(order.region).toBe(TEST_ADDRESS.region);
    expect(order.isVisibleTo({ userId: 'admin', role: 'admin', region: order.region })).toBe(true);
    expect(order.isVisibleTo({ userId: 'admin', role: 'admin' })).toBe(false);
  });

  it('takes the currency of its lines and refuses to mix currencies', () => {
    expect(place().currency).toBe('RUB');
    const usd = Order.place({
      id: 'o2',
      customerId: 'u1',
      lines: [{ productId: 'p1', productName: 'A', unitPriceKopecks: 1_999, currency: 'USD', quantity: 3 }],
      deliveryAddress: TEST_ADDRESS, now,
    });
    expect(usd.currency).toBe('USD');
    expect(usd.totalKopecks).toBe(5_997);
    expect(() =>
      Order.place({
        id: 'o3',
        customerId: 'u1',
        lines: [
          { productId: 'p1', productName: 'A', unitPriceKopecks: 100, currency: 'USD', quantity: 1 },
          { productId: 'p2', productName: 'B', unitPriceKopecks: 100, currency: 'EUR', quantity: 1 },
        ],
        deliveryAddress: TEST_ADDRESS, now,
      }),
    ).toThrow(MixedCurrenciesError);
  });

  it('requires at least one line', () => {
    expect(() => Order.place({ id: 'o', customerId: 'u', lines: [], deliveryAddress: TEST_ADDRESS, now })).toThrow(ValidationError);
  });
});

describe('payments domain', () => {
  const valid = { number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123' };

  it('accepts a valid card and keeps only last4/brand for storage', () => {
    const card = Card.create(valid, now);
    expect(card.last4).toBe('4242');
    expect(card.brand).toBe('visa');
  });

  it('rejects invalid card data', () => {
    expect(() => Card.create({ ...valid, number: '4242424242424241' }, now)).toThrow(ValidationError);
    expect(() => Card.create({ ...valid, expYear: 2025 }, now)).toThrow(ValidationError);
    expect(() => Card.create({ ...valid, expMonth: 13 }, now)).toThrow(ValidationError);
    expect(() => Card.create({ ...valid, cvc: '12' }, now)).toThrow(ValidationError);
  });

  it('allows paying only pending orders', () => {
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 10_000, paidKopecks: 0, region: null, currency: 'RUB', status: 'pending_payment' })).not.toThrow();
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 10_000, paidKopecks: 0, region: null, currency: 'RUB', status: 'paid' })).toThrow(ConflictError);
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 10_000, paidKopecks: 0, region: null, currency: 'RUB', status: 'cancelled' })).toThrow(ConflictError);
  });

  it('requires the order amount to reach the minimum payment: 100 RUB, 2 USD, 2 EUR', () => {
    const order = (amountKopecks: number, currency: 'RUB' | 'USD' | 'EUR') =>
      ({ orderId: 'o', amountKopecks, paidKopecks: 0, region: null, currency, status: 'pending_payment' }) as const;
    expect(MINIMUM_PAYMENT_KOPECKS).toEqual({ RUB: 10_000, USD: 200, EUR: 200 });

    expect(() => assertOrderPayable(order(9_999, 'RUB'))).toThrow(OrderAmountBelowMinimumError);
    expect(() => assertOrderPayable(order(10_000, 'RUB'))).not.toThrow();
    expect(() => assertOrderPayable(order(199, 'USD'))).toThrow(OrderAmountBelowMinimumError);
    expect(() => assertOrderPayable(order(200, 'USD'))).not.toThrow();
    expect(() => assertOrderPayable(order(199, 'EUR'))).toThrow(OrderAmountBelowMinimumError);
    expect(() => assertOrderPayable(order(200, 'EUR'))).not.toThrow();
    // 2 USD — достаточно для долларового заказа, но 200 копеек — не 100 рублей.
    expect(() => assertOrderPayable(order(200, 'RUB'))).toThrow(OrderAmountBelowMinimumError);

    let caught: unknown;
    try {
      assertOrderPayable(order(150, 'EUR'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      kind: 'conflict',
      code: 'order_amount_below_minimum',
      details: { amountKopecks: 150, currency: 'EUR', minimumKopecks: 200 },
    });
  });
});

describe('multi-currency', () => {
  it('product price has a currency from the supported list', () => {
    const base = { id: 'p', name: 'x', priceKopecks: 100, stock: 1, now };
    expect(Product.create({ ...base, currency: 'usd' }).currency).toBe('USD');
    expect(Product.create({ ...base, currency: 'EUR' }).currency).toBe('EUR');
    expect(() => Product.create({ ...base, currency: 'GBP' })).toThrow(ValidationError);
    const p = Product.create({ ...base, currency: 'RUB' });
    p.update({ currency: 'EUR' }, now);
    expect(p.currency).toBe('EUR');
    expect(() => p.update({ currency: 'XXX' }, now)).toThrow(ValidationError);
  });

  it('commonCurrency returns the single currency or rejects a mix', () => {
    expect(commonCurrency([])).toBeNull();
    expect(commonCurrency(['USD', 'USD'])).toBe('USD');
    expect(() => commonCurrency(['RUB', 'EUR'])).toThrow(MixedCurrenciesError);
  });

  it('payment is made and refunded in the order currency', () => {
    const payment = Payment.byCard({
      id: 'pay1',
      order: { orderId: 'o1', amountKopecks: 5_000, paidKopecks: 0, region: null, currency: 'EUR', status: 'pending_payment' },
      amountKopecks: 5_000,
      payerId: 'u1',
      card: Card.create({ number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123' }, now),
      result: { approved: true, transactionId: 'tx1' },
      now,
    });
    expect(payment.currency).toBe('EUR');
    expect(() => payment.assertRefundable(5_000, 'RUB')).toThrow(ValidationError);
    expect(() => payment.assertRefundable(5_000, 'EUR')).not.toThrow();
  });
});
