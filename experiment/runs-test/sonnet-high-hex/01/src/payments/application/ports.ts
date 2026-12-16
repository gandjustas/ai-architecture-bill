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

export interface PayPalOrder {
  readonly paypalOrderId: string;
}

export interface PayPalCapture {
  readonly completed: boolean;
  readonly declineReason?: string;
}

/**
 * Outbound port: PayPal. Unlike the card gateway it is a two-step API:
 * an order is created first, then captured on behalf of the payer.
 */
export interface PayPalGateway {
  createOrder(request: { amountKopecks: number; reference: string }): Promise<PayPalOrder>;
  capture(request: { paypalOrderId: string; payerEmail: string }): Promise<PayPalCapture>;
}
