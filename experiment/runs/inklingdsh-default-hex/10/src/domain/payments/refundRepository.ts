import { Refund } from './refund';

/** Repository port for refunds. Implemented in infrastructure (payments context). */
export interface RefundRepository {
  findById(id: string): Promise<Refund | null>;
  findByPaymentId(paymentId: string): Promise<Refund[]>;
  findByOrderId(orderId: string): Promise<Refund[]>;
  save(refund: Refund): Promise<Refund>;
}
