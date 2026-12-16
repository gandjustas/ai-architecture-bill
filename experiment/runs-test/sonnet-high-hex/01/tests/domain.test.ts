import { describe, expect, it } from 'vitest';
import { Product } from '../src/catalog/domain/product';
import { Cart } from '../src/orders/domain/cart';
import { Order } from '../src/orders/domain/order';
import { Card } from '../src/payments/domain/card';
import { DomainError } from '../src/shared/kernel/errors';
import { HmacTokenService } from '../src/users/infrastructure/hmac-token-service';

const NOW = new Date('2026-06-15T12:00:00Z');
const ITEM = { productId: 'p1', productName: 'Pen', unitPriceKopecks: 1999, quantity: 3 };

function expectDomainError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    return;
  }
  throw new Error(`expected DomainError ${code}`);
}

describe('Product (domain)', () => {
  const make = (stock = 5) =>
    Product.create({ id: 'p1', name: 'Pen', priceKopecks: 100, stock, now: NOW });

  it('reserves and releases stock', () => {
    const product = make(5);
    product.reserve(3, NOW);
    expect(product.stock).toBe(2);
    product.release(3, NOW);
    expect(product.stock).toBe(5);
  });

  it('refuses to reserve more than available', () => {
    const product = make(2);
    expectDomainError(() => product.reserve(3, NOW), 'insufficient_stock');
    expect(product.stock).toBe(2);
  });

  it('keeps price as integer kopecks', () => {
    expectDomainError(
      () => Product.create({ id: 'p', name: 'X', priceKopecks: 10.5, stock: 1, now: NOW }),
      'invalid_priceKopecks',
    );
  });
});

describe('Cart (domain)', () => {
  it('merges lines and keeps insertion order', () => {
    const cart = Cart.empty('u1');
    cart.add('a', 1);
    cart.add('b', 2);
    cart.add('a', 4);
    expect(cart.items).toEqual([
      { productId: 'a', quantity: 5 },
      { productId: 'b', quantity: 2 },
    ]);
  });

  it('rejects non-positive and fractional quantities', () => {
    const cart = Cart.empty('u1');
    for (const bad of [0, -1, 1.5, '1', undefined]) {
      expectDomainError(() => cart.add('a', bad), 'invalid_quantity');
    }
  });

  it('cannot change or remove a product that is not in the cart', () => {
    const cart = Cart.empty('u1');
    expectDomainError(() => cart.setQuantity('a', 1), 'cart_item_not_found');
    expectDomainError(() => cart.remove('a'), 'cart_item_not_found');
  });
});

describe('Order (domain)', () => {
  const place = () => Order.place({ id: 'o1', userId: 'u1', items: [ITEM], now: NOW });

  it('starts pending with the total computed from price snapshots', () => {
    const order = place();
    expect(order.status).toBe('pending');
    expect(order.totalKopecks).toBe(5997);
  });

  it('cannot be placed empty', () => {
    expectDomainError(() => Order.place({ id: 'o', userId: 'u', items: [], now: NOW }), 'empty_order');
  });

  it('pending -> paid, and a paid order can be neither paid again nor cancelled', () => {
    const order = place();
    order.markPaid(NOW);
    expect(order.status).toBe('paid');
    expect(order.paidAt).toEqual(NOW);
    expectDomainError(() => order.markPaid(NOW), 'order_already_paid');
    expectDomainError(() => order.cancel(NOW), 'order_already_paid');
  });

  it('pending -> cancelled, and a cancelled order can be neither paid nor cancelled again', () => {
    const order = place();
    order.cancel(NOW);
    expect(order.status).toBe('cancelled');
    expectDomainError(() => order.markPaid(NOW), 'order_cancelled');
    expectDomainError(() => order.cancel(NOW), 'order_already_cancelled');
  });
});

describe('Card (domain)', () => {
  const valid = { number: '4242 4242 4242 4242', expMonth: 6, expYear: 2026, cvc: '123' };

  it('accepts a valid card and exposes only the last four digits', () => {
    expect(Card.create(valid, NOW).last4).toBe('4242');
  });

  it('rejects numbers failing the Luhn check, expired cards and bad cvc', () => {
    expectDomainError(() => Card.create({ ...valid, number: '4242424242424241' }, NOW), 'invalid_card');
    expectDomainError(() => Card.create({ ...valid, expMonth: 5 }, NOW), 'invalid_card');
    expectDomainError(() => Card.create({ ...valid, cvc: '12' }, NOW), 'invalid_card');
  });
});

describe('HmacTokenService', () => {
  const principal = { userId: 'u1', role: 'customer' as const };

  it('round-trips a principal', () => {
    const tokens = new HmacTokenService('secret', { now: () => NOW });
    expect(tokens.verify(tokens.issue(principal))).toEqual(principal);
  });

  it('rejects tokens signed with another secret, expired and malformed tokens', () => {
    const tokens = new HmacTokenService('secret', { now: () => NOW }, 60);
    const foreign = new HmacTokenService('other', { now: () => NOW });
    expect(tokens.verify(foreign.issue(principal))).toBeNull();

    const later = new HmacTokenService('secret', { now: () => new Date(NOW.getTime() + 61_000) });
    expect(later.verify(tokens.issue(principal))).toBeNull();

    expect(tokens.verify('')).toBeNull();
    expect(tokens.verify('a.b.c')).toBeNull();
  });
});
