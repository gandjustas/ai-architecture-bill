import { Payment } from './payment';

/** Repository port for the payments context. Implemented in infrastructure. */
export interface PaymentRepository {
  findByOrderId(orderId: string): Promise<Payment | null>;
  findById(id: string): Promise<Payment | null>;
  findAll(): Promise<Payment[]>;
  save(payment: Payment): Promise<Payment>;
}
