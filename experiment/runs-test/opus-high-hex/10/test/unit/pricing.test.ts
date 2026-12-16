import { TEST_ADDRESS } from '../fakes';
import { describe, expect, it } from 'vitest';
import { Order } from '../../src/orders/domain/Order';
import { calculateDiscount, DISCOUNT_RULES, parsePromoCode } from '../../src/orders/domain/pricing';
import { ValidationError } from '../../src/shared/domain/errors';

const now = new Date('2026-06-01T12:00:00Z');

describe('discount policy', () => {
  it('gives no discount up to 5000 RUB and 10% above it', () => {
    expect(calculateDiscount(500_000, 'RUB', null)).toBeNull();
    expect(calculateDiscount(500_001, 'RUB', null)).toEqual({ kind: 'large_order', percent: 10, amountKopecks: 50_000, promoCode: null });
    expect(calculateDiscount(1_234_567, 'RUB', null)?.amountKopecks).toBe(123_457); // 123 456,7 → округление
  });

  it('uses the 100 USD / 100 EUR equivalent for the large-order threshold', () => {
    expect(calculateDiscount(10_000, 'USD', null)).toBeNull();
    expect(calculateDiscount(10_001, 'USD', null)?.percent).toBe(10);
    expect(calculateDiscount(10_000, 'EUR', null)).toBeNull();
    expect(calculateDiscount(12_000, 'EUR', null)?.amountKopecks).toBe(1_200);
    // 5000 центов — это не 5000 рублей.
    expect(calculateDiscount(500_001, 'USD', null)?.percent).toBe(10);
    expect(calculateDiscount(9_999, 'USD', null)).toBeNull();
  });

  it('gives 20% for promo code SALE20', () => {
    expect(calculateDiscount(10_000, 'RUB', 'SALE20')).toEqual({ kind: 'promo_code', percent: 20, amountKopecks: 2_000, promoCode: 'SALE20' });
  });

  it('does not stack discounts: the bigger one applies', () => {
    expect(calculateDiscount(1_000_000, 'RUB', 'SALE20')).toEqual({
      kind: 'promo_code',
      percent: 20,
      amountKopecks: 200_000,
      promoCode: 'SALE20',
    });
    const rules = { ...DISCOUNT_RULES, promoCodes: { SMALL5: 5 } };
    expect(calculateDiscount(1_000_000, 'RUB', 'SMALL5', rules)).toMatchObject({ kind: 'large_order', amountKopecks: 100_000 });
  });

  it('never exceeds 50% of the order amount', () => {
    const rules = { ...DISCOUNT_RULES, promoCodes: { HUGE70: 70 } };
    expect(calculateDiscount(10_001, 'RUB', 'HUGE70', rules)).toEqual({
      kind: 'promo_code',
      percent: 70,
      amountKopecks: 5_000, // ⌊10 001 / 2⌋
      promoCode: 'HUGE70',
    });
  });

  it('normalizes promo codes and rejects unknown ones', () => {
    expect(parsePromoCode(' sale20 ')).toBe('SALE20');
    expect(parsePromoCode(undefined)).toBeNull();
    expect(parsePromoCode('  ')).toBeNull();
    expect(() => parsePromoCode('SALE30')).toThrow(ValidationError);
    expect(() => parsePromoCode('constructor')).toThrow(ValidationError);
  });
});

describe('order total', () => {
  const line = (unitPriceKopecks: number, quantity: number, currency: 'RUB' | 'USD' = 'RUB') => ({
    productId: `p${unitPriceKopecks}`,
    productName: 'Товар',
    unitPriceKopecks,
    currency,
    quantity,
  });

  it('is the line sum minus the discount', () => {
    const order = Order.place({ id: 'o1', customerId: 'u1', lines: [line(300_000, 2)], deliveryAddress: TEST_ADDRESS, now });
    expect(order.subtotalKopecks).toBe(600_000);
    expect(order.discountKopecks).toBe(60_000);
    expect(order.totalKopecks).toBe(540_000);

    const promo = Order.place({ id: 'o2', customerId: 'u1', lines: [line(5_500, 2)], promoCode: 'sale20', deliveryAddress: TEST_ADDRESS, now });
    expect(promo.discount).toEqual({ kind: 'promo_code', percent: 20, amountKopecks: 2_200, promoCode: 'SALE20' });
    expect(promo.totalKopecks).toBe(8_800);

    const plain = Order.place({ id: 'o3', customerId: 'u1', lines: [line(1_999, 3, 'USD')], deliveryAddress: TEST_ADDRESS, now });
    expect(plain.discount).toBeNull();
    expect(plain.totalKopecks).toBe(plain.subtotalKopecks);
  });

  it('requires a full refund of the discounted total on cancellation', () => {
    const order = Order.place({ id: 'o1', customerId: 'u1', lines: [line(300_000, 2)], deliveryAddress: TEST_ADDRESS, now });
    order.recordPayment('pay1', 540_000, now);
    expect(() =>
      order.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'r', paymentId: 'pay1', amountKopecks: 600_000, currency: 'RUB' }] }),
    ).toThrow(expect.objectContaining({ code: 'refund_mismatch' }));
    order.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'r', paymentId: 'pay1', amountKopecks: 540_000, currency: 'RUB' }] });
    expect(order.status).toBe('cancelled');
  });
});
