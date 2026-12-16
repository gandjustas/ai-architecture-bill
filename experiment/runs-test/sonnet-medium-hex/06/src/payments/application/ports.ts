import { Currency } from '../../shared/domain/currency';
import { Actor } from '../../shared/domain/actor';
import { Payment, Refund } from '../domain/Payment';

export interface PaymentRepository {
  save(p: Payment): Promise<void>;
  findByOrder(orderId: string): Promise<Payment[]>;
  listAll(): Promise<Payment[]>;
  listByUser(userId: string): Promise<Payment[]>;
  findSucceededByOrder(orderId: string): Promise<Payment | null>;
  /** Atomically marks a succeeded payment as refunded and stores the refund. False if payment was not in succeeded state. */
  recordRefund(refund: Refund): Promise<boolean>;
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
  charge(req: { amountCents: number; currency: Currency; payment: PreparedPayment; idempotencyKey: string }): Promise<ChargeResult>;
  /** Refunds a previous charge; returns the provider refund reference. */
  refund(req: { reference: string; amountCents: number; currency: Currency; reason: string }): Promise<string>;
}

/** Outbound port: what payments needs from the orders context. */
export interface OrdersPort {
  getPayable(actor: Actor, orderId: string): Promise<{ id: string; totalCents: number; currency: Currency }>;
  markPaid(orderId: string): Promise<boolean>;
}
