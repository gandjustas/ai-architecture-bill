import { Actor } from '../../shared/domain/actor';
import { Card, Payment } from '../domain/Payment';

export interface PaymentRepository {
  save(p: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
}

export interface ChargeResult { success: boolean; reference: string | null; reason: string | null }

/** Outbound port to the external card processor. */
export interface PaymentGateway {
  charge(req: { amountCents: number; card: Card; idempotencyKey: string }): Promise<ChargeResult>;
  refund(reference: string): Promise<void>;
}

/** Outbound port: what payments needs from the orders context. */
export interface OrdersPort {
  /** Throws if the order is not found / not owned by actor / not payable. */
  getPayable(actor: Actor, orderId: string): Promise<{ id: string; totalCents: number }>;
  /** Atomically moves order to paid. False if it was no longer pending. */
  markPaid(orderId: string): Promise<boolean>;
}
