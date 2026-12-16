import { Actor } from '../../shared/domain/actor';
import { Currency } from '../../shared/domain/money';
import { CardDetails } from '../domain/payment';

/** Amount in minor units together with its currency. */
export interface Money {
  amountKopecks: number;
  currency: Currency;
}

export type ChargeResult = { approved: true; transactionId: string } | { approved: false; reason: string };
export type RefundResult = { approved: true; refundId: string } | { approved: false; reason: string };

/** Card processor: charges a card synchronously in one call. */
export interface CardPaymentGateway {
  charge(money: Money, card: CardDetails, reference: string): Promise<ChargeResult>;
  /** Returns money of a previous charge back to the card. */
  refund(transactionId: string, money: Money, reference: string): Promise<RefundResult>;
}

/**
 * PayPal as seen by the payments context: a redirect-based two-step flow.
 * 1) createCheckout -> the buyer is sent to approvalUrl;
 * 2) after approval the checkout is captured.
 */
export interface PayPalPort {
  createCheckout(params: {
    money: Money;
    reference: string;
    payerEmail?: string;
  }): Promise<{ providerReference: string; approvalUrl: string }>;
  capture(providerReference: string): Promise<ChargeResult>;
  /** Refunds a completed capture (transactionId is the capture id). */
  refund(transactionId: string, money: Money, reference: string): Promise<RefundResult>;
}

/** What payments needs from the orders context. */
export interface OrdersPort {
  /** Locks the order and checks it can be paid by the actor. */
  getPayableOrder(
    orderId: string,
    actor: Actor,
  ): Promise<{ orderId: string; totalKopecks: number; paidKopecks: number; remainingKopecks: number; currency: string }>;
  /** Registers a successful payment of `amountKopecks`; rejects overpayment. */
  recordPayment(orderId: string, amountKopecks: number): Promise<{ fullyPaid: boolean }>;
  getOrderAccess(orderId: string): Promise<{ customerId: string; region: string | null } | null>;
  listOrderIdsInRegion(region: string): Promise<string[]>;
}
