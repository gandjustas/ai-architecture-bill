import { Refund } from '../../domain/refund';

export interface RefundRepository {
  add(refund: Refund): Promise<void>;
  listByPayment(paymentId: string): Promise<Refund[]>;
}
