import { Actor } from '../../shared/domain/actor';
import { CardDetails } from '../domain/payment';

export type ChargeResult = { approved: true; transactionId: string } | { approved: false; reason: string };

/** External card processor. */
export interface PaymentGateway {
  charge(amountKopecks: number, card: CardDetails, reference: string): Promise<ChargeResult>;
}

/** What payments needs from the orders context. */
export interface OrdersPort {
  /** Locks the order and checks it can be paid by the actor. */
  getPayableOrder(orderId: string, actor: Actor): Promise<{ orderId: string; amountKopecks: number }>;
  markOrderPaid(orderId: string): Promise<void>;
}
