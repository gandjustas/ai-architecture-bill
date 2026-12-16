import { ValidationError } from '../../shared/domain/errors';

export interface CardInput {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder: string;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Реквизиты карты. Живут только в памяти на время платежа и никогда не сохраняются
 * (в БД попадают лишь последние 4 цифры).
 */
export class CardDetails {
  private constructor(
    public readonly number: string,
    public readonly expMonth: number,
    public readonly expYear: number,
    public readonly cvc: string,
    public readonly holder: string,
  ) {}

  static create(input: CardInput, now: Date): CardDetails {
    const number = input.number.replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(number) || !passesLuhn(number)) {
      throw new ValidationError('Некорректный номер карты', 'INVALID_CARD');
    }
    if (!Number.isInteger(input.expMonth) || input.expMonth < 1 || input.expMonth > 12) {
      throw new ValidationError('Некорректный месяц окончания срока действия карты', 'INVALID_CARD');
    }
    if (!Number.isInteger(input.expYear) || input.expYear < 2000 || input.expYear > 2100) {
      throw new ValidationError('Некорректный год окончания срока действия карты', 'INVALID_CARD');
    }
    // Карта действует до конца указанного месяца (UTC).
    const expiresAt = Date.UTC(input.expYear, input.expMonth, 1);
    if (expiresAt <= now.getTime()) {
      throw new ValidationError('Срок действия карты истёк', 'CARD_EXPIRED');
    }
    if (!/^\d{3,4}$/.test(input.cvc)) {
      throw new ValidationError('Некорректный CVC', 'INVALID_CARD');
    }
    const holder = input.holder.trim();
    if (holder.length === 0 || holder.length > 100) {
      throw new ValidationError('Укажите имя владельца карты', 'INVALID_CARD');
    }
    return new CardDetails(number, input.expMonth, input.expYear, input.cvc, holder);
  }

  get last4(): string {
    return this.number.slice(-4);
  }
}
