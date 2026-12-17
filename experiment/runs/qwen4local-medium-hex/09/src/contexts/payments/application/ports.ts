import { Payment, PaymentMethod } from '../domain/payment';
import { Currency } from '../../../shared/currency';

/**
 * bounded context: payments — порты.
 * Реализации: репозиторий (PostgreSQL), карточный шлюз и шлюз PayPal (заглушки) — в infrastructure.
 *
 * У каждого провайдера свой API: карточный шлюз — одношаговый charge,
 * PayPal — двухшаговый createPayment + capturePayment. Это намеренно:
 * домен и use case зависят от разных портов, а не от единого «универсального» интерфейса.
 */

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
  findByOrderId(orderId: string): Promise<Payment[]>;
  findAll(): Promise<Payment[]>;
}

// --- Карточный шлюз (одношаговый API) ---

export interface GatewayChargeInput {
  orderId: string;
  amountKopecks: number;
  /** Валюта платежа (валюта заказа). */
  currency: Currency;
  cardNumber: string;
}

export interface GatewayResult {
  success: boolean;
  reason?: string;
  /** Идентификатор операции во внешней системе (нужен для возврата). */
  transactionId?: string;
}

export interface PaymentGateway {
  charge(input: GatewayChargeInput): Promise<GatewayResult>;
  /** Возврат средств по ранее проведённому платежу. */
  refund(input: GatewayRefundInput): Promise<GatewayResult>;
}

export interface GatewayRefundInput {
  orderId: string;
  amountKopecks: number;
  /** Валюта возврата (валюта заказа). */
  currency: Currency;
  /** Идентификатор исходной операции у провайдера. */
  transactionId?: string | null;
  /** Причина возврата (передаётся инициатором отмены). */
  reason?: string;
}

// --- Шлюз PayPal (двухшаговый API, отличается от карточного) ---

export interface PayPalCreatePaymentInput {
  amountKopecks: number;
  /** Валюта платежа (валюта заказа). */
  currency: Currency;
  payerEmail: string;
}

export interface PayPalCreatePaymentResult {
  /** Идентификатор платежа во внешней системе PayPal. */
  id: string;
}

export interface PayPalGateway {
  createPayment(input: PayPalCreatePaymentInput): Promise<PayPalCreatePaymentResult>;
  capturePayment(paypalPaymentId: string): Promise<GatewayResult>;
  /** Возврат средств по идентификатору платежа PayPal. */
  refundPayment(paypalPaymentId: string, reason?: string): Promise<GatewayResult>;
}

export type { PaymentMethod };
