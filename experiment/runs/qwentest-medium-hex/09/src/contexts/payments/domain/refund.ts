import { Currency } from '../../../shared/currency';

export type RefundStatus = 'succeeded' | 'failed';

export interface Refund {
  id: string;
  paymentId: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
  status: RefundStatus;
  createdAt: Date;
}
