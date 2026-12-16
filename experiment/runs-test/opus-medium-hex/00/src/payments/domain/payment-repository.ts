import { Payment } from './payment';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}
