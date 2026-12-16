import { describe, expect, it } from 'vitest';
import { Product } from '../src/catalog/domain/product';
import { Cart } from '../src/orders/domain/cart';
import { Order } from '../src/orders/domain/order';
import { CardDetails } from '../src/payments/domain/payment';
import { FakePayPalClient } from '../src/payments/infrastructure/paypal/fake-paypal-client';
import { PayPalAdapter } from '../src/payments/infrastructure/paypal/paypal-adapter';
import { DomainError } from '../src/shared/domain/errors';

const now = new Date('2026-01-01T00:00:00Z');

describe('Product', () => {
  it('reserves and releases stock', () => {
    const p = Product.create({ id: 'p', name: 'A', priceKopecks: 100, stock: 3 });
    p.reserve(2);
    expect(p.stock).toBe(1);
    expect(() => p.reserve(2)).toThrow(DomainError);
    p.release(2);
    expect(p.stock).toBe(3);
  });

  it('rejects non-integer kopecks', () => {
    expect(() => Product.create({ id: 'p', name: 'A', priceKopecks: 1.5, stock: 1 })).toThrow(/kopecks/);
  });
});

describe('Cart', () => {
  it('accumulates quantities', () => {
    const cart = new Cart('c');
    cart.add('p', 1);
    cart.add('p', 2);
    expect(cart.lines).toEqual([{ productId: 'p', quantity: 3 }]);
    cart.clear();
    expect(cart.isEmpty).toBe(true);
  });
});

describe('Order', () => {
  const place = () =>
    Order.place({
    deliveryAddress: { region: 'MOSCOW', city: 'Moscow', street: 'Tverskaya 1' },
      id: 'o',
      customerId: 'c',
      lines: [
        { productId: 'a', productName: 'A', unitPriceKopecks: 10000, quantity: 2, currency: 'RUB' },
        { productId: 'b', productName: 'B', unitPriceKopecks: 199, quantity: 1, currency: 'RUB' },
      ],
      now,
    });

  it('computes total in kopecks', () => {
    expect(place().totalKopecks).toBe(20199);
  });

  it('can be cancelled until delivered; paid cancellation requires a refund', () => {
    const unpaid = place();
    expect(unpaid.cancel('changed my mind', now)).toMatchObject({ refundRequired: false });
    expect(() => unpaid.markPaid(now)).toThrow(/cancelled/);

    const paid = place();
    paid.markPaid(now);
    expect(paid.cancel('changed my mind', now)).toMatchObject({ refundRequired: true });
    expect(paid.status).toBe('cancelled');

    const delivered = place();
    expect(() => delivered.markDelivered(now)).toThrow(/paid/);
    delivered.markPaid(now);
    delivered.markDelivered(now);
    expect(() => delivered.cancel('changed my mind', now)).toThrow(/delivered/);
  });

  it('visibility and cancellation follow the role policy', () => {
    const o = place();
    const as = (userId: string, role: any, region: string | null = 'MOSCOW') => ({ userId, role, region });
    expect(o.isVisibleTo(as('c', 'customer'))).toBe(true);
    expect(o.isVisibleTo(as('x', 'customer'))).toBe(false);
    expect(o.isVisibleTo(as('x', 'manager'))).toBe(true);
    expect(o.isVisibleTo(as('x', 'admin'))).toBe(true);
    expect(o.isVisibleTo(as('x', 'support'))).toBe(false);
    expect(o.isCancellableBy(as('c', 'customer'))).toBe(true);
    expect(o.isCancellableBy(as('x', 'support'))).toBe(false);
    expect(o.isCancellableBy(as('x', 'admin'))).toBe(true);
    expect(o.isCancellableBy(as('x', 'manager'))).toBe(true);
    // other region or no region: no access for staff
    expect(o.isVisibleTo(as('x', 'manager', 'SPB'))).toBe(false);
    expect(o.isVisibleTo(as('x', 'admin', null))).toBe(false);
    expect(o.isCancellableBy(as('x', 'admin', 'SPB'))).toBe(false);
  });
});

describe('CardDetails', () => {
  it('validates number with Luhn and expiry', () => {
    expect(CardDetails.create({ number: '4242 4242 4242 4242', expMonth: 1, expYear: 2026, cvc: '123' }, now).last4).toBe('4242');
    expect(() => CardDetails.create({ number: '4242424242424241', expMonth: 1, expYear: 2030, cvc: '123' }, now)).toThrow();
    expect(() => CardDetails.create({ number: '4242424242424242', expMonth: 12, expYear: 2025, cvc: '123' }, now)).toThrow(/expired/);
  });
});

describe('PayPal adapter', () => {
  it('converts kopecks to PayPal decimal amounts and maps declines', async () => {
    const client = new FakePayPalClient();
    const calls: any[] = [];
    const spy = {
      createOrder: (req: any) => (calls.push(req), client.createOrder(req)),
      captureOrder: (id: string) => client.captureOrder(id),
      refundCapture: (id: string, body?: any) => client.refundCapture(id, body),
    };
    const adapter = new PayPalAdapter(spy);
    const checkout = await adapter.createCheckout({ money: { amountKopecks: 100005, currency: 'RUB' }, reference: 'r1' });
    expect(calls[0].purchase_units[0].amount).toEqual({ currency_code: 'RUB', value: '1000.05' });
    expect(await adapter.capture(checkout.providerReference)).toMatchObject({ approved: true });
    expect(await adapter.capture(checkout.providerReference)).toMatchObject({ approved: false });

    const declined = await adapter.createCheckout({ money: { amountKopecks: 7, currency: 'USD' }, reference: 'r2', payerEmail: 'declined@paypal.test' });
    expect(calls[1].purchase_units[0].amount).toEqual({ currency_code: 'USD', value: '0.07' });
    expect(await adapter.capture(declined.providerReference)).toEqual({ approved: false, reason: 'PayPal: INSTRUMENT_DECLINED' });
  });
});
