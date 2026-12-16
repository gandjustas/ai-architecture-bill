import { Actor, assertCan, can } from '../../shared/domain/actor';
import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/domain/errors';
import { Money, MoneyDto } from '../../shared/domain/money';
import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { normalizeCancellationReason, Order } from '../domain/order';
import { assertKnownPromoCode, normalizePromoCode } from '../domain/discountPolicy';
import {
  ORDER_ASSEMBLY_STARTED,
  ORDER_CANCELLED,
  ORDER_DELIVERED,
  ORDER_PAID,
  ORDER_PLACED,
  OrderAssemblyStartedEvent,
  OrderCancelledEvent,
  OrderDeliveredEvent,
  OrderPaidEvent,
  OrderPlacedEvent,
} from '../contracts';
import { CartRepository, CatalogGateway, OrderRepository } from './ports';
import { OrderView, toOrderView } from './views';

const itemsOf = (order: Order) => order.lines.map((l) => ({ productId: l.productId, quantity: l.quantity }));

/** Оформление заказа из корзины со списанием остатков — одна транзакция. */
export class PlaceOrder {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  /** promoCode — необязательный промокод, который покупатель вводит при оформлении. */
  async execute(actor: Actor, promoCode?: string | null): Promise<OrderView> {
    // Неизвестный промокод отвергаем до резервирования остатков.
    const normalizedPromoCode = normalizePromoCode(promoCode);
    assertKnownPromoCode(normalizedPromoCode);
    const order = await this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId, { forUpdate: true });
      if (cart.isEmpty) {
        throw new ValidationError('Корзина пуста', 'CART_EMPTY');
      }
      const reserved = await this.catalog.reserve(cart.lines);
      const now = this.clock.now();
      const order = Order.place({
        id: this.ids.next(),
        customerId: actor.userId,
        lines: reserved.map((r) => ({
          productId: r.productId,
          productName: r.name,
          unitPrice: r.unitPrice,
          quantity: r.quantity,
        })),
        promoCode: normalizedPromoCode,
        now,
      });
      await this.orders.save(order);
      cart.clear();
      await this.carts.save(cart);

      const event: OrderPlacedEvent = {
        type: ORDER_PLACED,
        occurredAt: now,
        payload: { orderId: order.id, customerId: order.customerId, total: order.total.toDto(), items: itemsOf(order) },
      };
      await this.events.publish(event);
      return order;
    });
    return toOrderView(order);
  }
}

/**
 * Отмена заказа, пока не началась сборка: остатки возвращаются на склад, а для оплаченного
 * заказа событие OrderCancelled несёт данные для возврата денег (их выполняет payments).
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, reason: string): Promise<OrderView> {
    const cancellationReason = normalizeCancellationReason(reason);
    const order = await this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order || !order.canBeViewedBy(actor)) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      if (!order.canBeCancelledBy(actor)) {
        // Например, менеджер: заказ видит, но отменять чужие заказы может только администратор.
        throw new ForbiddenError('Отменять чужие заказы может только администратор', 'FORBIDDEN_ORDERS_CANCEL_ANY');
      }
      const now = this.clock.now();
      const { refunds } = order.cancel(cancellationReason, now);
      await this.orders.save(order);
      await this.catalog.release(itemsOf(order));

      const event: OrderCancelledEvent = {
        type: ORDER_CANCELLED,
        occurredAt: now,
        payload: {
          orderId: order.id,
          customerId: order.customerId,
          items: itemsOf(order),
          refunds: refunds.map((r) => ({ paymentId: r.paymentId, amount: r.amount.toDto() })),
          cancelledBy: { userId: actor.userId, role: actor.role },
          reason: cancellationReason,
        },
      };
      await this.events.publish(event);
      return order;
    });
    return toOrderView(order);
  }
}

/** Отметка «сборка начата» — право orders.start_assembly (менеджер, администратор). */
export class StartOrderAssembly {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<OrderView> {
    assertCan(actor, 'orders.start_assembly');
    const order = await this.tx.run(async () => {
      // Блокировка строки заказа: сборка и отмена не пройдут одновременно.
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      const now = this.clock.now();
      order.startAssembly(now);
      await this.orders.save(order);
      const event: OrderAssemblyStartedEvent = {
        type: ORDER_ASSEMBLY_STARTED,
        occurredAt: now,
        payload: { orderId: order.id, customerId: order.customerId },
      };
      await this.events.publish(event);
      return order;
    });
    return toOrderView(order);
  }
}

/** Отметка о доставке — право orders.mark_delivered (администратор). */
export class MarkOrderDelivered {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<OrderView> {
    assertCan(actor, 'orders.mark_delivered');
    const order = await this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      const now = this.clock.now();
      order.markDelivered(now);
      await this.orders.save(order);
      const event: OrderDeliveredEvent = {
        type: ORDER_DELIVERED,
        occurredAt: now,
        payload: { orderId: order.id, customerId: order.customerId },
      };
      await this.events.publish(event);
      return order;
    });
    return toOrderView(order);
  }
}

/** Покупатель (и поддержка) видит только свои заказы; менеджер и администратор — все. */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor): Promise<OrderView[]> {
    const orders = can(actor, 'orders.view_any')
      ? await this.orders.listAll()
      : await this.orders.listByCustomer(actor.userId);
    return orders.map(toOrderView);
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<OrderView> {
    const order = await this.orders.findById(orderId);
    if (!order || !order.canBeViewedBy(actor)) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    return toOrderView(order);
  }
}

/**
 * Засчитывает успешный платёж (полный или частичный) в оплату заказа. Вызывается
 * обработчиком события об успешной оплате (orders не знает о контексте payments напрямую).
 * Когда сумма платежей достигает суммы заказа, заказ становится PAID и публикуется OrderPaid.
 * Переплата здесь — последний рубеж: payments проверяет остаток до списания, и если
 * всё же пришла лишняя сумма, ошибка откатывает транзакцию вместе с фиксацией платежа.
 */
export class RecordOrderPayment {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async execute(orderId: string, paymentId: string, amount: MoneyDto): Promise<void> {
    await this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      const now = this.clock.now();
      const { completedPayment } = order.recordPayment(paymentId, Money.fromDto(amount), now);
      await this.orders.save(order);
      if (!completedPayment) return;

      const event: OrderPaidEvent = {
        type: ORDER_PAID,
        occurredAt: now,
        payload: {
          orderId: order.id,
          customerId: order.customerId,
          paymentIds: order.payments.map((p) => p.paymentId),
          total: order.total.toDto(),
        },
      };
      await this.events.publish(event);
    });
  }
}
