import { Currency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { Payment } from '../domain/Payment';
import { Refund } from '../domain/Refund';
import { PaymentInstrument, PaymentMethod } from '../domain/PaymentInstrument';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
  /** Платежи по фильтру (новые первыми); условия объединяются через И. Пустой фильтр - все платежи. */
  list(filter: { customerId?: string; orderId?: string; region?: Region }): Promise<Payment[]>;
  /**
   * Все успешные платежи по заказу, по которым ещё есть что возвращать (статус SUCCEEDED, не REFUNDED), старые первыми.
   * Заказ может быть оплачен частями, а возвраты - частичными.
   */
  findSucceededByOrderId(orderId: string): Promise<Payment[]>;
}

export interface RefundRepository {
  save(refund: Refund): Promise<void>;
}

export interface ProcessRefundRequest {
  refundId: string;
  paymentId: string;
  /** Идентификатор успешного списания у провайдера (то, что вернул process()). */
  transactionId: string;
  amountKopecks: number;
  /** Валюта исходного платежа. */
  currency: Currency;
  /** Причина возврата (причина отмены заказа): передаётся провайдеру, если он это поддерживает. */
  reason: string;
}

export type RefundResult =
  | { succeeded: true; providerRefundId: string }
  | { succeeded: false; reason: string };

export interface ProcessPaymentRequest {
  paymentId: string;
  /** Сумма в минимальных единицах валюты currency. */
  amountKopecks: number;
  currency: Currency;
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
  /** Возврат денег по ранее проведённому платежу - тем же провайдером. */
  refund(request: ProcessRefundRequest): Promise<RefundResult>;
}

/** Порт к заказам: payments не знает, как устроен контекст orders. */
export interface OrderPaymentPort {
  /**
   * Проверяет владельца и состояние заказа, резервирует сумму под платёж (блокирует отмену) и возвращает сумму
   * этого платежа. amountKopecks не задана - платится весь остаток заказа; больше остатка нельзя (переплата).
   */
  beginPayment(
    orderId: string,
    payerId: string,
    amountKopecks?: number,
  ): Promise<{ amountKopecks: number; currency: Currency; region: Region }>;
}
