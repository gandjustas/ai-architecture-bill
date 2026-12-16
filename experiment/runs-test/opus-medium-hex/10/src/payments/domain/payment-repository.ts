import { Payment } from './payment';
import { Refund } from './refund';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
  /** Loads the payment and locks it until the surrounding transaction ends. */
  findByIdForUpdate(id: string): Promise<Payment | null>;
  listByOrder(orderId: string): Promise<Payment[]>;
  listByOrders(orderIds: string[]): Promise<Payment[]>;
}

export interface RefundRepository {
  save(refund: Refund): Promise<void>;
  listByOrder(orderId: string): Promise<Refund[]>;
}
