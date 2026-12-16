import { ValidationError } from './errors';

/**
 * Денежная сумма в копейках (целое неотрицательное число).
 * Значение-объект общего ядра: используется каталогом, заказами и платежами.
 */
export class Money {
  private constructor(public readonly kopecks: number) {}

  static ofKopecks(kopecks: number): Money {
    if (!Number.isSafeInteger(kopecks) || kopecks < 0) {
      throw new ValidationError('Сумма должна быть неотрицательным целым числом копеек', 'INVALID_MONEY');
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
      throw new ValidationError('Множитель должен быть неотрицательным целым числом', 'INVALID_MONEY');
    }
    return Money.ofKopecks(this.kopecks * factor);
  }

  equals(other: Money): boolean {
    return this.kopecks === other.kopecks;
  }
}
