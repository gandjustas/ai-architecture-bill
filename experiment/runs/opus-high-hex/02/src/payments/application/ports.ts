import type { CardDetails } from '../domain/CardDetails';

/*
 * Порты внешних платёжных провайдеров. Они описаны в терминах контекста payments
 * и намеренно разные: карта списывается одним синхронным вызовом, а PayPal работает
 * в два шага с подтверждением покупателем на стороне PayPal. Особенности конкретного
 * API (формат сумм, статусы, коды ошибок) скрыты в адаптерах.
 */

// --- Карточный эквайринг ----------------------------------------------------

export interface ChargeRequest {
  /** Ключ идемпотентности: повтор запроса с тем же ключом не списывает деньги дважды. */
  readonly idempotencyKey: string;
  readonly amountKopecks: number;
  readonly currency: 'RUB';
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
  readonly amountKopecks: number;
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
  readonly amountKopecks: number;
  readonly currency: 'RUB';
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

export type PayPalCaptureResult =
  | { readonly status: 'completed'; readonly captureId: string; readonly payerEmail: string | null }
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
  readonly amountKopecks: number;
  readonly currency: 'RUB';
  readonly noteToPayer: string;
}

// --- Контекст orders --------------------------------------------------------

/** Что контексту payments нужно знать о заказе. Реализуется адаптером к API контекста orders. */
export interface PayableOrder {
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  readonly status: 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
}

export interface OrderGateway {
  /** Блокирует заказ до конца текущей транзакции. */
  lockForPayment(orderId: string): Promise<PayableOrder | null>;
}
