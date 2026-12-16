import type { CardCharge, CardGateway, CardRefund, ChargeResult } from '../application/ports.js';

export class StubCardGateway implements CardGateway {
  async charge({ orderId, paymentId, cardToken, currency }: CardCharge): Promise<ChargeResult> {
    if (cardToken !== 'stub-approved') {
      return { approved: false };
    }
    return { approved: true, reference: `stub-${currency}-${orderId}-${paymentId}` };
  }

  async refund({ chargeReference, idempotencyKey, currency }: CardRefund): Promise<{ reference: string }> {
    return { reference: `card-${currency}-${idempotencyKey}-${chargeReference}` };
  }
}
