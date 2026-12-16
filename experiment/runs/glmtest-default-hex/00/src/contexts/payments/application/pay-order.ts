import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { Payment, validateCardNumber } from '../domain/payment';
import { OrderPaymentPort, PayableOrderStatus, PaymentGateway, PaymentRepository } from '../domain/ports';

export interface PayOrderResult {
  payment: Payment;
  orderStatus: PayableOrderStatus;
}

/**
 * Use case: pay a pending order with a card through the payment gateway.
 * The payment record is stored regardless of the gateway outcome; the order
 * becomes "paid" only after a successful charge.
 */
export class PayOrder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly orders: OrderPaymentPort,
  ) {}

  async execute(
    actor: Actor,
    input: { orderId: unknown; cardNumber: unknown },
  ): Promise<PayOrderResult> {
    const orderId = requireUuid(input.orderId, 'orderId');
    const cardNumber = validateCardNumber(input.cardNumber);

    const order = await this.orders.getOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }
    if (order.status === 'paid') {
      throw new ConflictError('order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('order is cancelled and cannot be paid');
    }

    const result = await this.gateway.charge({
      orderId,
      amountKopecks: order.totalKopecks,
      cardNumber,
    });

    const payment: Payment = {
      id: randomUUID(),
      orderId,
      status: result.status,
      amountKopecks: order.totalKopecks,
      transactionId: result.status === 'succeeded' ? result.transactionId : null,
      failureReason: result.status === 'failed' ? result.reason : null,
      createdAt: new Date(),
    };
    await this.payments.save(payment);

    if (result.status === 'succeeded') {
      await this.orders.markPaid(orderId);
    }

    return {
      payment,
      orderStatus: result.status === 'succeeded' ? 'paid' : order.status,
    };
  }
}
