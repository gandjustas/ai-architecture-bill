import { AppError } from '../shared/errors';
import type { PaymentPort, PaymentRequest } from './contract';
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

  async refundAll(orderId: string, reason: string): Promise<void> {
    const payments = await this.repository.listByOrderId(orderId);
    if (payments.length === 0) throw new Error(`Payments for order ${orderId} are missing`);

    for (const payment of payments) {
      const { amountMinorUnits, currency } = payment;
      const gateway = payment.method === 'card' ? this.cards : this.paypal;
      const reference = await gateway.refund({ paymentReference: payment.reference, amountMinorUnits, currency, reason });
      await this.repository.insertRefund({ paymentId: payment.id, orderId, amountMinorUnits, currency, reference, reason });
    }
  }
}
