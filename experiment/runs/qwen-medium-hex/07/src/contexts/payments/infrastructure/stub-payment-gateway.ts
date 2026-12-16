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
  private readonly charges = new Set<string>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    if (request.amountKopecks <= 0) {
      return { approved: false, declineReason: 'Invalid amount' };
    }
    if (request.card.number.endsWith('0000')) {
      return { approved: false, declineReason: 'Card declined by issuing bank' };
    }
    const transactionId = `CH-${randomUUID()}`;
    this.charges.add(transactionId);
    return { approved: true, transactionId };
  }

  async refund(request: CardRefundRequest): Promise<CardRefundResult> {
    if (!this.charges.has(request.transactionId)) {
      return { approved: false, declineReason: 'Unknown or already refunded transaction' };
    }
    this.charges.delete(request.transactionId);
    return { approved: true };
  }
}
