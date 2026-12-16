import { Payment } from './payment';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
  /** Loads the payment and locks it until the surrounding transaction ends. */
  findByIdForUpdate(id: string): Promise<Payment | null>;
  listByOrder(orderId: string): Promise<Payment[]>;
}
