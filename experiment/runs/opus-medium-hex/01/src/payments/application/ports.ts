import { Money } from '../../shared/domain/money';
import { CardDetails } from '../domain/card';
import { Payment } from '../domain/payment';

export interface PaymentRepository {
  findById(id: string, options?: { forUpdate?: boolean }): Promise<Payment | null>;
  /** Вставляет новый платёж или обновляет статус существующего. */
  save(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}

// --- Карточный шлюз: синхронное списание за один вызов ---------------------

export interface CardChargeRequest {
  amount: Money;
  card: CardDetails;
  /** Ключ идемпотентности для провайдера. */
  idempotencyKey: string;
  description: string;
}

export type CardChargeResult =
  | { approved: true; transactionId: string }
  | { approved: false; reason: string };

/** Исходящий порт к карточному платёжному шлюзу. */
export interface CardPaymentGateway {
  charge(request: CardChargeRequest): Promise<CardChargeResult>;
}

// --- PayPal: двухшаговый сценарий с подтверждением покупателем -------------

export interface PayPalCheckoutRequest {
  amount: Money;
  /** Наш идентификатор платежа — для сверки на стороне PayPal. */
  reference: string;
  description: string;
  /** Куда PayPal вернёт покупателя после подтверждения / отказа. */
  returnUrl: string;
  cancelUrl: string;
}

export interface PayPalCheckout {
  checkoutId: string;
  approvalUrl: string;
}

export type PayPalCaptureResult =
  | { completed: true; transactionId: string }
  | { completed: false; reason: string };

/**
 * Исходящий порт к PayPal, сформулированный в терминах нашего домена.
 * Адаптер переводит его в собственный API PayPal (строковые суммы, intent, links…).
 */
export interface PayPalGateway {
  createCheckout(request: PayPalCheckoutRequest): Promise<PayPalCheckout>;
  capture(checkoutId: string): Promise<PayPalCaptureResult>;
}

// --- Заказы ------------------------------------------------------------------

/** Что payments нужно знать о заказе. */
export interface OrderToPay {
  orderId: string;
  customerId: string;
  amount: Money;
  awaitingPayment: boolean;
}

/** Исходящий порт к контексту orders (anti-corruption layer). */
export interface OrdersGateway {
  /** Блокирует заказ до конца текущей транзакции. */
  findOrderToPay(orderId: string): Promise<OrderToPay | null>;
}
