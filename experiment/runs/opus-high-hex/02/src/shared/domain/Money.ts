import { ValidationError } from './errors';

/**
 * Денежная сумма в копейках (рубли). Только целые неотрицательные значения,
 * никакой арифметики с плавающей точкой.
 */
export class Money {
  private constructor(readonly kopecks: number) {}

  static ofKopecks(kopecks: number, field = 'amount'): Money {
    if (!Number.isSafeInteger(kopecks) || kopecks < 0) {
      throw new ValidationError(`${field} must be a non-negative integer number of kopecks`, 'INVALID_AMOUNT');
    }
    return new Money(kopecks);
  }

  static zero(): Money {
    return new Money(0);
  }

  add(other: Money): Money {
    return Money.ofKopecks(this.kopecks + other.kopecks);
  }

  multiply(factor: number): Money {
    if (!Number.isSafeInteger(factor) || factor < 0) {
      throw new ValidationError('Multiplier must be a non-negative integer');
    }
    return Money.ofKopecks(this.kopecks * factor);
  }

  isZero(): boolean {
    return this.kopecks === 0;
  }

  equals(other: Money): boolean {
    return this.kopecks === other.kopecks;
  }
}
