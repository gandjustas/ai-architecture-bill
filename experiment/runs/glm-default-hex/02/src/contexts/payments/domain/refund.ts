import { ValidationError } from '../../../shared/domain/errors';
import { Kopecks, assertKopecks } from '../../../shared/domain/money';
import { InvalidPaymentTransitionError } from './errors';
import { PaymentMethod } from './payment';

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

const REFUND_STATUSES: readonly RefundStatus[] = ['pending', 'succeeded', 'failed'];

export interface RefundState {
  id: string;
  paymentId: string;
  orderId: string;
  userId: string;
  method: PaymentMethod;
  amountKopecks: Kopecks;
  status: RefundStatus;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
}

/**
 * Full refund of a payment, performed through the same provider the payment
 * went through. One refund attempt per payment (enforced by the repository's
 * unique constraint on payment_id).
 */
export class Refund {
  private constructor(
    public readonly id: string,
    public readonly paymentId: string,
    public readonly orderId: string,
    public readonly userId: string,
    public readonly method: PaymentMethod,
    public readonly amountKopecks: Kopecks,
    private statusValue: RefundStatus,
    private gatewayTransactionIdValue: string | null,
    private failureReasonValue: string | null,
    public readonly createdAt: Date,
  ) {}

  get status(): RefundStatus {
    return this.statusValue;
  }

  get gatewayTransactionId(): string | null {
    return this.gatewayTransactionIdValue;
  }

  get failureReason(): string | null {
    return this.failureReasonValue;
  }

  static create(input: {
    id: string;
    paymentId: string;
    orderId: string;
    userId: string;
    method: PaymentMethod;
    amountKopecks: Kopecks;
    createdAt: Date;
  }): Refund {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    if (input.amountKopecks <= 0) {
      throw new ValidationError('Refund amount must be positive');
    }
    return new Refund(
      input.id,
      input.paymentId,
      input.orderId,
      input.userId,
      input.method,
      input.amountKopecks,
      'pending',
      null,
      null,
      input.createdAt,
    );
  }

  /** Rebuilds a Refund from persisted data (trusted source). */
  static rehydrate(state: RefundState): Refund {
    if (!REFUND_STATUSES.includes(state.status)) {
      throw new ValidationError(`Unknown refund status: ${String(state.status)}`);
    }
    return new Refund(
      state.id,
      state.paymentId,
      state.orderId,
      state.userId,
      state.method,
      state.amountKopecks,
      state.status,
      state.gatewayTransactionId,
      state.failureReason,
      state.createdAt,
    );
  }

  markSucceeded(refundTransactionId: string): void {
    if (this.statusValue !== 'pending') {
      throw new InvalidPaymentTransitionError(
        `Refund ${this.id} cannot be marked as succeeded from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'succeeded';
    this.gatewayTransactionIdValue = refundTransactionId;
  }

  markFailed(reason: string): void {
    if (this.statusValue !== 'pending') {
      throw new InvalidPaymentTransitionError(
        `Refund ${this.id} cannot be marked as failed from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'failed';
    this.failureReasonValue = reason;
  }
}
