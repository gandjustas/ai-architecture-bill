import { randomUUID } from 'node:crypto';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder?: string;
}

export interface ChargeRequest {
  amountKopecks: number;
  currency: 'RUB';
  card: CardDetails;
  /** Lets a real gateway deduplicate retries of the same attempt. */
  idempotencyKey: string;
  description: string;
}

export type ChargeResult =
  | { status: 'succeeded'; providerPaymentId: string }
  | { status: 'declined'; providerPaymentId: string; reason: string };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/**
 * Stub gateway: no network calls, deterministic results by card number.
 *   ...0002 -> declined (card_declined)
 *   ...9995 -> declined (insufficient_funds)
 *   ...0119 -> throws (simulated gateway outage)
 *   any other valid card -> succeeded
 */
export class StubPaymentGateway implements PaymentGateway {
  async charge(request: ChargeRequest): Promise<ChargeResult> {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const providerPaymentId = `stub_${randomUUID()}`;
    const number = request.card.number;

    if (number.endsWith('0119')) {
      throw new Error('Stub gateway: simulated outage');
    }
    if (number.endsWith('0002')) {
      return { status: 'declined', providerPaymentId, reason: 'card_declined' };
    }
    if (number.endsWith('9995')) {
      return { status: 'declined', providerPaymentId, reason: 'insufficient_funds' };
    }
    return { status: 'succeeded', providerPaymentId };
  }
}

export const paymentGateway: PaymentGateway = new StubPaymentGateway();
