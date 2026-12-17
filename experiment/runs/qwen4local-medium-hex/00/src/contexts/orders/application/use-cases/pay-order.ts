import { Order } from '../../domain/order';
import { OrderRepository, PaymentClient } from '../ports';
import { NotFoundError, ForbiddenError, ConflictError, DomainError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface PayOrderInput {
  orderId: string;
  userId: string;
  cardNumber: string;
}

/**
 * Use case: оплата заказа картой через платёжный шлюз (порт PaymentClient).
 * Доменный статус меняется только после успешного ответа шлюза.
 */
export class PayOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      paymentClient: PaymentClient;
      events: EventPublisher;
    }
  ) {}

  async execute(input: PayOrderInput): Promise<Order> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new NotFoundError('Заказ не найден');
    if (order.userId !== input.userId) {
      throw new ForbiddenError('Можно оплатить только свой заказ');
    }
    if (!order.canBeCancelled) {
      throw new ConflictError(`Заказ уже в статусе «${order.status}» и не может быть оплачен`);
    }
    if (!input.cardNumber || !/^\d+$/.test(String(input.cardNumber).replace(/\s+/g, ''))) {
      throw new DomainError('Некорректный номер карты');
    }

    const result = await this.deps.paymentClient.charge({
      orderId: order.id,
      userId: input.userId,
      amountKopecks: order.totalKopecks,
      cardNumber: input.cardNumber,
    });
    if (!result.success) {
      throw new DomainError(result.reason ?? 'Платёж отклонён');
    }

    order.confirmPayment();
    await this.deps.orders.save(order);

    const event: DomainEvent = {
      type: 'orders.order_paid',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId: order.userId, totalKopecks: order.totalKopecks },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
