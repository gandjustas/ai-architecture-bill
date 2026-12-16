import { randomUUID } from 'crypto';
import { Currency } from '../../shared/domain/currency';
import { ChargeResult } from '../application/ports';

/** Stub card processor API: approves everything except the well-known test "decline" card. */
export class StubPaymentGateway {
  static readonly DECLINE_CARD = '4000000000000002';
  readonly charges: { amountCents: number; currency: Currency }[] = [];
  readonly refunds: { reference: string; amountCents: number; currency: Currency; reason: string }[] = [];
  async charge(req: { amountCents: number; currency: Currency; card: { number: string } }): Promise<ChargeResult> {
    this.charges.push({ amountCents: req.amountCents, currency: req.currency });
    if (req.card.number === StubPaymentGateway.DECLINE_CARD) {
      return { success: false, reference: null, reason: 'card declined' };
    }
    return { success: true, reference: `stub_${randomUUID()}`, reason: null };
  }
  async refund(reference: string, amountCents: number, currency: Currency, reason: string): Promise<string> {
    this.refunds.push({ reference, amountCents, currency, reason });
    return `stub_refund_${randomUUID()}`;
  }
}
