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
      orderId: input.orderId,
      amountMinorUnits: input.amountMinorUnits,
      currency: input.currency,
      method: input.method,
      reference,
    });
  }

  async refund(orderId: string, reason: string): Promise<void> {
    const payment = await this.repository.findByOrderId(orderId);
    if (!payment) throw new Error(`Payment for order ${orderId} is missing`);

    const { amountMinorUnits, currency } = payment;
    const gateway = payment.method === 'card' ? this.cards : this.paypal;
    const reference = await gateway.refund({
      paymentReference: payment.reference,
      amountMinorUnits,
      currency,
      reason,
    });
    await this.repository.insertRefund({ orderId, amountMinorUnits, currency, reference, reason });
  }
}
