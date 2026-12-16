import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InsufficientStockError } from '../src/catalog/domain/errors';
import { Product } from '../src/catalog/domain/Product';
import { OrderNotCancellableError, PaymentAmountMismatchError } from '../src/orders/domain/errors';
import { Order } from '../src/orders/domain/Order';
import { CardDetails } from '../src/payments/domain/CardDetails';
import { ValidationError } from '../src/shared/domain/errors';
import { Money } from '../src/shared/domain/Money';

const now = new Date('2026-01-15T10:00:00Z');

describe('Money', () => {
  it('accepts only non-negative integer kopecks', () => {
    assert.equal(Money.ofKopecks(12_345).kopecks, 12_345);
    assert.throws(() => Money.ofKopecks(1.5), ValidationError);
    assert.throws(() => Money.ofKopecks(-1), ValidationError);
  });

  it('multiplies without floating point errors', () => {
    assert.equal(Money.ofKopecks(1999).multiply(3).kopecks, 5997);
  });
});

describe('Product', () => {
  const product = () => Product.create({ id: 'p1', name: 'Чайник', priceKopecks: 250_000, stock: 3, now });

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

  it('requires a positive price', () => {
    assert.throws(() => Product.create({ id: 'p2', name: 'X', priceKopecks: 0, stock: 1, now }), ValidationError);
  });
});

describe('Order', () => {
  const place = () =>
    Order.place({
      id: 'o1',
      customerId: 'c1',
      now,
      items: [
        { productId: 'p1', productName: 'Чайник', unitPriceKopecks: 250_000, quantity: 2 },
        { productId: 'p2', productName: 'Кружка', unitPriceKopecks: 49_900, quantity: 1 },
      ],
    });

  it('computes the total in kopecks', () => {
    const order = place();
    assert.equal(order.total.kopecks, 549_900);
    assert.equal(order.status, 'pending_payment');
  });

  it('can be cancelled only before payment', () => {
    const order = place();
    order.markPaid(Money.ofKopecks(549_900), now);
    assert.equal(order.status, 'paid');
    assert.throws(() => order.cancel(now), OrderNotCancellableError);
  });

  it('rejects a payment for a different amount', () => {
    assert.throws(() => place().markPaid(Money.ofKopecks(1), now), PaymentAmountMismatchError);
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
