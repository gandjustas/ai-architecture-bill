import { AppError, validation } from '../../shared/domain/errors';
import { Currency } from '../../shared/domain/currency';

export type PaymentStatus = 'succeeded' | 'failed' | 'refunded';

export interface Payment {
  id: string;
  orderId: string;
  userId: string;
  amountCents: number;
  currency: Currency;
  /** Region of the order at the time of payment; support staff only see payments of their region. */
  region: string | null;
  status: PaymentStatus;
  method: string;
  /** safe description: card last 4 digits or PayPal payer email */
  detail: string;
  gatewayRef: string | null;
  failureReason: string | null;
  /** Part of amountCents already returned by (partial) refunds; status becomes 'refunded' when it reaches amountCents. */
  refundedCents: number;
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

export interface PayPalAccount { email: string }
export function parsePayPal(input: any): PayPalAccount {
  const e = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254) throw validation('paypal.email is invalid');
  return { email: e };
}

export interface Refund {
  id: string;
  paymentId: string;
  orderId: string;
  amountCents: number;
  currency: Currency;
  method: string;
  gatewayRef: string;
  reason: string;
  createdAt: Date;
}

/** Business rule: smallest order total (in minor units) that may be paid, per currency: 100 RUB, 2 USD, 2 EUR. */
export const MIN_PAYABLE_CENTS: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 };

export function assertPayableAmount(amountCents: number, currency: Currency): void {
  const min = MIN_PAYABLE_CENTS[currency];
  if (amountCents < min) {
    throw new AppError('conflict', `order total is below the minimum payable amount of ${(min / 100).toFixed(2)} ${currency}`, 'amount_below_minimum');
  }
}
