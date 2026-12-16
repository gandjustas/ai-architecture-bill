import { ValidationError } from '../../../shared/domain/errors';
import { Kopecks, assertKopecks } from '../../../shared/domain/money';
import { InvalidPaymentTransitionError } from './errors';

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed';

const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const PAYMENT_STATUSES: readonly PaymentStatus[] = ['pending', 'succeeded', 'failed'];

export interface PaymentState {
  id: string;
  orderId: string;
  userId: string;
  method: PaymentMethod;
  amountKopecks: Kopecks;
  status: PaymentStatus;
  cardLast4: string | null;
  gatewayTransactionId: string | null;
  gatewayReference: string | null;
  failureReason: string | null;
  createdAt: Date;
}

/**
 * Record of a payment attempt for a chosen payment method.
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
    public readonly method: PaymentMethod,
    public readonly amountKopecks: Kopecks,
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

  static create(input: {
    id: string;
    orderId: string;
    userId: string;
    method: PaymentMethod;
    amountKopecks: Kopecks;
    gatewayReference?: string | null;
    createdAt: Date;
  }): Payment {
    if (!PAYMENT_METHODS.includes(input.method)) {
      throw new ValidationError(`Unknown payment method: ${String(input.method)}`);
    }
    assertKopecks(input.amountKopecks, 'amountKopecks');
    if (input.amountKopecks <= 0) {
      throw new ValidationError('Payment amount must be positive');
    }
    const gatewayReference = input.gatewayReference ?? null;
    if (gatewayReference !== null && typeof gatewayReference !== 'string') {
      throw new ValidationError('gatewayReference must be a string');
    }
    return new Payment(
      input.id,
      input.orderId,
      input.userId,
      input.method,
      input.amountKopecks,
      'pending',
      null,
      null,
      gatewayReference,
      null,
      input.createdAt,
    );
  }

  /** Rebuilds a Payment from persisted data (trusted source). */
  static rehydrate(state: PaymentState): Payment {
    if (!PAYMENT_METHODS.includes(state.method)) {
      throw new ValidationError(`Unknown payment method: ${String(state.method)}`);
    }
    if (!PAYMENT_STATUSES.includes(state.status)) {
      throw new ValidationError(`Unknown payment status: ${String(state.status)}`);
    }
    return new Payment(
      state.id,
      state.orderId,
      state.userId,
      state.method,
      state.amountKopecks,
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
