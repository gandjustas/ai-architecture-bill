import { validation } from '../../shared/domain/errors';

export type PaymentStatus = 'succeeded' | 'failed' | 'refunded';

export interface Payment {
  id: string;
  orderId: string;
  userId: string;
  amountCents: number;
  status: PaymentStatus;
  cardLast4: string;
  gatewayRef: string | null;
  failureReason: string | null;
  createdAt: Date;
}

export interface Card { number: string; expMonth: number; expYear: number; cvc: string }

function luhn(n: string): boolean {
  let sum = 0;
  for (let i = 0; i < n.length; i++) {
    let d = Number(n[n.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

export function parseCard(input: any, now: Date): Card {
  const number = typeof input?.number === 'string' ? input.number.replace(/[\s-]/g, '') : '';
  if (!/^\d{12,19}$/.test(number) || !luhn(number)) throw validation('card number is invalid');
  const expMonth = input?.expMonth, expYear = input?.expYear;
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12 || !Number.isInteger(expYear)) throw validation('card expiry is invalid');
  const year = expYear < 100 ? 2000 + expYear : expYear;
  if (year < now.getUTCFullYear() || (year === now.getUTCFullYear() && expMonth < now.getUTCMonth() + 1)) throw validation('card is expired');
  const cvc = input?.cvc;
  if (typeof cvc !== 'string' || !/^\d{3,4}$/.test(cvc)) throw validation('cvc is invalid');
  return { number, expMonth, expYear: year, cvc };
}
