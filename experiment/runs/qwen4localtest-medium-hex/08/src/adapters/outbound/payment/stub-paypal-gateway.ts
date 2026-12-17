import { randomUUID } from 'crypto';
import { PayPalGateway, PayPalPaymentSession } from '../../../domain/payments/ports';
import { Currency } from '../../../domain/shared/currency';

interface SessionRecord {
  orderId: string;
  amountCents: number;
  currency: Currency;
  payerEmail: string;
}

/**
 * Stub PayPal gateway (заглушка API PayPal).
 *
 * API-shaped differently from the card gateway: createPayment() returns a
 * session with an approval URL, then executePayment() settles it.
 *
 * Deterministic rule used by tests and demos:
 *   - payer emails on the "@declined.example.com" domain are DECLINED;
 *   - every other valid payer email is APPROVED.
 *
 * In a real system this adapter would call the PayPal REST API.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly sessions = new Map<string, SessionRecord>();

  async createPayment(input: {
    orderId: string;
    amountCents: number;
    currency: Currency;
    payerEmail: string;
  }): Promise<PayPalPaymentSession> {
    // Simulate a network round-trip to PayPal.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const id = randomUUID();
    this.sessions.set(id, { ...input });
    return {
      id,
      approvalUrl: `https://stub.paypal.example/approve/${id}`,
    };
  }

  async executePayment(sessionId: string): Promise<{ approved: boolean }> {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`PayPal session ${sessionId} not found or already executed`);
    }
    this.sessions.delete(sessionId);
    const approved = !session.payerEmail.toLowerCase().endsWith('@declined.example.com');
    return { approved };
  }

  async refundPayment(input: { paymentId: string; amountCents: number; currency: Currency }): Promise<void> {
    // PayPal-style refund by payment id; the stub always refunds successfully.
    await new Promise((resolve) => setTimeout(resolve, 10));
    console.log(
      `[stub-paypal-gateway] refunded ${input.amountCents} ${input.currency} for payment ${input.paymentId}`,
    );
  }
}