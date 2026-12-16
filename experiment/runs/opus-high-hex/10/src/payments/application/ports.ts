import type { Currency } from '../../shared/domain/Currency';
import type { CardDetails } from '../domain/CardDetails';

/*
 * Порты внешних платёжных провайдеров. Они описаны в терминах контекста payments
 * и намеренно разные: карта списывается одним синхронным вызовом, а PayPal работает
 * в два шага с подтверждением покупателем на стороне PayPal. Особенности конкретного
 * API (формат сумм, статусы, коды ошибок) скрыты в адаптерах.
 *
 * Суммы — в минимальных единицах валюты (копейки, центы), валюта всегда передаётся явно:
 * платёж и возврат проходят в валюте заказа.
 */

// --- Карточный эквайринг ----------------------------------------------------

export interface ChargeRequest {
  /** Ключ идемпотентности: повтор запроса с тем же ключом не списывает деньги дважды. */
  readonly idempotencyKey: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly card: CardDetails;
  readonly description: string;
}

export type ChargeResult =
  | { readonly status: 'succeeded'; readonly transactionId: string }
  | { readonly status: 'declined'; readonly reason: string };

export interface CardRefundRequest {
  readonly idempotencyKey: string;
  /** Идентификатор исходного списания. */
  readonly transactionId: string;
  readonly amountMinor: number;
  /** Валюта возврата — валюта исходного списания. */
  readonly currency: Currency;
  /** Причина возврата (причина отмены заказа) — попадает в выписку эквайера. */
  readonly reason: string;
}

/** Результат возврата у провайдера (общий для всех провайдеров). */
export type RefundResult =
  | { readonly status: 'succeeded'; readonly refundId: string }
  | { readonly status: 'failed'; readonly reason: string };

export interface CardPaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: CardRefundRequest): Promise<RefundResult>;
}

// --- PayPal -----------------------------------------------------------------

export interface PayPalCheckoutRequest {
  /** Наш идентификатор платежа: передаётся в PayPal как ссылка и ключ идемпотентности. */
  readonly paymentId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly description: string;
  /** Куда PayPal вернёт покупателя после подтверждения / отказа. */
  readonly returnUrl: string;
  readonly cancelUrl: string;
}

export interface PayPalCheckout {
  readonly checkoutId: string;
  /** Страница PayPal, на которую нужно отправить покупателя. */
  readonly approvalUrl: string;
}

/** Успешный capture сообщает, сколько и в какой валюте фактически списано. */
export type PayPalCaptureResult =
  | {
      readonly status: 'completed';
      readonly captureId: string;
      readonly payerEmail: string | null;
      readonly amountMinor: number;
      readonly currency: Currency;
    }
  | { readonly status: 'not_approved' }
  | { readonly status: 'declined'; readonly reason: string };

export interface PayPalGateway {
  createCheckout(request: PayPalCheckoutRequest): Promise<PayPalCheckout>;
  /** Списывает подтверждённый покупателем checkout. */
  capture(checkoutId: string, idempotencyKey: string): Promise<PayPalCaptureResult>;
  /** Возвращает деньги по ранее выполненному capture. */
  refund(request: PayPalRefundRequest): Promise<RefundResult>;
}

export interface PayPalRefundRequest {
  readonly idempotencyKey: string;
  readonly captureId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  /** Причина возврата (причина отмены заказа); адаптер передаёт её покупателю как note_to_payer. */
  readonly reason: string;
}

// --- Контекст orders --------------------------------------------------------

/** Что контексту payments нужно знать о заказе. Реализуется адаптером к API контекста orders. */
export interface PayableOrder {
  readonly orderId: string;
  readonly customerId: string;
  /** Регион доставки заказа (null — у заказа нет адреса); копируется в платёж для регионального доступа. */
  readonly deliveryRegion: string | null;
  /** Сумма заказа. */
  readonly amountMinor: number;
  /** Уже оплачено успешными платежами. */
  readonly paidMinor: number;
  /** Осталось оплатить: верхняя граница суммы нового платежа (переплата запрещена). */
  readonly outstandingMinor: number;
  /** Валюта заказа — в ней проходит и платёж, и возврат. */
  readonly currency: Currency;
  readonly status: 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
  /** Минимальная сумма для оплаты; правило принадлежит контексту orders, payments лишь соблюдает его. */
  readonly minimumAmountMinor: number;
  readonly meetsMinimumAmount: boolean;
}

export interface OrderGateway {
  /** Блокирует заказ до конца текущей транзакции. */
  lockForPayment(orderId: string): Promise<PayableOrder | null>;
}
