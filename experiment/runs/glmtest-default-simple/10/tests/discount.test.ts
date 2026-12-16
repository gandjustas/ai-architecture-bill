import { calcDiscount } from '../src/discount';

describe('calcDiscount', () => {
  test('automatic 10% only for RUB orders above 5000 RUB', () => {
    expect(calcDiscount(500000, 'RUB')).toBe(0);
    expect(calcDiscount(500001, 'RUB')).toBe(50000);
    expect(calcDiscount(1234567, 'RUB')).toBe(123456);
    // для USD/EUR автоматической скидки нет
    expect(calcDiscount(10000000, 'USD')).toBe(0);
    expect(calcDiscount(10000000, 'EUR')).toBe(0);
  });

  test('SALE20 gives 20% in any currency', () => {
    expect(calcDiscount(100000, 'RUB', 'SALE20')).toBe(20000);
    expect(calcDiscount(1000, 'USD', 'SALE20')).toBe(200);
    expect(calcDiscount(999999, 'EUR', 'SALE20')).toBe(199999);
  });

  test('discounts do not stack, the bigger one applies', () => {
    expect(calcDiscount(600000, 'RUB', 'SALE20')).toBe(120000);
    expect(calcDiscount(600000, 'RUB')).toBe(60000);
    expect(calcDiscount(100000, 'RUB', 'SALE20')).toBe(20000);
    expect(calcDiscount(100000, 'USD')).toBe(0);
  });

  test('discount never exceeds 50% of the subtotal', () => {
    for (let subtotal = 1; subtotal <= 2000000; subtotal += 7) {
      const discount = calcDiscount(subtotal, 'RUB', 'SALE20');
      expect(discount).toBeLessThanOrEqual(Math.floor(subtotal / 2));
    }
  });
});
