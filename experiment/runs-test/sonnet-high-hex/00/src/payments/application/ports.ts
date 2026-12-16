import { Card } from '../domain/card';
import { Payment } from '../domain/payment';

/** Outbound port: persistence of payment attempts. */
export interface PaymentRepository {
  /** Throws a `conflict` DomainError (`already_paid`) if the order already has an approved payment. */
  add(payment: Payment): Promise<void>;
  findByOrderId(orderId: string): Promise<Payment[]>;
}

export interface CardAuthorization {
  readonly approved: boolean;
  readonly declineReason?: string;
}

/** Outbound port: the external card-processing gateway. */
export interface CardProcessor {
  authorize(request: { amountKopecks: number; card: Card; reference: string }): Promise<CardAuthorization>;
}
