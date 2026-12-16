import { Payment } from './payment';

/** Repository port for the payments context. Implemented in infrastructure. */
export interface PaymentRepository {
  findByOrderId(orderId: string): Promise<Payment | null>;
  save(payment: Payment): Promise<Payment>;
}
