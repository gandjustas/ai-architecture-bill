import { Currency } from '../../shared/kernel/money';
import { Card } from '../domain/card';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';

/** Outbound port: persistence of payment attempts. */
export interface PaymentRepository {
  /** Throws a `conflict` DomainError (`already_paid`) if the order already has an approved payment. */
  add(payment: Payment): Promise<void>;
  findByOrderId(orderId: string): Promise<Payment[]>;
  findApprovedByOrderId(orderId: string): Promise<Payment | null>;
  findById(id: string): Promise<Payment | null>;
  /** Newest first; optionally only the attempts for one order. */
  findAll(filter?: { orderId?: string }): Promise<Payment[]>;
}

/** Outbound port: persistence of refunds. */
export interface RefundRepository {
  /** Throws a `conflict` DomainError (`already_refunded`) if the payment already has a successful refund. */
  add(refund: Refund): Promise<void>;
  findByOrderId(orderId: string): Promise<Refund[]>;
  findByPaymentIds(paymentIds: string[]): Promise<Refund[]>;
}

export interface CardAuthorization {
  readonly approved: boolean;
  readonly declineReason?: string;
}

export interface ProviderRefundResult {
  readonly succeeded: boolean;
  readonly failureReason?: string;
  readonly externalReference?: string;
}

/** Outbound port: the external card-processing gateway. */
export interface CardProcessor {
  authorize(request: {
    amountKopecks: number;
    currency: Currency;
    card: Card;
    reference: string;
  }): Promise<CardAuthorization>;
  /** Returns the money of an earlier authorization (identified by the `reference` it was made with). */
  refund(request: {
    reference: string;
    amountKopecks: number;
    currency: Currency;
    reason: string;
  }): Promise<ProviderRefundResult>;
}

export interface PayPalOrder {
  readonly paypalOrderId: string;
}

export interface PayPalCapture {
  readonly completed: boolean;
  /** Id of the captured payment; needed later to refund it. */
  readonly captureId?: string;
  readonly declineReason?: string;
}

/**
 * Outbound port: PayPal. Unlike the card gateway it is a two-step API:
 * an order is created first, then captured on behalf of the payer; refunds go by capture id.
 */
export interface PayPalGateway {
  createOrder(request: {
    amountKopecks: number;
    currency: Currency;
    reference: string;
  }): Promise<PayPalOrder>;
  capture(request: { paypalOrderId: string; payerEmail: string }): Promise<PayPalCapture>;
  refundCapture(request: {
    captureId: string;
    amountKopecks: number;
    currency: Currency;
    reason: string;
  }): Promise<ProviderRefundResult>;
}
