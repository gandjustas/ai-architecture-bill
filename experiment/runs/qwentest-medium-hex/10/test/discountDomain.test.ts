import { describe, expect, it } from 'vitest';
import {
  calculateDiscount,
  discountPercent,
  parsePromoCode,
} from '../src/contexts/orders/domain/discount';
import { ValidationError } from '../src/shared/errors';

describe('discount calculation (pure domain)', () => {
  it('gives 10% only strictly above 5000 RUB', () => {
    expect(calculateDiscount(499999, 'RUB', null)).toBe(0);
    expect(calculateDiscount(500000, 'RUB', null)).toBe(0);
    expect(calculateDiscount(500001, 'RUB', null)).toBe(50000);
    expect(calculateDiscount(600000, 'RUB', null)).toBe(60000);
  });

  it('gives 20% with SALE20 regardless of total', () => {
    expect(calculateDiscount(100000, 'RUB', 'SALE20')).toBe(20000);
    expect(calculateDiscount(1, 'RUB', 'SALE20')).toBe(0);
  });

  it('applies the bigger discount, never the sum', () => {
    expect(discountPercent(600000, 'RUB', 'SALE20')).toBe(20);
    expect(calculateDiscount(600000, 'RUB', 'SALE20')).toBe(120000);
  });

  it('large-order discount is defined in RUB; promo works in any currency', () => {
    expect(calculateDiscount(600000, 'USD', null)).toBe(0);
    expect(calculateDiscount(600000, 'EUR', null)).toBe(0);
    expect(calculateDiscount(600000, 'USD', 'SALE20')).toBe(120000);
    expect(calculateDiscount(600000, 'EUR', 'SALE20')).toBe(120000);
  });

  it('rounds the discount down to whole kopecks', () => {
    expect(calculateDiscount(500005, 'RUB', null)).toBe(50000);
    expect(calculateDiscount(10001, 'RUB', 'SALE20')).toBe(2000);
  });

  it('never exceeds 50% of the base total', () => {
    for (const total of [0, 1, 99, 10000, 100001, 500000, 500001, 999999, 12345678]) {
      for (const promo of [null, 'SALE20']) {
        const discount = calculateDiscount(total, 'RUB', promo);
        expect(discount).toBeLessThanOrEqual(Math.floor(total / 2));
        expect(discount).toBeGreaterThanOrEqual(0);
      }
    }
    expect(discountPercent(600000, 'RUB', 'SALE20')).toBeLessThanOrEqual(50);
  });
});

describe('promo code parsing (pure domain)', () => {
  it('treats missing or blank input as no promo', () => {
    expect(parsePromoCode(undefined)).toBeNull();
    expect(parsePromoCode(null)).toBeNull();
    expect(parsePromoCode('')).toBeNull();
    expect(parsePromoCode('   ')).toBeNull();
  });

  it('accepts SALE20 with surrounding whitespace', () => {
    expect(parsePromoCode('SALE20')).toBe('SALE20');
    expect(parsePromoCode('  SALE20  ')).toBe('SALE20');
  });

  it('rejects unknown codes and non-strings', () => {
    expect(() => parsePromoCode('NOPE')).toThrow(ValidationError);
    expect(() => parsePromoCode('sale20')).toThrow(ValidationError);
    expect(() => parsePromoCode(42)).toThrow(ValidationError);
  });
});
