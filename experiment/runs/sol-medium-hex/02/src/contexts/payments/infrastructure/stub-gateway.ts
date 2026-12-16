import type { CardCharge, CardGateway, CardRefund, ChargeResult } from '../application/ports.js';

export class StubCardGateway implements CardGateway {
  async charge({ orderId, cardToken }: CardCharge): Promise<ChargeResult> {
    if (cardToken !== 'stub-approved') {
      return { approved: false };
    }
    return { approved: true, reference: `stub-${orderId}` };
  }

  async refund({ chargeReference, idempotencyKey }: CardRefund): Promise<{ reference: string }> {
    return { reference: `card-${idempotencyKey}-${chargeReference}` };
  }
}
