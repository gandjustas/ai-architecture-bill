import { Payment } from './payment';

/** Port: persistence of payments. Implementation lives in infrastructure. */
export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  /** Idempotency guard: an order must never be charged twice. */
  hasSucceededForOrder(orderId: string): Promise<boolean>;
}
