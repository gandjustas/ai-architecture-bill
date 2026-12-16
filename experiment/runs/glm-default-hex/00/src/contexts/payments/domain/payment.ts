import { ValidationError } from '../../../shared/domain/errors';
import { Kopecks, assertKopecks } from '../../../shared/domain/money';

export type PaymentStatus = 'succeeded' | 'failed';

/**
 * Record of a single payment attempt. Raw card data is never stored —
 * only the gateway transaction id and the last 4 digits.
 */
export class Payment {
  private constructor(
    public readonly id: string,
    public readonly orderId: string,
    public readonly userId: string,
    public readonly amountKopecks: Kopecks,
    public readonly status: PaymentStatus,
    public readonly cardLast4: string | null,
    public readonly gatewayTransactionId: string | null,
    public readonly failureReason: string | null,
    public readonly createdAt: Date,
  ) {}

  static succeed(input: {
    id: string;
    orderId: string;
    userId: string;
    amountKopecks: Kopecks;
    cardLast4: string;
    gatewayTransactionId: string;
    createdAt: Date;
  }): Payment {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    if (input.amountKopecks <= 0) {
      throw new ValidationError('Payment amount must be positive');
    }
    return new Payment(
      input.id,
      input.orderId,
      input.userId,
      input.amountKopecks,
      'succeeded',
      input.cardLast4,
      input.gatewayTransactionId,
      null,
      input.createdAt,
    );
  }

  static fail(input: {
    id: string;
    orderId: string;
    userId: string;
    amountKopecks: Kopecks;
    failureReason: string;
    createdAt: Date;
  }): Payment {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    if (input.amountKopecks <= 0) {
      throw new ValidationError('Payment amount must be positive');
    }
    return new Payment(
      input.id,
      input.orderId,
      input.userId,
      input.amountKopecks,
      'failed',
      null,
      null,
      input.failureReason,
      input.createdAt,
    );
  }
}
