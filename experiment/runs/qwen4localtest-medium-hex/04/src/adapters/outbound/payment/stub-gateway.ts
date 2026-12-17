import { PaymentGateway } from '../../../domain/payments/ports';
import { Currency } from '../../../domain/shared/currency';

/**
 * Stub payment gateway (заглушка платёжного шлюза).
 *
 * Deterministic rule used by tests and demos:
 *   - card numbers starting with "5" are DECLINED;
 *   - every other 16-digit card number is APPROVED.
 *
 * In a real system this adapter would call an external acquiring API.
 */
export class StubPaymentGateway implements PaymentGateway {
  async charge(input: {
    orderId: string;
    amountCents: number;
    currency: Currency;
    cardNumber: string;
  }): Promise<{ approved: boolean }> {
    // Simulate a network round-trip to the gateway.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const approved = !input.cardNumber.startsWith('5');
    return { approved };
  }

  async refund(input: { paymentId: string; amountCents: number; currency: Currency }): Promise<void> {
    // Simulate a network round-trip; the stub always refunds successfully.
    await new Promise((resolve) => setTimeout(resolve, 10));
    console.log(
      `[stub-card-gateway] refunded ${input.amountCents} ${input.currency} for payment ${input.paymentId}`,
    );
  }
}