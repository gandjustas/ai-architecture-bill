export type RefundStatus = 'succeeded' | 'failed';

export interface Refund {
  id: string;
  paymentId: string;
  amountKopecks: number;
  status: RefundStatus;
  createdAt: Date;
}
