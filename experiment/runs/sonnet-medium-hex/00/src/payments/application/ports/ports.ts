import { Card, Payment } from '../../domain/Payment';

export interface PaymentRepository {
  insert(payment: Payment): Promise<void>;
  hasSucceededForOrder(orderId: string): Promise<boolean>;
}

/** Платёжный шлюз (внешняя система). В проекте реализован заглушкой. */
export interface CardPaymentGateway {
  charge(req: { amountKopecks: number; card: Card; reference: string }):
    Promise<{ success: true; transactionId: string } | { success: false; reason: string }>;
}

/** Порт к контексту orders (адаптер — в payments/infrastructure). */
export interface PayableOrder { orderId: string; userId: string; amountKopecks: number; payable: boolean; }
export interface OrderPort {
  getOrderForPayment(orderId: string): Promise<PayableOrder>;
}
