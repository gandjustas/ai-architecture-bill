import { ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';

export type PaymentStatus = 'succeeded' | 'failed';

export type PaymentMethod = 'card' | 'paypal';

export interface Payment {
  id: string;
  orderId: string;
  amountKopecks: number;
  currency: Currency;
  method: PaymentMethod;
  /** Charge/transaction id on the provider side, required for refunds. */
  providerReference: string | null;
  status: PaymentStatus;
  createdAt: Date;
}

export interface CardDetails {
  number: string;
  expiry: string;
  cvv: string;
}

export function assertValidCard(card: CardDetails): void {
  if (!/^\d{16}$/.test(card.number)) {
    throw new ValidationError('Card number must contain 16 digits');
  }
  if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(card.expiry)) {
    throw new ValidationError('Card expiry must be in MM/YY format');
  }
  if (!/^\d{3}$/.test(card.cvv)) {
    throw new ValidationError('CVV must contain 3 digits');
  }
}

export function assertValidPayPalAccount(account: string): void {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)) {
    throw new ValidationError('PayPal account must be an email address');
  }
}
