import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Clock, EventPublisher, IdGenerator } from '../../../shared/domain/ports';
import { Card, Payment } from '../../domain/Payment';
import { PAYMENT_SUCCEEDED, PaymentSucceeded } from '../events';
import { CardPaymentGateway, OrderPort, PaymentRepository } from '../ports/ports';

export interface PayOrderCommand {
  orderId: string;
  card: { number: string; expMonth: number; expYear: number; cvc: string };
}
export interface PaymentDto {
  id: string; orderId: string; amountKopecks: number; status: string; cardLast4: string;
}

export class PayOrder {
  constructor(
    private payments: PaymentRepository, private gateway: CardPaymentGateway, private orders: OrderPort,
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
  ) {}

  async execute(actor: Actor, cmd: PayOrderCommand): Promise<PaymentDto> {
    const order = await this.orders.getOrderForPayment(cmd.orderId);
    if (order.userId !== actor.userId) throw new ForbiddenError('Можно оплачивать только свои заказы');
    if (!order.payable || (await this.payments.hasSucceededForOrder(order.orderId))) {
      throw new ConflictError('Заказ не ожидает оплаты');
    }
    const now = this.clock.now();
    const card = Card.create(cmd.card, now);
    const result = await this.gateway.charge({
      amountKopecks: order.amountKopecks, card, reference: order.orderId,
    });

    const payment = Payment.create({
      id: this.ids.next(), orderId: order.orderId, userId: actor.userId,
      amountKopecks: order.amountKopecks, status: result.success ? 'succeeded' : 'failed',
      cardLast4: card.last4, transactionId: result.success ? result.transactionId : null,
      failureReason: result.success ? null : result.reason, createdAt: now,
    });
    await this.payments.insert(payment);

    if (!result.success) throw new ValidationError(`Платёж отклонён: ${result.reason}`);

    const event: PaymentSucceeded = {
      type: PAYMENT_SUCCEEDED, occurredAt: now, orderId: order.orderId, paymentId: payment.id,
    };
    await this.events.publish(event); // orders подписан и переведёт заказ в paid
    return { id: payment.id, orderId: payment.orderId, amountKopecks: payment.amountKopecks,
      status: payment.status, cardLast4: payment.cardLast4 };
  }
}
