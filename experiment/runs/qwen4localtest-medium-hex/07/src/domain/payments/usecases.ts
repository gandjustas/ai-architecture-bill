import {
  assertCardNumber,
  assertPayerEmail,
  createPayment,
  Payment,
  PaymentMethod,
} from './payment';
import { createRefund, Refund } from './refund';
import {
  PayPalGateway,
  PaymentGateway,
  PaymentRepository,
  RefundRepository,
} from './ports';
import { Actor, canViewPayments } from '../shared/actor';
import { BadRequestError, ForbiddenError, NotFoundError } from '../shared/errors';
import { Currency } from '../shared/currency';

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
    currency: Currency;
    cardNumber: string;
  }): Promise<Payment> {
    assertCardNumber(input.cardNumber);
    assertAmount(input.amountCents);
    const result = await this.gateway.charge(input);
    const payment = createPayment(
      {
        orderId: input.orderId,
        amountCents: input.amountCents,
        currency: input.currency,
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
    currency: Currency;
    payerEmail: string;
  }): Promise<Payment> {
    assertPayerEmail(input.payerEmail);
    assertAmount(input.amountCents);

    const session = await this.gateway.createPayment({
      orderId: input.orderId,
      amountCents: input.amountCents,
      currency: input.currency,
      payerEmail: input.payerEmail,
    });
    const result = await this.gateway.executePayment(session.id);

    const payment = createPayment(
      {
        orderId: input.orderId,
        amountCents: input.amountCents,
        currency: input.currency,
        method: 'paypal' satisfies PaymentMethod,
        details: input.payerEmail,
      },
      result.approved,
    );
    await this.payments.save(payment);
    return payment;
  }
}

/**
 * Refunds the approved payment of an order through the same provider
 * that was used for payment (card gateway or PayPal gateway).
 */
export class RefundPaymentUseCase {
  constructor(
    private readonly cardGateway: PaymentGateway,
    private readonly payPalGateway: PayPalGateway,
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
  ) {}

  async execute(input: { orderId: string; reason: string }): Promise<Refund> {
    if (typeof input.reason !== 'string' || !input.reason.trim()) {
      throw new BadRequestError('Cancellation reason is required for a refund');
    }
    const payments = await this.payments.findByOrder(input.orderId);
    const approved = payments.filter((payment) => payment.status === 'approved');
    if (approved.length === 0) {
      throw new NotFoundError(`No approved payment found for order ${input.orderId}`);
    }
    // Refund the latest approved payment.
    const payment = approved[approved.length - 1];

    if (payment.method === 'card') {
      await this.cardGateway.refund({
        paymentId: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
      });
    } else {
      await this.payPalGateway.refundPayment({
        paymentId: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
      });
    }

    const refund = createRefund({
      paymentId: payment.id,
      orderId: input.orderId,
      amountCents: payment.amountCents,
      currency: payment.currency,
      method: payment.method,
      reason: input.reason.trim(),
    });
    await this.refunds.save(refund);
    return refund;
  }
}

/**
 * Lists all payments. Available to support staff and administrators.
 * Support may only VIEW payments: refunds happen exclusively as part of
 * cancelling an order (owner or administrator), which support cannot do.
 */
export class ListPaymentsUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor): Promise<Payment[]> {
    if (!canViewPayments(actor)) {
      throw new ForbiddenError('Only support staff and administrators can view payments');
    }
    return this.payments.findAll();
  }
}