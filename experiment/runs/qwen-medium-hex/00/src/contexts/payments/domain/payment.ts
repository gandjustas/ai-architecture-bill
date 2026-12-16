import { ValidationError } from '../../../shared/domain/errors';

export type PaymentStatus = 'succeeded' | 'failed';

export interface Payment {
  id: string;
  orderId: string;
  amountKopecks: number;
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
