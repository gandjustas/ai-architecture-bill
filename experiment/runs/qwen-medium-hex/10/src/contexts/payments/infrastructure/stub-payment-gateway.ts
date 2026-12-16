import { randomUUID } from 'node:crypto';
import {
  CardRefundRequest,
  CardRefundResult,
  ChargeRequest,
  ChargeResult,
  PaymentGateway,
} from '../application/ports/payment-gateway';

/** Test stub: cards ending in 0000 are declined, everything else is approved. */
export class StubPaymentGateway implements PaymentGateway {
  private readonly chargeRemaining = new Map<string, number>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    if (request.amountKopecks <= 0) {
      return { approved: false, declineReason: 'Invalid amount' };
    }
    if (request.card.number.endsWith('0000')) {
      return { approved: false, declineReason: 'Card declined by issuing bank' };
    }
    const transactionId = `CH-${randomUUID()}`;
    this.chargeRemaining.set(transactionId, request.amountKopecks);
    return { approved: true, transactionId };
  }

  async refund(request: CardRefundRequest): Promise<CardRefundResult> {
    const remaining = this.chargeRemaining.get(request.transactionId);
    if (remaining === undefined || request.amountKopecks <= 0 || request.amountKopecks > remaining) {
      return { approved: false, declineReason: 'Unknown transaction or refund exceeds its remaining amount' };
    }
    this.chargeRemaining.set(request.transactionId, remaining - request.amountKopecks);
    return { approved: true };
  }
}
