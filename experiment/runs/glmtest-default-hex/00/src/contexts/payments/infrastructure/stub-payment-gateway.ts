import { randomUUID } from 'node:crypto';
import { PaymentGateway, PaymentGatewayRequest, PaymentGatewayResult } from '../domain/ports';

/** Card number that the stub gateway always declines (Stripe-style test card). */
export const DECLINED_CARD_NUMBER = '4000000000000002';

/**
 * Payment gateway stub. Every structurally valid card is approved except the
 * designated declined number. A real adapter would talk to an acquirer here.
 */
export class StubPaymentGateway implements PaymentGateway {
  async charge(request: PaymentGatewayRequest): Promise<PaymentGatewayResult> {
    if (request.cardNumber === DECLINED_CARD_NUMBER) {
      return { status: 'failed', reason: 'card_declined' };
    }
    return { status: 'succeeded', transactionId: `stub-${randomUUID()}` };
  }
}
