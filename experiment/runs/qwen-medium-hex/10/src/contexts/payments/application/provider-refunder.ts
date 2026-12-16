import { ConflictError } from '../../../shared/domain/errors';
import { toMajorUnits } from '../../../shared/domain/money';
import { Payment } from '../domain/payment';
import { PaymentGateway } from './ports/payment-gateway';
import { PayPalGateway } from './ports/paypal-gateway';

export class ProviderRefunder {
  constructor(
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway
  ) {}

  refund(
    payment: Payment,
    amountKopecks: number
  ): Promise<{ approved: boolean; declineReason?: string }> {
    if (!payment.providerReference) {
      throw new ConflictError('Payment has no provider reference, cannot refund');
    }
    if (payment.method === 'card') {
      return this.cardGateway.refund({
        transactionId: payment.providerReference,
        amountKopecks,
        currency: payment.currency,
      });
    }
    return this.paypalGateway.refundPayment({
      saleId: payment.providerReference,
      amount: toMajorUnits(amountKopecks),
      currency: payment.currency,
    });
  }
}
