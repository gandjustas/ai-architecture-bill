import type { CardGateway, PaymentRefunds, PayPalOrdersApi, RefundPaymentRequest } from './ports.js';

export class RefundPayment implements PaymentRefunds {
  constructor(
    private readonly cards: CardGateway,
    private readonly paypal: PayPalOrdersApi,
  ) {}

  async refund(input: RefundPaymentRequest): Promise<string> {
    const requestId = `refund-${input.orderId}`;
    if (input.method === 'card') {
      const refund = await this.cards.refund({
        chargeReference: input.paymentReference,
        amountKopecks: input.amountKopecks,
        idempotencyKey: requestId,
      });
      return refund.reference;
    }

    const refund = await this.paypal.refundCapture(input.paymentReference, { requestId });
    return refund.refundId;
  }
}
