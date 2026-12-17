import {
  assertCardNumber,
  assertPayerEmail,
  createPayment,
  Payment,
  PaymentMethod,
} from './payment';
import { PayPalGateway, PaymentGateway, PaymentRepository } from './ports';

function assertAmount(amountCents: unknown): void {
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents < 0) {
    throw new Error('amountCents must be a non-negative integer');
  }
}

/**
 * Charges a card through the card gateway and records the payment.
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
    assertAmount(input.amountCents);
    const result = await this.gateway.charge(input);
    const payment = createPayment(
      {
        orderId: input.orderId,
        amountCents: input.amountCents,
        method: 'card' satisfies PaymentMethod,
        details: input.cardNumber.slice(-4),
      },
      result.approved,
    );
    await this.payments.save(payment);
    return payment;
  }
}

/**
 * Pays via PayPal through the PayPal-style API:
 * creates a payment session, then executes it.
 */
export class PayWithPayPalUseCase {
  constructor(
    private readonly gateway: PayPalGateway,
    private readonly payments: PaymentRepository,
  ) {}

  async execute(input: {
    orderId: string;
    amountCents: number;
    payerEmail: string;
  }): Promise<Payment> {
    assertPayerEmail(input.payerEmail);
    assertAmount(input.amountCents);

    const session = await this.gateway.createPayment({
      orderId: input.orderId,
      amountCents: input.amountCents,
      payerEmail: input.payerEmail,
    });
    const result = await this.gateway.executePayment(session.id);

    const payment = createPayment(
      {
        orderId: input.orderId,
        amountCents: input.amountCents,
        method: 'paypal' satisfies PaymentMethod,
        details: input.payerEmail,
      },
      result.approved,
    );
    await this.payments.save(payment);
    return payment;
  }
}