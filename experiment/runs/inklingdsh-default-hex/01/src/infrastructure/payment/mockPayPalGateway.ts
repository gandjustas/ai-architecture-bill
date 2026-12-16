import { randomUUID } from 'crypto';
import { PayPalGateway } from '../../domain/payments/paypalGateway';

interface CreatedPayPalOrder {
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly approvalUrl: string;
}

/**
 * Mock PayPal gateway (заглушка).
 * Mirrors PayPal's v2-ish flow: create-order returns an approval URL, and
 * capture-order completes the payment. The mock auto-approves instantly.
 * Fails deterministically when the amount is 0 (test hook) — mirrors the card
 * mock's behavior.
 */
export class MockPayPalGateway implements PayPalGateway {
  /** In-memory record of created orders; the mock "approves" on creation. */
  private readonly created = new Map<string, CreatedPayPalOrder>();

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
    return { status: 'succeeded', transactionId: `paypal-txn-${randomUUID()}` };
  }
}
