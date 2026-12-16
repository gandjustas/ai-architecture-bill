import { Actor, assertCan, can } from '../../shared/domain/actor';
import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/domain/errors';
import { Money, MoneyDto } from '../../shared/domain/money';
import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { normalizeCancellationReason, Order } from '../domain/order';
import { assertKnownPromoCode, normalizePromoCode } from '../domain/discountPolicy';
import { createDeliveryAddress, DeliveryAddressInput } from '../domain/deliveryAddress';
import {
  ORDER_ASSEMBLY_STARTED,
  ORDER_CANCELLED,
  ORDER_DELIVERED,
  ORDER_ITEMS_RETURNED,
  ORDER_PAID,
  ORDER_PLACED,
  OrderAssemblyStartedEvent,
  OrderCancelledEvent,
  OrderDeliveredEvent,
  OrderItemsReturnedEvent,
  OrderPaidEvent,
  OrderPlacedEvent,
} from '../contracts';
import { CartRepository, CatalogGateway, OrderRepository } from './ports';
import { OrderView, toOrderView } from './views';

const itemsOf = (order: Order) => order.lines.map((l) => ({ productId: l.productId, quantity: l.quantity }));

export interface PlaceOrderCommand {
  deliveryAddress: DeliveryAddressInput;
  promoCode?: string | null;
}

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

  /**
   * deliveryAddress — адрес доставки (обязателен; его регион станет регионом доставки заказа),
   * promoCode — необязательный промокод. Оба покупатель вводит при оформлении.
   */
  async execute(actor: Actor, checkout: PlaceOrderCommand): Promise<OrderView> {
    // Адрес и промокод проверяем до резервирования остатков.
    const deliveryAddress = createDeliveryAddress(checkout.deliveryAddress);
    const normalizedPromoCode = normalizePromoCode(checkout.promoCode);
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
        deliveryAddress,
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
        // Например, менеджер: заказ своего региона видит, но отменять чужие заказы может только администратор.
        // Заказ чужого региона сюда не доходит — для персонала он «не найден».
        throw new ForbiddenError('Отменять чужие заказы может только администратор', 'FORBIDDEN_ORDERS_CANCEL_ANY');
      }
      const now = this.clock.now();
      // Уже возвращённые позиции и деньги не возвращаются второй раз.
      const { refunds, items } = order.cancel(cancellationReason, now);
      await this.orders.save(order);
      if (items.length > 0) {
        await this.catalog.release(items);
      }

      const event: OrderCancelledEvent = {
        type: ORDER_CANCELLED,
        occurredAt: now,
        payload: {
          orderId: order.id,
          customerId: order.customerId,
          items,
          refunds: refunds.map((r) => ({ paymentId: r.paymentId, amount: r.amount.toDto() })),
          deliveryRegion: order.deliveryRegion,
          cancelledBy: { userId: actor.userId, role: actor.role, region: actor.region },
          reason: cancellationReason,
        },
      };
      await this.events.publish(event);
      return order;
    });
    return toOrderView(order);
  }
}

export interface ReturnOrderItemsCommand {
  items: { productId: string; quantity: number }[];
  reason: string;
}

/**
 * Возврат части позиций без отмены заказа — право orders.return_items (менеджер,
 * администратор) в своём регионе доставки. Позиции возвращаются на склад, а событие
 * OrderItemsReturned несёт суммы к возврату по платежам (их выполняет payments
 * в той же транзакции).
 */
export class ReturnOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, command: ReturnOrderItemsCommand): Promise<OrderView> {
    assertCan(actor, 'orders.return_items');
    const order = await this.tx.run(async () => {
      // Блокировка строки заказа: параллельные возвраты и отмена не превысят оплаченное.
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order || !order.isInRegionOf(actor, 'orders.return_items')) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      const now = this.clock.now();
      const orderReturn = order.returnItems({
        returnId: this.ids.next(),
        items: command.items,
        reason: command.reason,
        initiatedBy: actor.userId,
        now,
      });
      await this.orders.save(order);
      await this.catalog.release(orderReturn.items.map((i) => ({ productId: i.productId, quantity: i.quantity })));

      const event: OrderItemsReturnedEvent = {
        type: ORDER_ITEMS_RETURNED,
        occurredAt: now,
        payload: {
          orderId: order.id,
          customerId: order.customerId,
          returnId: orderReturn.id,
          items: orderReturn.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
          amount: orderReturn.amount.toDto(),
          refunds: orderReturn.refunds.map((r) => ({ paymentId: r.paymentId, amount: r.amount.toDto() })),
          deliveryRegion: order.deliveryRegion,
          initiatedBy: { userId: actor.userId, role: actor.role, region: actor.region },
          reason: orderReturn.reason,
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
      // Заказ другого региона доставки сотрудник не видит — для него он «не найден».
      if (!order || !order.isInRegionOf(actor, 'orders.start_assembly')) {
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
      if (!order || !order.isInRegionOf(actor, 'orders.mark_delivered')) {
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

/**
 * Покупатель (и поддержка) видит только свои заказы; менеджер и администратор — заказы
 * своего региона доставки (и свои собственные покупки, где бы они ни доставлялись).
 */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor): Promise<OrderView[]> {
    const own = await this.orders.listByCustomer(actor.userId);
    if (!can(actor, 'orders.view_any') || actor.region === null) {
      return own.map(toOrderView);
    }
    const regional = await this.orders.listByDeliveryRegion(actor.region);
    const byId = new Map([...regional, ...own].map((order) => [order.id, order]));
    return [...byId.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(toOrderView);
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
