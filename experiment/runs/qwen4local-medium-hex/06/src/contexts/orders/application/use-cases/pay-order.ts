import { Order } from '../../domain/order';
import { OrderRepository, PaymentClient, PaymentMethod } from '../ports';
import { NotFoundError, ForbiddenError, ConflictError, DomainError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface PayOrderInput {
  orderId: string;
  userId: string;
  /** Способ оплаты выбирает покупатель: карта или PayPal. */
  method: PaymentMethod;
  cardNumber?: string;
  paypalEmail?: string;
}

const METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Use case: оплата заказа. Покупатель выбирает способ оплаты;
 * платёж проводится через порт PaymentClient (адаптер контекста payments).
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
    if (order.status !== 'pending_payment') {
      throw new ConflictError(`Заказ уже в статусе «${order.status}» и не может быть оплачен`);
    }
    // Бизнес-правило домена: заказ нельзя оплатить, если сумма меньше минимальной
    // для валюты заказа (100 RUB / 2 USD / 2 EUR).
    order.assertMeetsMinimumPayment();

    const method = this.resolveMethod(input.method);
    if (method === 'card' && !String(input.cardNumber ?? '').replace(/\s+/g, '')) {
      throw new DomainError('Для оплаты картой укажите номер карты');
    }
    if (method === 'paypal' && !EMAIL_RE.test(String(input.paypalEmail ?? '').trim())) {
      throw new DomainError('Для оплаты через PayPal укажите корректный email аккаунта');
    }

    const result = await this.deps.paymentClient.charge({
      orderId: order.id,
      userId: input.userId,
      amountKopecks: order.totalKopecks,
      // Платёж проходит в валюте заказа.
      currency: order.currency,
      method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });
    if (!result.success) {
      throw new DomainError(result.reason ?? 'Платёж отклонён');
    }

    order.confirmPayment();
    await this.deps.orders.save(order);

    const event: DomainEvent = {
      type: 'orders.order_paid',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId: order.userId, totalKopecks: order.totalKopecks, method },
    };
    await this.deps.events.publish(event);

    return order;
  }

  private resolveMethod(method: unknown): PaymentMethod {
    if (!METHODS.includes(method as PaymentMethod)) {
      throw new DomainError('Способ оплаты должен быть «card» или «paypal»');
    }
    return method as PaymentMethod;
  }
}
