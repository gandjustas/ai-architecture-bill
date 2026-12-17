import { Order } from '../../domain/order';
import { OrderRepository, PaymentClient, PaymentMethod } from '../ports';
import { NotFoundError, ForbiddenError, ConflictError, DomainError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface PayOrderInput {
  orderId: string;
  userId: string;
  /**
   * Сумма платежа в копейках. Заказ можно оплачивать частями; если сумма
   * не указана, оплачивается весь остаток до полной оплаты заказа.
   */
  amountKopecks?: number;
  /** Способ оплаты выбирает покупатель; разные части заказа могут
   * оплачиваться разными способами. */
  method: PaymentMethod;
  cardNumber?: string;
  paypalEmail?: string;
}

const METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Use case: оплата заказа (возможно частями, несколькими платежами).
 * Платёж проводится через порт PaymentClient (адаптер контекста payments).
 * Заказ считается оплаченным, когда сумма успешных платежей не меньше
 * суммы заказа после скидки; переплата запрещена.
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
    // Бизнес-правило домена: минимальная сумма заказа после скидки
    // (100 RUB / 2 USD / 2 EUR).
    order.assertMeetsMinimumPayment();

    const method = this.resolveMethod(input.method);
    if (method === 'card' && !String(input.cardNumber ?? '').replace(/\s+/g, '')) {
      throw new DomainError('Для оплаты картой укажите номер карты');
    }
    if (method === 'paypal' && !EMAIL_RE.test(String(input.paypalEmail ?? '').trim())) {
      throw new DomainError('Для оплаты через PayPal укажите корректный email аккаунта');
    }

    // Сколько уже оплачено успешными платежами (в копейках валюты заказа).
    const { amountKopecks: paidKopecks } = await this.deps.paymentClient.getPaidAmount({
      orderId: order.id,
    });
    const remaining = order.totalKopecks - paidKopecks;
    if (remaining <= 0) {
      throw new ConflictError('Заказ уже оплачен полностью');
    }

    // Сумма текущего платежа: по умолчанию — весь остаток.
    let amount = input.amountKopecks;
    if (amount === undefined) amount = remaining;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new DomainError('Сумма платежа должна быть положительным целым числом копеек');
    }
    if (amount > remaining) {
      throw new DomainError(
        `Переплата запрещена: остаток к оплате ${remaining} коп., запрошено ${amount} коп.`
      );
    }

    const result = await this.deps.paymentClient.charge({
      orderId: order.id,
      userId: input.userId,
      amountKopecks: amount,
      // Платёж проходит в валюте заказа.
      currency: order.currency,
      // Платёж наследует регион доставки заказа (для фильтрации видимости).
      region: order.deliveryRegion,
      method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });
    if (!result.success) {
      throw new DomainError(result.reason ?? 'Платёж отклонён');
    }

    const newPaidKopecks = paidKopecks + amount;
    const fullyPaid = newPaidKopecks >= order.totalKopecks;

    if (fullyPaid) {
      // Заказ считается оплаченным, когда сумма успешных платежей достаточна.
      order.confirmPayment();
      await this.deps.orders.save(order);
    }

    const event: DomainEvent = {
      type: fullyPaid ? 'orders.order_paid' : 'orders.order_partially_paid',
      occurredAt: new Date(),
      payload: {
        orderId: order.id,
        userId: input.userId,
        amountKopecks: amount,
        method,
        paidKopecks: newPaidKopecks,
        totalKopecks: order.totalKopecks,
      },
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
