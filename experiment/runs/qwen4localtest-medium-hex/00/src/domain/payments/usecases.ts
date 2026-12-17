import { assertCardNumber, createPayment, Payment } from './payment';
import { PaymentGateway, PaymentRepository } from './ports';

/**
 * Charges a card through the payment gateway and records the payment.
 * This use case is what other contexts reach through the PaymentService port.
 */
export class ChargeCardUseCase {
  constructor(
    private readonly gateway: PaymentGateway,
    private readonly payments: PaymentRepository,
  ) {}

  async execute(input: {
    orderId: string;
    amountCents: number;
    cardNumber: string;
  }): Promise<Payment> {
    assertCardNumber(input.cardNumber);
    if (typeof input.amountCents !== 'number' || !Number.isInteger(input.amountCents) || input.amountCents < 0) {
      throw new Error('amountCents must be a non-negative integer');
    }
    const result = await this.gateway.charge(input);
    const payment = createPayment(input, result.approved);
    await this.payments.save(payment);
    return payment;
  }
}