import {
  ChargeRequest,
  ChargeResult,
  PaymentGateway,
} from '../application/ports/payment-gateway';

/** Test stub: cards ending in 0000 are declined, everything else is approved. */
export class StubPaymentGateway implements PaymentGateway {
  async charge(request: ChargeRequest): Promise<ChargeResult> {
    if (request.amountKopecks <= 0) {
      return { approved: false, declineReason: 'Invalid amount' };
    }
    if (request.card.number.endsWith('0000')) {
      return { approved: false, declineReason: 'Card declined by issuing bank' };
    }
    return { approved: true };
  }
}
