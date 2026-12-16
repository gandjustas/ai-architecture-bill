import { randomUUID } from 'node:crypto';
import { PaypalGateway, PaypalPaymentRequest, PaypalPaymentResult } from '../domain/ports';

/** PayPal account that the stub gateway always declines. */
export const DECLINED_PAYPAL_ACCOUNT = 'declined@example.com';

/**
 * PayPal gateway stub, deliberately shaped like PayPal and not like the card
 * gateway: it authenticates a PayPal account (email) instead of a card number
 * and returns a capture id instead of a card transaction id. A real adapter
 * would drive PayPal's create-approval/capture flow here.
 */
export class StubPaypalGateway implements PaypalGateway {
  async pay(request: PaypalPaymentRequest): Promise<PaypalPaymentResult> {
    if (request.accountEmail === DECLINED_PAYPAL_ACCOUNT) {
      return { status: 'failed', reason: 'account_declined' };
    }
    return { status: 'succeeded', captureId: `PAYPAL-${randomUUID()}` };
  }
}
