import { Payment } from '../domain/Payment';
import { PaymentInstrument, PaymentMethod } from '../domain/PaymentInstrument';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
}

export interface ProcessPaymentRequest {
  paymentId: string;
  amountKopecks: number;
  instrument: PaymentInstrument;
}

export type ChargeResult =
  | { approved: true; transactionId: string }
  | { approved: false; reason: string };

/**
 * Единый порт способа оплаты. Каждый способ (карта, PayPal) - свой адаптер, который сам
 * переводит запрос в формат внешнего API (у карточного шлюза и PayPal они совсем разные).
 * Новый способ оплаты = новый адаптер + регистрация в composition root; use case не меняется.
 */
export interface PaymentProcessor {
  readonly method: PaymentMethod;
  /** Возвращает отказ как результат; неожиданные сбои шлюза можно бросать исключением. */
  process(request: ProcessPaymentRequest): Promise<ChargeResult>;
}

/** Порт к заказам: payments не знает, как устроен контекст orders. */
export interface OrderPaymentPort {
  /** Проверяет владельца и состояние заказа, блокирует отмену и возвращает сумму к оплате. */
  beginPayment(orderId: string, payerId: string): Promise<{ amountKopecks: number }>;
}
