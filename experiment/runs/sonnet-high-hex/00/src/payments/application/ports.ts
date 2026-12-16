import { Payment } from '../domain/Payment';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
}

export interface ChargeRequest {
  paymentId: string;
  amountKopecks: number;
  card: { number: string; expMonth: number; expYear: number; cvc: string };
}

export type ChargeResult =
  | { approved: true; transactionId: string }
  | { approved: false; reason: string };

/** Порт платёжного шлюза. В проекте реализован заглушкой (StubCardGateway). */
export interface CardPaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** Порт к заказам: payments не знает, как устроен контекст orders. */
export interface OrderPaymentPort {
  /** Проверяет владельца и состояние заказа, блокирует отмену и возвращает сумму к оплате. */
  beginPayment(orderId: string, payerId: string): Promise<{ amountKopecks: number }>;
}
