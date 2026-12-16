import { randomUUID } from 'node:crypto';
import {
  CardChargeRequest,
  CardChargeResult,
  CardPaymentGateway,
  CardRefundRequest,
  CardRefundResult,
} from '../domain/ports';

/** Card number that the stub gateway always declines (Stripe-style test card). */
export const DECLINED_CARD_NUMBER = '4000000000000002';

/**
 * Card gateway stub. Every structurally valid card is approved except the
 * designated declined number; refunds of captured payments always succeed.
 * A real adapter would talk to an acquirer here.
 */
export class StubCardPaymentGateway implements CardPaymentGateway {
  async charge(request: CardChargeRequest): Promise<CardChargeResult> {
    if (request.cardNumber === DECLINED_CARD_NUMBER) {
      return { status: 'failed', reason: 'card_declined' };
    }
    return { status: 'succeeded', transactionId: `stub-${randomUUID()}` };
  }

  async refund(request: CardRefundRequest): Promise<CardRefundResult> {
    return { status: 'succeeded', refundId: `stub-refund-${randomUUID()}` };
  }
}
