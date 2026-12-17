import {
  assertCardNumber,
  assertPayerEmail,
  createPayment,
  Payment,
  PaymentMethod,
} from './payment';
import { createRefund, Refund, RefundItem } from './refund';
import {
  PayPalGateway,
  OrdersGateway,
  PaymentGateway,
  PaymentRepository,
  RefundRepository,
} from './ports';
import { Actor, canViewPayments } from '../shared/actor';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../shared/errors';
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
 * Sum of successful (approved) payments of an order, in minor units.
 */
export class GetPaidAmountUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(input: { orderId: string }): Promise<number> {
    const payments = await this.payments.findByOrder(input.orderId);
    return payments
      .filter((payment) => payment.status === 'approved')
      .reduce((sum, payment) => sum + payment.amountCents, 0);
  }
}

/**
 * Distributes a refund amount across the approved payments of an order:
 * each provider refund takes at most the amount of its payment until the
 * requested total is covered. Every provider refund is recorded; the
 * returned items are attached to the first record of the operation.
 */
async function distributeRefund(
  deps: { cardGateway: PaymentGateway; payPalGateway: PayPalGateway; refunds: RefundRepository },
  approved: Payment[],
  amountCents: number,
  orderId: string,
  reason: string,
  items: RefundItem[],
): Promise<Refund[]> {
  let remaining = amountCents;
  const refunds: Refund[] = [];
  let first = true;
  for (const payment of approved) {
    if (remaining <= 0) {
      break;
    }
    const part = Math.min(remaining, payment.amountCents);
    if (payment.method === 'card') {
      await deps.cardGateway.refund({
        paymentId: payment.id,
        amountCents: part,
        currency: payment.currency,
      });
    } else {
      await deps.payPalGateway.refundPayment({
        paymentId: payment.id,
        amountCents: part,
        currency: payment.currency,
      });
    }
    const refund = createRefund({
      paymentId: payment.id,
      orderId,
      amountCents: part,
      currency: payment.currency,
      method: payment.method,
      reason,
      items: first ? items : [],
    });
    await deps.refunds.save(refund);
    refunds.push(refund);
    remaining -= part;
    first = false;
  }
  return refunds;
}

async function approvedPaymentsOf(
  payments: PaymentRepository,
  orderId: string,
): Promise<Payment[]> {
  const rows = await payments.findByOrder(orderId);
  return rows.filter((payment) => payment.status === 'approved');
}

async function sumRefunded(refunds: RefundRepository, orderId: string): Promise<number> {
  const existing = await refunds.findByOrder(orderId);
  return existing.reduce((sum, refund) => sum + refund.amountCents, 0);
}

/**
 * Refunds the remaining paid amount of an order (what is left after any
 * earlier partial refunds) when the order is cancelled. Each provider
 * refund is performed through the provider the payment was made with.
 */
export class RefundPaymentUseCase {
  constructor(
    private readonly cardGateway: PaymentGateway,
    private readonly payPalGateway: PayPalGateway,
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
  ) {}

  async execute(input: { orderId: string; reason: string }): Promise<Refund[]> {
    if (typeof input.reason !== 'string' || !input.reason.trim()) {
      throw new BadRequestError('Cancellation reason is required for a refund');
    }
    const approved = await approvedPaymentsOf(this.payments, input.orderId);
    if (approved.length === 0) {
      throw new NotFoundError(`No approved payment found for order ${input.orderId}`);
    }

    // Never refund more than the buyer actually paid: earlier partial
    // refunds reduce the amount left for the cancellation refund.
    const paid = approved.reduce((sum, payment) => sum + payment.amountCents, 0);
    const remaining = paid - (await sumRefunded(this.refunds, input.orderId));
    if (remaining <= 0) {
      return [];
    }
    return distributeRefund(
      { cardGateway: this.cardGateway, payPalGateway: this.payPalGateway, refunds: this.refunds },
      approved,
      remaining,
      input.orderId,
      input.reason.trim(),
      [],
    );
  }
}

/**
 * Refunds a positive amount of a paid order WITHOUT cancelling it, e.g.
 * when staff returns selected order positions. The amount is distributed
 * across the approved payments. Several refunds are allowed per order as
 * long as their total does not exceed the paid amount.
 */
export class RefundAmountUseCase {
  constructor(
    private readonly cardGateway: PaymentGateway,
    private readonly payPalGateway: PayPalGateway,
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
  ) {}

  async execute(input: {
    orderId: string;
    amountCents: number;
    reason?: string;
    items?: RefundItem[];
  }): Promise<Refund[]> {
    assertAmount(input.amountCents);
    if (input.amountCents <= 0) {
      throw new BadRequestError('Refund amount must be positive');
    }
    const approved = await approvedPaymentsOf(this.payments, input.orderId);
    if (approved.length === 0) {
      throw new NotFoundError(`No approved payment found for order ${input.orderId}`);
    }

    const paid = approved.reduce((sum, payment) => sum + payment.amountCents, 0);
    const alreadyRefunded = await sumRefunded(this.refunds, input.orderId);
    if (input.amountCents > paid - alreadyRefunded) {
      throw new ConflictError(
        `Refund exceeds the remaining paid amount (${paid - alreadyRefunded} available)`,
      );
    }

    return distributeRefund(
      { cardGateway: this.cardGateway, payPalGateway: this.payPalGateway, refunds: this.refunds },
      approved,
      input.amountCents,
      input.orderId,
      typeof input.reason === 'string' ? input.reason.trim() : '',
      input.items ?? [],
    );
  }
}

/**
 * Quantities of order positions already returned through earlier refunds.
 */
export class GetRefundedQuantitiesUseCase {
  constructor(private readonly refunds: RefundRepository) {}

  async execute(input: { orderId: string }): Promise<RefundItem[]> {
    const refunds = await this.refunds.findByOrder(input.orderId);
    const quantities = new Map<string, number>();
    for (const refund of refunds) {
      for (const item of refund.items) {
        quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
      }
    }
    return [...quantities.entries()].map(([productId, quantity]) => ({ productId, quantity }));
  }
}

/**
 * Lists payments. Administrators see all payments; support staff see only
 * payments of orders belonging to their region. Support may only VIEW
 * payments: refunds happen exclusively through cancelling an order, which
 * support cannot do.
 */
export class ListPaymentsUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersGateway,
  ) {}

  async execute(actor: Actor): Promise<Payment[]> {
    if (!canViewPayments(actor)) {
      throw new ForbiddenError('Only support staff and administrators can view payments');
    }
    const payments = await this.payments.findAll();
    if (actor.role === 'admin') {
      return payments;
    }
    // Support: keep only payments whose order is in the actor's region.
    const regions = await this.orders.getDeliveryRegions(payments.map((payment) => payment.orderId));
    return payments.filter((payment) => regions.get(payment.orderId) === actor.region);
  }
}