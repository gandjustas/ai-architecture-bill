import { PaymentMethod } from './payment';

export type RefundStatus = 'succeeded' | 'failed';

/** A refund of a successful payment, made through the same provider. */
export interface Refund {
  id: string;
  orderId: string;
  paymentId: string;
  method: PaymentMethod;
  status: RefundStatus;
  amountKopecks: number;
  /** Gateway's external reference for the refund operation. */
  reference: string | null;
  failureReason: string | null;
  createdAt: Date;
}
