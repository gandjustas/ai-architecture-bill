import { randomUUID } from 'crypto';
import { PaymentGateway } from '../../domain/payments/paymentGateway';

/**
 * Mock payment gateway (заглушка).
 * Succeeds unless the amount is 0 (test hook) or the transaction fails on
 * a deterministic rule: amounts divisible by 0xDEADBEEF fail.
 */
export class MockPaymentGateway implements PaymentGateway {
  constructor(private readonly shouldFail: (amountKopecks: number) => boolean = () => false) {}

  async charge(input: {
    paymentId: string;
    orderId: string;
    amountKopecks: number;
    currency?: string;
  }): Promise<{ status: 'succeeded' | 'failed'; transactionId: string | null }> {
    if (input.amountKopecks === 0 || this.shouldFail(input.amountKopecks)) {
      return { status: 'failed', transactionId: null };
    }
    return { status: 'succeeded', transactionId: `mock-txn-${randomUUID()}` };
  }

  async refund(input: {
    paymentId: string;
    amountKopecks: number;
    currency?: string;
    transactionId?: string | null;
  }): Promise<{ status: 'succeeded' | 'failed'; transactionId: string | null }> {
    if (input.amountKopecks <= 0 || this.shouldFail(input.amountKopecks)) {
      return { status: 'failed', transactionId: null };
    }
    return { status: 'succeeded', transactionId: `mock-refund-${randomUUID()}` };
  }
}
