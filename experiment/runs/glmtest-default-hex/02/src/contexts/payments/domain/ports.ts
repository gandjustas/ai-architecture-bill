import { Payment } from './payment';
import { Refund } from './refund';

/** Status of an order as seen by the payments context. */
export type PayableOrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface PayableOrder {
  orderId: string;
  userId: string;
  status: PayableOrderStatus;
  totalKopecks: number;
}

/**
 * Each external payment system gets its own port with its own API shape:
 * the card gateway speaks "card number in / transaction id out", PayPal speaks
 * "account email in / capture id out". They intentionally share nothing.
 * Both also know how to return money for a charge they made.
 */
export interface CardChargeRequest {
  orderId: string;
  amountKopecks: number;
  cardNumber: string;
}

export type CardChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'failed'; reason: string };

export interface CardRefundRequest {
  orderId: string;
  transactionId: string;
  amountKopecks: number;
}

export type CardRefundResult =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

export interface CardPaymentGateway {
  charge(request: CardChargeRequest): Promise<CardChargeResult>;
  refund(request: CardRefundRequest): Promise<CardRefundResult>;
}

export interface PaypalPaymentRequest {
  orderId: string;
  amountKopecks: number;
  accountEmail: string;
}

export type PaypalPaymentResult =
  | { status: 'succeeded'; captureId: string }
  | { status: 'failed'; reason: string };

export interface PaypalRefundRequest {
  orderId: string;
  captureId: string;
  amountKopecks: number;
}

export type PaypalRefundResult =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

export interface PaypalGateway {
  pay(request: PaypalPaymentRequest): Promise<PaypalPaymentResult>;
  refund(request: PaypalRefundRequest): Promise<PaypalRefundResult>;
}

/** Port: persistence of payments. */
export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  /** Returns the most recent payment attempt for the order. */
  findByOrderId(orderId: string): Promise<Payment | null>;
  /** Returns the successful payment of the order, if it was paid. */
  findSucceededByOrderId(orderId: string): Promise<Payment | null>;
}

/** Port: persistence of refunds. */
export interface RefundRepository {
  save(refund: Refund): Promise<void>;
  findByOrderId(orderId: string): Promise<Refund | null>;
}

/**
 * Port: the only way the payments context talks to the orders context.
 * Implemented in the composition root by an adapter over order services.
 */
export interface OrderPaymentPort {
  getOrder(orderId: string): Promise<PayableOrder | null>;
  markPaid(orderId: string): Promise<void>;
}
