import { randomUUID } from 'crypto';
import { ChargeResult } from '../application/ports';

/** Stub card processor API: approves everything except the well-known test "decline" card. */
export class StubPaymentGateway {
  static readonly DECLINE_CARD = '4000000000000002';
  readonly refunds: string[] = [];
  async charge(req: { amountCents: number; card: { number: string } }): Promise<ChargeResult> {
    if (req.card.number === StubPaymentGateway.DECLINE_CARD) {
      return { success: false, reference: null, reason: 'card declined' };
    }
    return { success: true, reference: `stub_${randomUUID()}`, reason: null };
  }
  async refund(reference: string): Promise<string> {
    this.refunds.push(reference);
    return `stub_refund_${randomUUID()}`;
  }
}
