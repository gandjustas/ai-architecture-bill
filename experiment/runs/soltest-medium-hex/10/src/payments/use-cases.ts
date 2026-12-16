import { AppError } from '../shared/errors';
import type { PaymentPort, PaymentRequest, RefundRequest } from './contract';
import type { CardGateway, PayPalGateway, PaymentsRepository } from './ports';

export class Payments implements PaymentPort {
  constructor(
    private readonly cards: CardGateway,
    private readonly paypal: PayPalGateway,
    private readonly repository: PaymentsRepository,
  ) {}

  async charge(input: PaymentRequest): Promise<void> {
    const reference = input.method === 'card' ? await this.cards.charge(input) : await this.paypal.capture(input);
    if (reference === null) {
      const provider = input.method === 'card' ? 'Card' : 'PayPal';
      throw new AppError('PAYMENT_DECLINED', `${provider} payment declined`);
    }

    await this.repository.insert({
      id: input.paymentId,
      orderId: input.orderId,
      amountMinorUnits: input.amountMinorUnits,
      currency: input.currency,
      method: input.method,
      reference,
    });
  }

  async refund({ refundId, orderId, amountMinorUnits, reason }: RefundRequest): Promise<void> {
    const payments = await this.repository.listRefundableByOrderId(orderId);
    const available = payments.reduce((sum, payment) => sum + payment.refundableMinorUnits, 0);
    if (amountMinorUnits > available) {
      throw new AppError('REFUND_EXCEEDS_PAID', 'Refund exceeds the remaining paid amount');
    }
    let remaining = amountMinorUnits;
    for (const payment of payments) {
      if (remaining === 0) break;
      const { currency } = payment;
      const amount = Math.min(remaining, payment.refundableMinorUnits);
      const gateway = payment.method === 'card' ? this.cards : this.paypal;
      const reference = await gateway.refund({
        refundId, paymentReference: payment.reference, amountMinorUnits: amount, currency, reason,
      });
      await this.repository.insertRefund({
        refundId, paymentId: payment.id, orderId, amountMinorUnits: amount, currency, reference, reason,
      });
      remaining -= amount;
    }
  }
}
