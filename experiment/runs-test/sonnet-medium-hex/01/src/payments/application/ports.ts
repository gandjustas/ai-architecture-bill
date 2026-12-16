import { Actor } from '../../shared/domain/actor';
import { Payment } from '../domain/Payment';

export interface PaymentRepository {
  save(p: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
}

export interface ChargeResult { success: boolean; reference: string | null; reason: string | null }

/** Validated, method-specific payment data. `label` is a safe-to-store description (e.g. last 4 digits, payer email). */
export interface PreparedPayment { label: string; data: unknown }

/**
 * Port implemented once per payment method (card, PayPal, ...).
 * Each adapter talks to its own, differently shaped external API.
 */
export interface PaymentMethodProcessor {
  readonly method: string;
  prepare(input: unknown, now: Date): PreparedPayment; // throws validation error
  charge(req: { amountCents: number; payment: PreparedPayment; idempotencyKey: string }): Promise<ChargeResult>;
  refund(reference: string): Promise<void>;
}

/** Outbound port: what payments needs from the orders context. */
export interface OrdersPort {
  getPayable(actor: Actor, orderId: string): Promise<{ id: string; totalCents: number }>;
  markPaid(orderId: string): Promise<boolean>;
}
