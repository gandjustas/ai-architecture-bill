import { randomUUID } from 'node:crypto';
import { Actor } from '../../../shared/actor';
import { Currency } from '../../../shared/currency';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PaymentDeclinedError,
} from '../../../shared/errors';
import { Transactor } from '../../../shared/transaction';
import {
  assertPayableAmount,
  parsePaymentAmount,
  parsePaymentMethod,
  Payment,
  validateCardNumber,
  validatePayerId,
} from '../domain/payment';
import { CardPaymentGateway, OrdersPort, PaymentRepository, PaypalGateway } from './ports';

export interface PayOrderResult {
  payment: Payment;
  orderStatus: 'pending' | 'paid';
  paidKopecks: number;
  remainingKopecks: number;
}

export interface PayOrderInput {
  method?: unknown;
  cardNumber?: unknown;
  payerId?: unknown;
  amountKopecks?: unknown;
}

export class PayOrder {
  constructor(
    private readonly orders: OrdersPort,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly payments: PaymentRepository,
    private readonly transactor: Transactor,
  ) {}

  async execute(actor: Actor, orderId: string, input: PayOrderInput): Promise<PayOrderResult> {
    const method = parsePaymentMethod(input.method ?? 'card');
    const requestedAmount = parsePaymentAmount(input.amountKopecks);

    const result = await this.transactor.run(async () => {
      const order = await this.orders.findOrderForUpdate(orderId);
      if (!order) {
        throw new NotFoundError('order not found');
      }
      if (order.userId !== actor.userId) {
        if (actor.role !== 'admin' || order.deliveryRegion !== actor.region) {
          throw new ForbiddenError('order belongs to another user');
        }
      }
      if (order.status !== 'pending') {
        throw new ConflictError(`order is ${order.status} and cannot be paid`);
      }
      assertPayableAmount(order.totalKopecks, order.currency);

      const successful = await this.payments.listSuccessfulByOrder(order.id);
      const paidKopecks = successful.reduce((sum, p) => sum + p.amountKopecks, 0);
      const remainingKopecks = order.totalKopecks - paidKopecks;
      const amount = requestedAmount ?? remainingKopecks;
      if (amount > remainingKopecks) {
        throw new ConflictError(
          `payment amount ${amount} exceeds the remaining order total ${remainingKopecks}`,
        );
      }

      const { approved, providerRef } =
        method === 'card'
          ? await this.chargeCard(input.cardNumber, amount, order.currency)
          : await this.chargePaypal(input.payerId, order.id, amount, order.currency);

      const payment: Payment = {
        id: randomUUID(),
        orderId: order.id,
        method,
        providerRef,
        amountKopecks: amount,
        currency: order.currency,
        status: approved ? 'succeeded' : 'declined',
        createdAt: new Date(),
      };
      await this.payments.create(payment);

      const newPaid = paidKopecks + (approved ? amount : 0);
      const fullyPaid = newPaid >= order.totalKopecks;
      if (approved && fullyPaid) {
        await this.orders.markPaid(order.id);
      }
      return {
        payment,
        orderStatus: (fullyPaid ? 'paid' : 'pending') as 'paid' | 'pending',
        paidKopecks: newPaid,
        remainingKopecks: order.totalKopecks - newPaid,
      };
    });

    if (result.payment.status === 'declined') {
      throw new PaymentDeclinedError('payment was declined by the gateway');
    }
    return result;
  }

  private async chargeCard(
    cardNumber: unknown,
    amountKopecks: number,
    currency: Currency,
  ): Promise<{ approved: boolean; providerRef: string }> {
    validateCardNumber(cardNumber);
    const { approved, transactionId } = await this.cardGateway.charge({
      cardNumber,
      amountKopecks,
      currency,
    });
    return { approved, providerRef: approved ? transactionId : '' };
  }

  private async chargePaypal(
    payerId: unknown,
    orderId: string,
    amountKopecks: number,
    currency: Currency,
  ): Promise<{ approved: boolean; providerRef: string }> {
    validatePayerId(payerId);
    const created = await this.paypalGateway.createPayment({
      amountKopecks,
      currency,
      description: `Order ${orderId}`,
    });
    const executed = await this.paypalGateway.executePayment({
      paypalPaymentId: created.paypalPaymentId,
      payerId,
    });
    const approved = executed.state === 'approved';
    return { approved, providerRef: approved ? created.paypalPaymentId : '' };
  }
}
