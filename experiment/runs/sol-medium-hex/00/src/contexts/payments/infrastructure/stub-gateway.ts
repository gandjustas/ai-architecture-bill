import type { CardCharge, CardGateway, ChargeResult } from '../application/ports.js';

export class StubCardGateway implements CardGateway {
  async charge({ orderId, cardToken }: CardCharge): Promise<ChargeResult> {
    if (cardToken !== 'stub-approved') {
      return { approved: false };
    }
    return { approved: true, reference: `stub-${orderId}` };
  }
}
