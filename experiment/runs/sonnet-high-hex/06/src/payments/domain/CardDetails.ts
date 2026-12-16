import { ValidationError } from '../../shared/kernel/errors';

export interface CardInput {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

/** Реквизиты карты. Существуют только на время обработки платежа и нигде не сохраняются. */
export class CardDetails {
  readonly method = 'card' as const;

  private constructor(
    readonly number: string,
    readonly expMonth: number,
    readonly expYear: number,
    readonly cvc: string,
  ) {}

  static create(input: CardInput, now: Date): CardDetails {
    const number = input.number.replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(number) || !passesLuhn(number)) throw new ValidationError('card number is invalid');
    if (!Number.isInteger(input.expMonth) || input.expMonth < 1 || input.expMonth > 12) {
      throw new ValidationError('card expiry month is invalid');
    }
    if (!Number.isInteger(input.expYear) || input.expYear < 2000 || input.expYear > 2100) {
      throw new ValidationError('card expiry year is invalid');
    }
    const expired =
      input.expYear < now.getUTCFullYear() ||
      (input.expYear === now.getUTCFullYear() && input.expMonth < now.getUTCMonth() + 1);
    if (expired) throw new ValidationError('card is expired');
    if (!/^\d{3,4}$/.test(input.cvc)) throw new ValidationError('card cvc is invalid');
    return new CardDetails(number, input.expMonth, input.expYear, input.cvc);
  }

  get last4(): string {
    return this.number.slice(-4);
  }

  /** Подпись для хранения и показа: **** 4242 */
  get reference(): string {
    return `**** ${this.last4}`;
  }
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}
