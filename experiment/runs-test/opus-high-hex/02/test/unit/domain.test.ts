import { describe, expect, it } from 'vitest';
import { Product } from '../../src/catalog/domain/Product';
import { InsufficientStockError } from '../../src/catalog/domain/errors';
import { Cart } from '../../src/orders/domain/Cart';
import { Order } from '../../src/orders/domain/Order';
import { Card } from '../../src/payments/domain/Card';
import { assertOrderPayable } from '../../src/payments/domain/Payment';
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
  const make = (stock = 5) => Product.create({ id: 'p1', name: 'Чайник', priceKopecks: 199_990, stock, now });

  it('stores price in integer kopecks', () => {
    expect(make().priceKopecks).toBe(199_990);
    expect(() => Product.create({ id: 'p', name: 'x', priceKopecks: 10.5, stock: 1, now })).toThrow(ValidationError);
    expect(() => Product.create({ id: 'p', name: 'x', priceKopecks: -1, stock: 1, now })).toThrow(ValidationError);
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
        { productId: 'p1', productName: 'A', unitPriceKopecks: 10_050, quantity: 2 },
        { productId: 'p2', productName: 'B', unitPriceKopecks: 99, quantity: 1 },
      ],
      now,
    });

  it('calculates total in kopecks and starts as pending payment', () => {
    const order = place();
    expect(order.totalKopecks).toBe(20_199);
    expect(order.status).toBe('pending_payment');
  });

  it('can be cancelled while unpaid without a refund', () => {
    const order = place();
    expect(order.requiresRefundOnCancel).toBe(false);
    order.cancel(now);
    expect(order.status).toBe('cancelled');
    expect(order.refundId).toBeNull();
    expect(() => order.cancel(now)).toThrow(ConflictError);
  });

  it('can be cancelled after payment only together with a refund', () => {
    const paid = place();
    paid.markPaid('pay1', now);
    expect(paid.status).toBe('paid');
    expect(() => paid.markPaid('pay2', now)).toThrow(ConflictError);
    expect(paid.requiresRefundOnCancel).toBe(true);
    expect(() => paid.cancel(now)).toThrow(ConflictError);
    paid.cancel(now, { refundId: 'ref1' });
    expect(paid.status).toBe('cancelled');
    expect(paid.refundId).toBe('ref1');
  });

  it('can be delivered only after payment and cannot be cancelled after delivery', () => {
    const order = place();
    expect(() => order.markDelivered(now)).toThrow(ConflictError);
    order.markPaid('pay1', now);
    order.markDelivered(now);
    expect(order.status).toBe('delivered');
    expect(order.deliveredAt).toEqual(now);
    expect(() => order.cancel(now, { refundId: 'ref' })).toThrow(ConflictError);
    expect(() => order.markDelivered(now)).toThrow(ConflictError);
  });

  it('is visible to its owner and to admins only', () => {
    const order = place();
    expect(order.isVisibleTo({ userId: 'u1', role: 'customer' })).toBe(true);
    expect(order.isVisibleTo({ userId: 'u2', role: 'customer' })).toBe(false);
    expect(order.isVisibleTo({ userId: 'admin', role: 'admin' })).toBe(true);
  });

  it('requires at least one line', () => {
    expect(() => Order.place({ id: 'o', customerId: 'u', lines: [], now })).toThrow(ValidationError);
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
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 100, status: 'pending_payment' })).not.toThrow();
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 100, status: 'paid' })).toThrow(ConflictError);
    expect(() => assertOrderPayable({ orderId: 'o', amountKopecks: 100, status: 'cancelled' })).toThrow(ConflictError);
  });
});
