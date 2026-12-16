import { Currency } from '../../../shared/domain/money';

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

export function refundedAmount(refunds: Refund[]): number {
  return refunds
    .filter((refund) => refund.status === 'succeeded')
    .reduce((sum, refund) => sum + refund.amountKopecks, 0);
}
