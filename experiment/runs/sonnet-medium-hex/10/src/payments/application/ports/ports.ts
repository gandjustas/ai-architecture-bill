import { Currency } from '../../../shared/domain/currency';
import { Card, Payment, PaymentMethod } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';

export interface PaymentRepository {
  insert(payment: Payment): Promise<void>;
  /** Блокировка заказа до конца транзакции (сериализация платежей по заказу). */
  lockOrder(orderId: string): Promise<void>;
  /** Сумма успешных платежей по заказу. */
  sumSucceededForOrder(orderId: string): Promise<number>;
  findSucceededByOrder(orderId: string): Promise<Payment[]>;
  findAll(): Promise<Payment[]>;
  findByUser(userId: string): Promise<Payment[]>;
  /** Платежи по заказам региона плюс собственные платежи пользователя. */
  findForSupport(userId: string, region: string): Promise<Payment[]>;
  insertRefund(refund: Refund): Promise<void>;
  /** Сколько уже успешно возвращено по каждому платежу заказа (paymentId -> сумма). */
  sumSucceededRefundsByPayment(orderId: string): Promise<Map<string, number>>;
}

/** Карточный платёжный шлюз (внешняя система, реализован заглушкой). */
export interface CardPaymentGateway {
  charge(req: { amountKopecks: number; currency: Currency; card: Card; reference: string }):
    Promise<{ success: true; transactionId: string } | { success: false; reason: string }>;
  /** Возврат по идентификатору исходной транзакции. */
  refund(req: { transactionId: string; amountKopecks: number; currency: Currency }):
    Promise<{ success: true; refundTransactionId: string } | { success: false; reason: string }>;
}

/**
 * Шлюз PayPal. API принципиально другое: двухшаговое — создать PayPal-заказ,
 * затем захватить (capture) средства по его идентификатору.
 */
export interface PayPalGateway {
  createOrder(req: { amountKopecks: number; currency: Currency; reference: string; payerEmail: string }):
    Promise<{ paypalOrderId: string }>;
  captureOrder(paypalOrderId: string):
    Promise<{ status: 'COMPLETED'; captureId: string } | { status: 'DECLINED'; reason: string }>;
  /** Возврат захваченного платежа (в PayPal - refund по captureId). */
  refundCapture(captureId: string, amountKopecks: number, currency: Currency):
    Promise<{ status: 'COMPLETED'; refundId: string } | { status: 'FAILED'; reason: string }>;
}

/** Результат обработки платежа выбранным способом. */
export type ProcessResult =
  | { success: true; transactionId: string; payerRef: string }
  | { success: false; reason: string; payerRef: string };

/** Стратегия способа оплаты: скрывает различия между шлюзами. */
export interface PaymentMethodProcessor {
  readonly method: PaymentMethod;
  /** Валидирует детали, специфичные для способа (ValidationError), и проводит платёж. */
  process(req: { amountKopecks: number; currency: Currency; reference: string; details: unknown; now: Date }): Promise<ProcessResult>;
  /** Возврат средств по ранее успешной транзакции этого способа. */
  refund(req: { transactionId: string; amountKopecks: number; currency: Currency }): Promise<RefundResult>;
}
export type RefundResult =
  | { success: true; transactionId: string }
  | { success: false; reason: string };

/** Порт к контексту orders (адаптер — в payments/infrastructure). */
export interface PayableOrder { orderId: string; userId: string; amountKopecks: number; currency: Currency; region: string; payable: boolean; }
export interface OrderPort {
  getOrderForPayment(orderId: string): Promise<PayableOrder>;
}
