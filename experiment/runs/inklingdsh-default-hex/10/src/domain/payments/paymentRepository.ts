import { Payment } from './payment';

/** Repository port for the payments context. Implemented in infrastructure. */
export interface PaymentRepository {
  /** All payments for the order, oldest first. May be empty. */
  findByOrderId(orderId: string): Promise<Payment[]>;
  findById(id: string): Promise<Payment | null>;
  findAll(): Promise<Payment[]>;
  save(payment: Payment): Promise<Payment>;
}
