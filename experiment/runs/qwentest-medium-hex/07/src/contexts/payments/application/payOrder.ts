import { randomUUID } from 'node:crypto';
import { Actor } from '../../../shared/actor';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PaymentDeclinedError,
} from '../../../shared/errors';
import { Currency } from '../../../shared/currency';
import { Transactor } from '../../../shared/transaction';
import {
  assertPayableAmount,
  parsePaymentMethod,
  Payment,
  validateCardNumber,
  validatePayerId,
} from '../domain/payment';
import { CardPaymentGateway, OrdersPort, PaymentRepository, PaypalGateway } from './ports';

export interface PayOrderResult {
  payment: Payment;
  orderStatus: 'paid';
}

export interface PayOrderInput {
  method?: unknown;
  cardNumber?: unknown;
  payerId?: unknown;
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
    const order = await this.orders.findOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== actor.userId && actor.role !== 'admin') {
      throw new ForbiddenError('order belongs to another user');
    }
    if (order.status !== 'pending') {
      throw new ConflictError(`order is ${order.status} and cannot be paid`);
    }
    assertPayableAmount(order.totalKopecks, order.currency);

    const { approved, providerRef } =
      method === 'card'
        ? await this.chargeCard(input.cardNumber, order.totalKopecks, order.currency)
        : await this.chargePaypal(input.payerId, order.id, order.totalKopecks, order.currency);

    const payment: Payment = {
      id: randomUUID(),
      orderId: order.id,
      method,
      providerRef,
      amountKopecks: order.totalKopecks,
      currency: order.currency,
      status: approved ? 'succeeded' : 'declined',
      createdAt: new Date(),
    };

    await this.transactor.run(async () => {
      await this.payments.create(payment);
      if (approved) {
        await this.orders.markPaid(order.id);
      }
    });

    if (!approved) {
      throw new PaymentDeclinedError('payment was declined by the gateway');
    }
    return { payment, orderStatus: 'paid' };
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
