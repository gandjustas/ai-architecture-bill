import { ValidationError } from '../../../shared/errors';

export type PaymentStatus = 'succeeded' | 'failed';

export interface Payment {
  id: string;
  orderId: string;
  status: PaymentStatus;
  amountKopecks: number;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export function validateCardNumber(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('card number is required');
  }
  const digits = raw.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) {
    throw new ValidationError('card number must contain 12-19 digits');
  }
  if (!luhnValid(digits)) {
    throw new ValidationError('card number is invalid');
  }
  return digits;
}
