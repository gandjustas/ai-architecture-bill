import { ValidationError } from '../../../shared/domain/errors';
import {
  Currency,
  MinorUnits,
  assertCurrency,
  assertMinorUnits,
} from '../../../shared/domain/money';
import { InvalidPaymentTransitionError } from './errors';

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed';

const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const PAYMENT_STATUSES: readonly PaymentStatus[] = ['pending', 'succeeded', 'failed'];

export interface PaymentState {
  id: string;
  orderId: string;
  userId: string;
  /** The order's delivery region (denormalized for regional staff views). */
  region: string;
  method: PaymentMethod;
  currency: Currency;
  amountMinor: MinorUnits;
  status: PaymentStatus;
  cardLast4: string | null;
  gatewayTransactionId: string | null;
  gatewayReference: string | null;
  failureReason: string | null;
  createdAt: Date;
}

/**
 * Record of a payment attempt for a chosen payment method, in the order's
 * currency (set by the use case from the order projection).
 * - card: pending -> succeeded/failed within a single use case call;
 * - paypal: stays pending until the buyer approves at PayPal and the funds
 *   are captured; `gatewayReference` holds the provider's approval id.
 * Raw card data is never stored — only the last 4 digits and provider ids.
 */
export class Payment {
  private constructor(
    public readonly id: string,
    public readonly orderId: string,
    public readonly userId: string,
    public readonly region: string,
    public readonly method: PaymentMethod,
    public readonly currency: Currency,
    public readonly amountMinor: MinorUnits,
    private statusValue: PaymentStatus,
    private cardLast4Value: string | null,
    private gatewayTransactionIdValue: string | null,
    private gatewayReferenceValue: string | null,
    private failureReasonValue: string | null,
    public readonly createdAt: Date,
  ) {}

  get status(): PaymentStatus {
    return this.statusValue;
  }

  get cardLast4(): string | null {
    return this.cardLast4Value;
  }

  get gatewayTransactionId(): string | null {
    return this.gatewayTransactionIdValue;
  }

  get gatewayReference(): string | null {
    return this.gatewayReferenceValue;
  }

  get failureReason(): string | null {
    return this.failureReasonValue;
  }

  /**
   * Creates a pending payment attempt. The amount is a part of the order
   * total (the order may be paid in parts); the per-currency minimum applies
   * to the ORDER TOTAL and is enforced by the payment use cases; the
   * amount-vs-remaining check happens there too (the aggregate does not know
   * the order context).
   */
  static create(input: {
    id: string;
    orderId: string;
    userId: string;
    region: string;
    method: PaymentMethod;
    currency: Currency;
    amountMinor: MinorUnits;
    createdAt: Date;
  }): Payment {
    if (!PAYMENT_METHODS.includes(input.method)) {
      throw new ValidationError(`Unknown payment method: ${String(input.method)}`);
    }
    assertCurrency(input.currency);
    assertMinorUnits(input.amountMinor, 'amountMinor');
    if (input.amountMinor <= 0) {
      throw new ValidationError('Payment amount must be positive');
    }
    if (typeof input.region !== 'string' || input.region.length === 0) {
      throw new ValidationError('Payment region is required');
    }
    return new Payment(
      input.id,
      input.orderId,
      input.userId,
      input.region,
      input.method,
      input.currency,
      input.amountMinor,
      'pending',
      null,
      null,
      null,
      null,
      input.createdAt,
    );
  }

  /** PayPal flow: remembers the provider's approval id for the pending payment. */
  attachGatewayReference(reference: string): void {
    if (this.statusValue !== 'pending') {
      throw new InvalidPaymentTransitionError(
        `Gateway reference can only be attached to a pending payment (payment ${this.id} is "${this.statusValue}")`,
      );
    }
    if (this.gatewayReferenceValue !== null) {
      throw new InvalidPaymentTransitionError(`Gateway reference is already set for payment ${this.id}`);
    }
    this.gatewayReferenceValue = reference;
  }

  /** Rebuilds a Payment from persisted data (trusted source). */
  static rehydrate(state: PaymentState): Payment {
    if (!PAYMENT_METHODS.includes(state.method)) {
      throw new ValidationError(`Unknown payment method: ${String(state.method)}`);
    }
    if (!PAYMENT_STATUSES.includes(state.status)) {
      throw new ValidationError(`Unknown payment status: ${String(state.status)}`);
    }
    assertCurrency(state.currency);
    return new Payment(
      state.id,
      state.orderId,
      state.userId,
      state.region,
      state.method,
      state.currency,
      state.amountMinor,
      state.status,
      state.cardLast4,
      state.gatewayTransactionId,
      state.gatewayReference,
      state.failureReason,
      state.createdAt,
    );
  }

  markSucceeded(outcome: { gatewayTransactionId: string; cardLast4?: string | null }): void {
    if (this.statusValue !== 'pending') {
      throw new InvalidPaymentTransitionError(
        `Payment ${this.id} cannot be marked as succeeded from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'succeeded';
    this.gatewayTransactionIdValue = outcome.gatewayTransactionId;
    if (outcome.cardLast4 !== undefined && outcome.cardLast4 !== null) {
      this.cardLast4Value = outcome.cardLast4;
    }
  }

  markFailed(reason: string): void {
    if (this.statusValue !== 'pending') {
      throw new InvalidPaymentTransitionError(
        `Payment ${this.id} cannot be marked as failed from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'failed';
    this.failureReasonValue = reason;
  }
}
