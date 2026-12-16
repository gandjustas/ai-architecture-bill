import { Actor } from '../../shared/domain/actor';
import { CardDetails } from '../domain/payment';

export type ChargeResult = { approved: true; transactionId: string } | { approved: false; reason: string };

/** Card processor: charges a card synchronously in one call. */
export interface CardPaymentGateway {
  charge(amountKopecks: number, card: CardDetails, reference: string): Promise<ChargeResult>;
}

/**
 * PayPal as seen by the payments context: a redirect-based two-step flow.
 * 1) createCheckout -> the buyer is sent to approvalUrl;
 * 2) after approval the checkout is captured.
 */
export interface PayPalPort {
  createCheckout(params: {
    amountKopecks: number;
    reference: string;
    payerEmail?: string;
  }): Promise<{ providerReference: string; approvalUrl: string }>;
  capture(providerReference: string): Promise<ChargeResult>;
}

/** What payments needs from the orders context. */
export interface OrdersPort {
  /** Locks the order and checks it can be paid by the actor. */
  getPayableOrder(orderId: string, actor: Actor): Promise<{ orderId: string; amountKopecks: number }>;
  markOrderPaid(orderId: string): Promise<void>;
}
