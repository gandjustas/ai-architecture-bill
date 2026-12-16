import { parseCurrency, type Currency } from './Currency';
import { ValidationError } from './errors';

export class CurrencyMismatchError extends ValidationError {
  constructor(left: Currency, right: Currency) {
    super(`Amounts in ${left} and ${right} cannot be combined`, 'CURRENCY_MISMATCH');
  }
}

/**
 * Денежная сумма: целое неотрицательное число минимальных единиц валюты
 * (копейки, центы) и валюта. Никакой арифметики с плавающей точкой
 * и никаких операций над суммами в разных валютах.
 */
export class Money {
  private constructor(
    readonly amountMinor: number,
    readonly currency: Currency,
  ) {}

  static of(amountMinor: number, currency: Currency, field = 'amount'): Money {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
      throw new ValidationError(`${field} must be a non-negative integer number of minor currency units`, 'INVALID_AMOUNT');
    }
    return new Money(amountMinor, parseCurrency(currency, `${field} currency`));
  }

  static zero(currency: Currency): Money {
    return Money.of(0, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amountMinor + other.amountMinor, this.currency);
  }

  /** Разность; результат не может быть отрицательным. */
  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    if (other.amountMinor > this.amountMinor) {
      throw new ValidationError('Result of subtraction must not be negative', 'INVALID_AMOUNT');
    }
    return Money.of(this.amountMinor - other.amountMinor, this.currency);
  }

  /**
   * Доля суммы в процентах (целое 0..100), округлённая до минимальной единицы валюты
   * по правилу «половина — вверх». Считается в целых числах, без плавающей точки.
   */
  percent(percent: number): Money {
    if (!Number.isSafeInteger(percent) || percent < 0 || percent > 100) {
      throw new ValidationError('Percent must be an integer from 0 to 100');
    }
    const scaled = this.amountMinor * percent;
    if (!Number.isSafeInteger(scaled + 50)) throw new ValidationError('Amount is too large', 'INVALID_AMOUNT');
    return Money.of(Math.floor((scaled + 50) / 100), this.currency);
  }

  multiply(factor: number): Money {
    if (!Number.isSafeInteger(factor) || factor < 0) {
      throw new ValidationError('Multiplier must be a non-negative integer');
    }
    return Money.of(this.amountMinor * factor, this.currency);
  }

  isZero(): boolean {
    return this.amountMinor === 0;
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.amountMinor < other.amountMinor;
  }

  isGreaterThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.amountMinor > other.amountMinor;
  }

  equals(other: Money): boolean {
    return this.amountMinor === other.amountMinor && this.currency === other.currency;
  }

  assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) throw new CurrencyMismatchError(this.currency, other.currency);
  }

  toString(): string {
    return `${this.amountMinor} ${this.currency} (minor units)`;
  }
}
