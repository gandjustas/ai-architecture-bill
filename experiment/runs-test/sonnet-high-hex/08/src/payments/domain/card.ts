import { validationError } from '../../shared/kernel/errors';

export interface CardInput {
  readonly number: unknown;
  readonly expMonth: unknown;
  readonly expYear: unknown;
  readonly cvc: unknown;
}

function luhnValid(digits: string): boolean {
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

/** Validated card details. The full number lives only in memory, never in storage. */
export class Card {
  private constructor(
    readonly number: string,
    readonly expMonth: number,
    readonly expYear: number,
    readonly cvc: string,
  ) {}

  static create(input: CardInput, now: Date): Card {
    if (typeof input !== 'object' || input === null) {
      throw validationError('invalid_card', 'card details are required');
    }
    const rawNumber = typeof input.number === 'string' ? input.number.replace(/[\s-]/g, '') : '';
    if (!/^\d{12,19}$/.test(rawNumber) || !luhnValid(rawNumber)) {
      throw validationError('invalid_card', 'card number is invalid');
    }
    const { expMonth, expYear } = input;
    if (
      typeof expMonth !== 'number' ||
      !Number.isInteger(expMonth) ||
      expMonth < 1 ||
      expMonth > 12 ||
      typeof expYear !== 'number' ||
      !Number.isInteger(expYear) ||
      expYear < 2000 ||
      expYear > 2200
    ) {
      throw validationError('invalid_card', 'card expiry is invalid');
    }
    const currentYear = now.getUTCFullYear();
    const currentMonth = now.getUTCMonth() + 1;
    if (expYear < currentYear || (expYear === currentYear && expMonth < currentMonth)) {
      throw validationError('invalid_card', 'card has expired');
    }
    if (typeof input.cvc !== 'string' || !/^\d{3,4}$/.test(input.cvc)) {
      throw validationError('invalid_card', 'card cvc is invalid');
    }
    return new Card(rawNumber, expMonth, expYear, input.cvc);
  }

  get last4(): string {
    return this.number.slice(-4);
  }
}
