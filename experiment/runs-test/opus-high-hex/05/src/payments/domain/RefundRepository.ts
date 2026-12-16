import type { Refund } from './Refund';

export interface RefundRepository {
  add(refund: Refund): Promise<void>;
  listByPayment(paymentId: string): Promise<Refund[]>;
}
