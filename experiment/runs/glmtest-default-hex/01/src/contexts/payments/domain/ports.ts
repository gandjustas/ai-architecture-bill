import { Payment } from './payment';

/** Status of an order as seen by the payments context. */
export type PayableOrderStatus = 'pending' | 'paid' | 'cancelled';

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
 */
export interface CardChargeRequest {
  orderId: string;
  amountKopecks: number;
  cardNumber: string;
}

export type CardChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'failed'; reason: string };

export interface CardPaymentGateway {
  charge(request: CardChargeRequest): Promise<CardChargeResult>;
}

export interface PaypalPaymentRequest {
  orderId: string;
  amountKopecks: number;
  accountEmail: string;
}

export type PaypalPaymentResult =
  | { status: 'succeeded'; captureId: string }
  | { status: 'failed'; reason: string };

export interface PaypalGateway {
  pay(request: PaypalPaymentRequest): Promise<PaypalPaymentResult>;
}

/** Port: persistence of payments. */
export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  /** Returns the most recent payment attempt for the order. */
  findByOrderId(orderId: string): Promise<Payment | null>;
}

/**
 * Port: the only way the payments context talks to the orders context.
 * Implemented in the composition root by an adapter over order services.
 */
export interface OrderPaymentPort {
  getOrder(orderId: string): Promise<PayableOrder | null>;
  markPaid(orderId: string): Promise<void>;
}
