import { Currency } from '../../../shared/currency';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';

export interface PaymentRepository {
  create(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
  listSuccessfulByOrder(orderId: string): Promise<Payment[]>;
}

export interface RefundRepository {
  create(refund: Refund): Promise<void>;
  listByOrder(orderId: string): Promise<Refund[]>;
}

export interface CardPaymentGateway {
  charge(input: {
    cardNumber: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ approved: boolean; transactionId: string }>;
  refund(input: {
    transactionId: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ approved: boolean }>;
}

/** PayPal-style API: a payment is created first, then executed with a payer id; refunds go by PayPal payment id. */
export interface PaypalGateway {
  createPayment(input: {
    amountKopecks: number;
    currency: Currency;
    description: string;
  }): Promise<{ paypalPaymentId: string; approvalUrl: string }>;
  executePayment(input: {
    paypalPaymentId: string;
    payerId: string;
  }): Promise<{ state: 'approved' | 'failed' }>;
  refundPayment(input: {
    paypalPaymentId: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ state: 'refunded' | 'failed' }>;
}

export interface OrderView {
  id: string;
  userId: string;
  status: string;
  totalKopecks: number;
  currency: Currency;
  deliveryRegion: string;
}

/** Cross-context contract to the orders context. */
export interface OrdersPort {
  findOrder(orderId: string): Promise<OrderView | null>;
  /** Locks the order row so concurrent payments cannot overpay. */
  findOrderForUpdate(orderId: string): Promise<OrderView | null>;
  markPaid(orderId: string): Promise<void>;
}
