import { Payment } from './payment';

/** Outbound ports of the "payments" context. Implemented in infrastructure. */

/** Card acquiring gateway. */
export interface PaymentGateway {
  /** Charges the card. The stub implementation decides deterministically. */
  charge(input: {
    orderId: string;
    amountCents: number;
    cardNumber: string;
  }): Promise<{ approved: boolean }>;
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
}

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
}