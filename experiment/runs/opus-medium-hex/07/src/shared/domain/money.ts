import { Currency, parseCurrency } from './currency';
import { ValidationError } from './errors';

/** Денежная сумма в простом виде — для контрактов между контекстами и HTTP-ответов. */
export interface MoneyDto {
  /** Сумма в минимальных единицах валюты (копейки, центы). */
  amountMinor: number;
  currency: Currency;
}

export class CurrencyMismatchError extends ValidationError {
  constructor(a: Currency, b: Currency) {
    super(`Нельзя смешивать суммы в разных валютах: ${a} и ${b}`, 'CURRENCY_MISMATCH');
  }
}

/**
 * Денежная сумма: целое неотрицательное число минимальных единиц и валюта.
 * Значение-объект общего ядра. Арифметика между разными валютами запрещена.
 */
export class Money {
  private constructor(
    public readonly amountMinor: number,
    public readonly currency: Currency,
  ) {}

  static of(amountMinor: number, currency: Currency): Money {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
      throw new ValidationError('Сумма должна быть неотрицательным целым числом минимальных единиц валюты', 'INVALID_MONEY');
    }
    return new Money(amountMinor, parseCurrency(currency));
  }

  static zero(currency: Currency): Money {
    return Money.of(0, currency);
  }

  static fromDto(dto: MoneyDto): Money {
    return Money.of(dto.amountMinor, dto.currency);
  }

  toDto(): MoneyDto {
    return { amountMinor: this.amountMinor, currency: this.currency };
  }

  isSameCurrency(other: Money): boolean {
    return this.currency === other.currency;
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amountMinor + other.amountMinor, this.currency);
  }

  /** Разность не может быть отрицательной: деньги в домене неотрицательны. */
  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    if (other.amountMinor > this.amountMinor) {
      throw new ValidationError('Сумма не может стать отрицательной', 'INVALID_MONEY');
    }
    return Money.of(this.amountMinor - other.amountMinor, this.currency);
  }

  multiply(factor: number): Money {
    if (!Number.isSafeInteger(factor) || factor < 0) {
      throw new ValidationError('Множитель должен быть неотрицательным целым числом', 'INVALID_MONEY');
    }
    return Money.of(this.amountMinor * factor, this.currency);
  }

  /** Сравнение имеет смысл только в одной валюте: курсов в домене нет. */
  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.amountMinor < other.amountMinor;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amountMinor === other.amountMinor;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }
}
