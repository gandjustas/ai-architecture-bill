import { randomUUID } from 'crypto';
import { PayPalGateway } from '../../domain/payments/paypalGateway';

interface CreatedPayPalOrder {
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly approvalUrl: string;
}

/**
 * Mock PayPal gateway (заглушка).
 * Mirrors PayPal's v2-ish flow: create-order returns an approval URL,
 * capture-order completes the payment, refund is issued by capture id.
 * Mock auto-approves instantly. Fails deterministically when the amount is 0.
 */
export class MockPayPalGateway implements PayPalGateway {
  private readonly created = new Map<string, CreatedPayPalOrder>();
  private readonly captured = new Map<string, number>(); // transactionId -> amountKopecks

  async createOrder(input: {
    orderId: string;
    amountKopecks: number;
    currency?: string;
    customerEmail?: string;
  }): Promise<{ paypalOrderId: string; approvalUrl: string }> {
    if (!Number.isInteger(input.amountKopecks) || input.amountKopecks < 0) {
      throw new Error('Invalid amount for PayPal order');
    }
    const paypalOrderId = `PAYPAL-${randomUUID()}`;
    const approvalUrl = `https://sandbox.paypal.com/checkoutnow/mock-${paypalOrderId}`;
    this.created.set(paypalOrderId, {
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      approvalUrl,
    });
    return { paypalOrderId, approvalUrl };
  }

  async captureOrder(input: { paypalOrderId: string }): Promise<{
    status: 'succeeded' | 'failed';
    transactionId: string | null;
  }> {
    const created = this.created.get(input.paypalOrderId);
    if (!created || created.amountKopecks === 0) {
      return { status: 'failed', transactionId: null };
    }
    this.created.delete(input.paypalOrderId);
    const transactionId = `paypal-txn-${randomUUID()}`;
    this.captured.set(transactionId, created.amountKopecks);
    return { status: 'succeeded', transactionId };
  }

  async refund(input: {
    transactionId: string;
    amountKopecks: number;
  }): Promise<{ status: 'succeeded' | 'failed'; transactionId: string | null }> {
    const amount = this.captured.get(input.transactionId);
    if (!amount || amount <= 0 || input.amountKopecks <= 0) {
      return { status: 'failed', transactionId: null };
    }
    this.captured.delete(input.transactionId);
    return { status: 'succeeded', transactionId: `paypal-refund-${randomUUID()}` };
  }
}
