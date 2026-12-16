import { ValidationError } from '../../shared/domain/errors';

export type CardBrand = 'visa' | 'mastercard' | 'mir' | 'unknown';

export interface CardInput {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder?: string;
}

/**
 * Данные карты. Живут только в памяти на время платежа:
 * в хранилище попадают лишь последние 4 цифры и платёжная система.
 */
export class Card {
  private constructor(
    readonly number: string,
    readonly expMonth: number,
    readonly expYear: number,
    readonly cvc: string,
    readonly holder: string | null,
  ) {}

  static create(input: CardInput, now: Date): Card {
    const number = input.number.replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(number) || !passesLuhn(number)) {
      throw new ValidationError('invalid_card_number', 'Card number is invalid');
    }
    if (!Number.isInteger(input.expMonth) || input.expMonth < 1 || input.expMonth > 12) {
      throw new ValidationError('invalid_card_expiry', 'Card expiry month is invalid');
    }
    const expYear = input.expYear < 100 ? 2000 + input.expYear : input.expYear;
    if (!Number.isInteger(expYear) || expYear > now.getUTCFullYear() + 25) {
      throw new ValidationError('invalid_card_expiry', 'Card expiry year is invalid');
    }
    const currentMonthIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
    if (expYear * 12 + (input.expMonth - 1) < currentMonthIndex) {
      throw new ValidationError('card_expired', 'Card is expired');
    }
    if (!/^\d{3,4}$/.test(input.cvc)) {
      throw new ValidationError('invalid_card_cvc', 'Card CVC is invalid');
    }
    const holder = input.holder?.trim() || null;
    return new Card(number, input.expMonth, expYear, input.cvc, holder);
  }

  get last4(): string {
    return this.number.slice(-4);
  }

  get brand(): CardBrand {
    if (/^220[0-4]/.test(this.number)) return 'mir';
    if (this.number.startsWith('4')) return 'visa';
    if (/^(5[1-5]|2[2-7])/.test(this.number)) return 'mastercard';
    return 'unknown';
  }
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
