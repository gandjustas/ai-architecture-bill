import { Payment } from './payment';

/** Status of an order as seen by the payments context. */
export type PayableOrderStatus = 'pending' | 'paid' | 'cancelled';

export interface PayableOrder {
  orderId: string;
  userId: string;
  status: PayableOrderStatus;
  totalKopecks: number;
}

export interface PaymentGatewayRequest {
  orderId: string;
  amountKopecks: number;
  cardNumber: string;
}

export type PaymentGatewayResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'failed'; reason: string };

/** Port: external payment gateway (real bank or stub). */
export interface PaymentGateway {
  charge(request: PaymentGatewayRequest): Promise<PaymentGatewayResult>;
}

/** Port: persistence of payments. */
export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findByOrderId(orderId: string): Promise<Payment | null>;
}

/**
 * Port: the only way the payments context talks to the orders context.
 * Implemented in the composition root by an adapter over order services.
 */
export interface OrderPaymentPort {
  getOrder(orderId: string): Promise<PayableOrder | null>;
  markPaid(orderId: string): Promise<void>;
}
