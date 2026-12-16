import { InvalidCardError } from './errors';

export type CardBrand = 'visa' | 'mastercard' | 'mir' | 'unknown';

export interface CardInput {
  readonly number: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly cvc: string;
  readonly holderName?: string;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function detectBrand(digits: string): CardBrand {
  const prefix4 = Number(digits.slice(0, 4));
  const prefix2 = Number(digits.slice(0, 2));
  if (prefix4 >= 2200 && prefix4 <= 2204) return 'mir';
  if (digits.startsWith('4')) return 'visa';
  if ((prefix2 >= 51 && prefix2 <= 55) || (prefix4 >= 2221 && prefix4 <= 2720)) return 'mastercard';
  return 'unknown';
}

/**
 * Реквизиты карты. Живут только в памяти на время платежа: в хранилище
 * попадают лишь бренд и последние 4 цифры. При сериализации номер скрывается.
 */
export class CardDetails {
  private constructor(
    readonly number: string,
    readonly expMonth: number,
    readonly expYear: number,
    readonly cvc: string,
    readonly holderName: string | null,
  ) {}

  static create(input: CardInput, now: Date): CardDetails {
    const number = input.number.replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(number) || !passesLuhn(number)) {
      throw new InvalidCardError('Card number is invalid');
    }
    if (!Number.isInteger(input.expMonth) || input.expMonth < 1 || input.expMonth > 12) {
      throw new InvalidCardError('Card expiry month is invalid');
    }
    if (!Number.isInteger(input.expYear) || input.expYear < 2000 || input.expYear > 2100) {
      throw new InvalidCardError('Card expiry year is invalid');
    }
    // Карта действует до конца месяца окончания срока.
    const firstDayAfterExpiry = Date.UTC(input.expYear, input.expMonth, 1);
    if (now.getTime() >= firstDayAfterExpiry) {
      throw new InvalidCardError('Card has expired', 'CARD_EXPIRED');
    }
    if (!/^\d{3,4}$/.test(input.cvc)) {
      throw new InvalidCardError('Card security code is invalid');
    }
    const holderName = input.holderName?.trim() || null;
    if (holderName !== null && holderName.length > 100) {
      throw new InvalidCardError('Card holder name is too long');
    }
    return new CardDetails(number, input.expMonth, input.expYear, input.cvc, holderName);
  }

  get last4(): string {
    return this.number.slice(-4);
  }

  get brand(): CardBrand {
    return detectBrand(this.number);
  }

  toJSON(): { brand: CardBrand; last4: string } {
    return { brand: this.brand, last4: this.last4 };
  }
}
