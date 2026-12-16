import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';
import type { Card } from '../domain/Card';
import type { PayableOrder } from '../domain/Payment';

// ---------- Возврат денег: умеет каждый провайдер ----------

export interface RefundRequest {
  /** Идентификатор исходного списания у провайдера. */
  readonly transactionId: string;
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly reason: string;
  readonly idempotencyKey: string;
}

export type RefundResult = { approved: true; refundId: string } | { approved: false; reason: string };

export interface RefundGateway {
  refund(request: RefundRequest): Promise<RefundResult>;
}

// ---------- Карточный шлюз: синхронное списание ----------

export interface ChargeRequest {
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly card: Card;
  readonly description: string;
  /** Повтор запроса с тем же ключом не должен приводить к двойному списанию. */
  readonly idempotencyKey: string;
}

export type ChargeResult = { approved: true; transactionId: string } | { approved: false; reason: string };

/** Порт карточного платёжного шлюза (эквайринга). */
export interface PaymentGateway extends RefundGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

// ---------- PayPal: двухшаговый сценарий с подтверждением покупателем ----------

export interface CheckoutRequest {
  readonly amountKopecks: number;
  readonly currency: Currency;
  /** Наш идентификатор заказа — провайдер вернёт его в ответах. */
  readonly reference: string;
  readonly description: string;
  readonly idempotencyKey: string;
  readonly returnUrl?: string;
  readonly cancelUrl?: string;
}

export interface Checkout {
  /** Идентификатор платежа у провайдера. */
  readonly providerReference: string;
  /** Страница провайдера, где покупатель подтверждает оплату. */
  readonly approvalUrl: string;
}

export type CaptureResult =
  | { status: 'completed'; transactionId: string; amountKopecks: number; currency: Currency }
  | { status: 'declined'; reason: string }
  | { status: 'not_approved' };

/**
 * Порт кошелька с подтверждением на стороне провайдера (PayPal).
 * Описан в терминах контекста payments, а не в терминах API PayPal.
 */
export interface WalletGateway extends RefundGateway {
  createCheckout(request: CheckoutRequest): Promise<Checkout>;
  capture(providerReference: string, idempotencyKey: string): Promise<CaptureResult>;
}

// ---------- Контекст orders ----------

/** Исходящий порт контекста payments к контексту orders. */
export interface OrdersPort {
  /**
   * Блокирует заказ до конца текущей транзакции. null — заказа нет
   * или он не принадлежит плательщику.
   */
  lockOrderForPayment(orderId: string, payer: Actor): Promise<PayableOrder | null>;
  /** Зачитывает успешный платёж в оплату заказа (в той же транзакции, под той же блокировкой). */
  recordPayment(orderId: string, paymentId: string, amountKopecks: number): Promise<void>;
}
