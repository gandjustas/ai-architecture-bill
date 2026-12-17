import { Payment } from './payment';
import { Refund } from './refund';

/** Outbound ports of the "payments" context. Implemented in infrastructure. */

/** Card acquiring gateway. */
export interface PaymentGateway {
  /** Charges the card. The stub implementation decides deterministically. */
  charge(input: {
    orderId: string;
    amountCents: number;
    cardNumber: string;
  }): Promise<{ approved: boolean }>;

  /** Refunds a previously charged payment. */
  refund(input: { paymentId: string; amountCents: number }): Promise<void>;
}

/**
 * PayPal-style API. Deliberately shaped differently from the card gateway:
 * a payment session is created first and then executed.
 */
export interface PayPalPaymentSession {
  id: string;
  approvalUrl: string;
}

export interface PayPalGateway {
  createPayment(input: {
    orderId: string;
    amountCents: number;
    payerEmail: string;
  }): Promise<PayPalPaymentSession>;
  executePayment(sessionId: string): Promise<{ approved: boolean }>;
  /** PayPal-style refund: refunds a payment by its id. */
  refundPayment(input: { paymentId: string; amountCents: number }): Promise<void>;
}

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
}

export interface RefundRepository {
  save(refund: Refund): Promise<void>;
  findByOrder(orderId: string): Promise<Refund[]>;
}