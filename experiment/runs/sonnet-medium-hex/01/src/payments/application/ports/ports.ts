import { Card, Payment, PaymentMethod } from '../../domain/Payment';

export interface PaymentRepository {
  insert(payment: Payment): Promise<void>;
  hasSucceededForOrder(orderId: string): Promise<boolean>;
}

/** Карточный платёжный шлюз (внешняя система, реализован заглушкой). */
export interface CardPaymentGateway {
  charge(req: { amountKopecks: number; card: Card; reference: string }):
    Promise<{ success: true; transactionId: string } | { success: false; reason: string }>;
}

/**
 * Шлюз PayPal. API принципиально другое: двухшаговое — создать PayPal-заказ,
 * затем захватить (capture) средства по его идентификатору.
 */
export interface PayPalGateway {
  createOrder(req: { amountKopecks: number; currency: 'RUB'; reference: string; payerEmail: string }):
    Promise<{ paypalOrderId: string }>;
  captureOrder(paypalOrderId: string):
    Promise<{ status: 'COMPLETED'; captureId: string } | { status: 'DECLINED'; reason: string }>;
}

/** Результат обработки платежа выбранным способом. */
export type ProcessResult =
  | { success: true; transactionId: string; payerRef: string }
  | { success: false; reason: string; payerRef: string };

/** Стратегия способа оплаты: скрывает различия между шлюзами. */
export interface PaymentMethodProcessor {
  readonly method: PaymentMethod;
  /** Валидирует детали, специфичные для способа (ValidationError), и проводит платёж. */
  process(req: { amountKopecks: number; reference: string; details: unknown; now: Date }): Promise<ProcessResult>;
}

/** Порт к контексту orders (адаптер — в payments/infrastructure). */
export interface PayableOrder { orderId: string; userId: string; amountKopecks: number; payable: boolean; }
export interface OrderPort {
  getOrderForPayment(orderId: string): Promise<PayableOrder>;
}
