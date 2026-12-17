import { Currency } from '../shared/currency';
import { Payment } from './payment';
import { Refund } from './refund';

/** Outbound ports of the "payments" context. Implemented in infrastructure. */

/** Card acquiring gateway. */
export interface PaymentGateway {
  /** Charges the card in the order currency. The stub decides deterministically. */
  charge(input: {
    orderId: string;
    amountCents: number;
    currency: Currency;
    cardNumber: string;
  }): Promise<{ approved: boolean }>;

  /** Refunds a previously charged payment in its currency. */
  refund(input: { paymentId: string; amountCents: number; currency: Currency }): Promise<void>;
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
    currency: Currency;
    payerEmail: string;
  }): Promise<PayPalPaymentSession>;
  executePayment(sessionId: string): Promise<{ approved: boolean }>;
  /** PayPal-style refund: refunds a payment by its id, in its currency. */
  refundPayment(input: { paymentId: string; amountCents: number; currency: Currency }): Promise<void>;
}

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
  findAll(): Promise<Payment[]>;
}

/**
 * Cross-context port "payments -> orders": delivery regions of orders.
 * Used to scope the payments visible to support staff.
 */
export interface OrdersGateway {
  /** Delivery region per order id (null when the order does not exist). */
  getDeliveryRegions(orderIds: string[]): Promise<Map<string, string | null>>;
}

export interface RefundRepository {
  save(refund: Refund): Promise<void>;
  findByOrder(orderId: string): Promise<Refund[]>;
}