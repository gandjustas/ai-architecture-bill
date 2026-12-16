import { toPayPalAmount } from './paypal-amount.js';
import type { CardGateway, PaymentRefunds, PayPalOrdersApi, RefundPaymentRequest } from './ports.js';

export class RefundPayment implements PaymentRefunds {
  constructor(
    private readonly cards: CardGateway,
    private readonly paypal: PayPalOrdersApi,
  ) {}

  async refund(input: RefundPaymentRequest): Promise<string> {
    const paymentKey = `refund-${input.orderId}-${input.paymentId}`;
    const requestId = input.returnId === undefined ? paymentKey : `${paymentKey}-${input.returnId}`;
    if (input.method === 'card') {
      const refund = await this.cards.refund({
        chargeReference: input.paymentReference,
        amountMinor: input.amountMinor,
        currency: input.currency,
        idempotencyKey: requestId,
        reason: input.reason,
      });
      return refund.reference;
    }

    const refund = await this.paypal.refundCapture(input.paymentReference, {
      requestId,
      amount: toPayPalAmount(input),
      reason: input.reason,
    });
    return refund.refundId;
  }
}
