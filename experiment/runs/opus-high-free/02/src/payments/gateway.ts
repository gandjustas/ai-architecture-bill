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

export interface RefundRequest {
  /** Id of the original charge, as returned by `charge`. */
  providerPaymentId: string;
  amountKopecks: number;
  /** Same key on retries: the gateway must not refund twice. */
  idempotencyKey: string;
}

export type RefundResult =
  | { status: 'succeeded'; providerRefundId: string }
  | { status: 'failed'; reason: string };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: RefundRequest): Promise<RefundResult>;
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

  private readonly refunds = new Map<string, RefundResult>();

  /** Stub refunds always succeed; repeated idempotency keys return the first result. */
  async refund(request: RefundRequest): Promise<RefundResult> {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const previous = this.refunds.get(request.idempotencyKey);
    if (previous) return previous;
    if (!request.providerPaymentId.startsWith('stub_') || request.amountKopecks <= 0) {
      return { status: 'failed', reason: 'invalid_refund_request' };
    }
    const result: RefundResult = { status: 'succeeded', providerRefundId: `stub_refund_${randomUUID()}` };
    this.refunds.set(request.idempotencyKey, result);
    return result;
  }
}

export const paymentGateway: PaymentGateway = new StubPaymentGateway();
