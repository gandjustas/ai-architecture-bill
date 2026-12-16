import { randomUUID } from 'node:crypto';
import { Actor } from '../../../shared/actor';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PaymentDeclinedError,
} from '../../../shared/errors';
import { Transactor } from '../../../shared/transaction';
import { Payment, validateCardNumber } from '../domain/payment';
import { OrdersPort, PaymentGateway, PaymentRepository } from './ports';

export interface PayOrderResult {
  payment: Payment;
  orderStatus: 'paid';
}

export class PayOrder {
  constructor(
    private readonly orders: OrdersPort,
    private readonly gateway: PaymentGateway,
    private readonly payments: PaymentRepository,
    private readonly transactor: Transactor,
  ) {}

  async execute(actor: Actor, orderId: string, input: { cardNumber: unknown }): Promise<PayOrderResult> {
    validateCardNumber(input.cardNumber);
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

    const { approved } = await this.gateway.charge({
      cardNumber: input.cardNumber,
      amountKopecks: order.totalKopecks,
    });
    const payment: Payment = {
      id: randomUUID(),
      orderId: order.id,
      amountKopecks: order.totalKopecks,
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
}
