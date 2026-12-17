import { Payment } from './payment';

/** Outbound ports of the "payments" context. Implemented in infrastructure. */

export interface PaymentGateway {
  /** Charges the card. The stub implementation decides deterministically. */
  charge(input: {
    orderId: string;
    amountCents: number;
    cardNumber: string;
  }): Promise<{ approved: boolean }>;
}

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
}