import { Currency } from '../../../shared/domain/currency';
import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Clock, EventPublisher, IdGenerator, TransactionManager } from '../../../shared/domain/ports';
import { Order } from '../../domain/Order';
import { DeliveryAddress, DeliveryAddressInput } from '../../domain/DeliveryAddress';
import { canCancelOrder, canDeliver, canReturnItems, canStartAssembly, canViewOrder, isRegionalStaff } from '../../domain/policy';
import { ORDER_CANCELLED, ORDER_ITEMS_RETURNED, OrderCancelled, OrderItemsReturned } from '../events';
import { CartRepository, CatalogPort, CustomerNotifier, OrderRepository } from '../ports/ports';

export interface OrderDto {
  id: string; userId: string; status: string; totalKopecks: number; currency: Currency; createdAt: string;
  assemblyStarted: boolean; cancellationReason: string | null;
  subtotalKopecks: number; discountKopecks: number; promoCode: string | null;
  deliveryAddress: DeliveryAddress; refundedKopecks: number;
  lines: { productId: string; name: string; unitPriceKopecks: number; currency: Currency; quantity: number; returnedQuantity: number }[];
}
export const toOrderDto = (o: Order): OrderDto => ({
  id: o.id, userId: o.userId, status: o.status, totalKopecks: o.totalKopecks, currency: o.currency,
  createdAt: o.createdAt.toISOString(),
  assemblyStarted: o.assemblyStarted, cancellationReason: o.cancellationReason,
  subtotalKopecks: o.subtotalKopecks, discountKopecks: o.discountKopecks, promoCode: o.promoCode,
  deliveryAddress: o.deliveryAddress, refundedKopecks: o.refundedKopecks, lines: o.lines.map(l => ({ ...l })),
});

/** Оформление заказа из корзины: снимок цен, списание остатков, очистка корзины — одна транзакция. */
export class Checkout {
  constructor(
    private carts: CartRepository, private orders: OrderRepository, private catalog: CatalogPort,
    private tx: TransactionManager, private ids: IdGenerator, private clock: Clock,
  ) {}

  execute(actor: Actor, deliveryAddress: DeliveryAddressInput, promoCode?: string): Promise<OrderDto> {
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      if (cart.isEmpty()) throw new ValidationError('Корзина пуста');
      const items = cart.list();
      const products = new Map((await this.catalog.getProducts(items.map(i => i.productId))).map(p => [p.id, p]));
      const lines = items.map(i => {
        const p = products.get(i.productId);
        if (!p) throw new NotFoundError(`Товар ${i.productId} больше не доступен`);
        return { productId: p.id, name: p.name, unitPriceKopecks: p.priceKopecks, currency: p.currency, quantity: i.quantity };
      });
      await this.catalog.reserve(items); // бросит ConflictError при нехватке остатка -> откат
      const order = Order.place({ id: this.ids.next(), userId: actor.userId, lines, promoCode, deliveryAddress, now: this.clock.now() });
      await this.orders.insert(order);
      cart.clear();
      await this.carts.save(cart);
      return toOrderDto(order);
    });
  }
}

/**
 * Отмена заказа до доставки. Остатки возвращаются на склад; если заказ был оплачен,
 * после фиксации транзакции публикуется OrderCancelled — payments создаст возврат
 * через того же провайдера. Покупателю уходит уведомление.
 */
export class CancelOrder {
  constructor(
    private orders: OrderRepository, private catalog: CatalogPort,
    private tx: TransactionManager, private clock: Clock,
    private events: EventPublisher, private notifier: CustomerNotifier,
  ) {}

  async execute(actor: Actor, orderId: string, reason: string): Promise<OrderDto> {
    let wasPaid = false;
    const dto = await this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !canViewOrder(actor, order)) throw new NotFoundError('Заказ не найден');
      if (!canCancelOrder(actor, order)) throw new ForbiddenError('Отменять заказ может владелец или администратор региона заказа');
      wasPaid = order.status === 'paid';
      order.cancel(this.clock.now(), reason);
      // уже возвращённые позиции вернулись на склад при частичном возврате
      await this.catalog.release(order.unreturnedItems());
      await this.orders.update(order);
      return toOrderDto(order);
    });

    const event: OrderCancelled = {
      type: ORDER_CANCELLED, occurredAt: this.clock.now(), orderId: dto.id, userId: dto.userId,
      wasPaid, amountKopecks: dto.totalKopecks, reason: dto.cancellationReason ?? reason,
    };
    await this.events.publish(event);
    await this.notifier.notify(dto.userId, `Заказ ${dto.id} отменён`,
      `Причина отмены: ${event.reason}. Если по заказу были платежи (в том числе частичные), ` +
      'деньги будут возвращены тем же способом, которым вы платили.');
    return dto;
  }
}

/** Администратор отмечает заказ доставленным (после этого отмена невозможна). */
export class MarkOrderDelivered {
  constructor(private orders: OrderRepository, private tx: TransactionManager,
    private clock: Clock, private notifier: CustomerNotifier) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const dto = await this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order) throw new NotFoundError('Заказ не найден');
      if (!canDeliver(actor, order)) throw new ForbiddenError();
      order.markDelivered(this.clock.now());
      await this.orders.update(order);
      return toOrderDto(order);
    });
    await this.notifier.notify(dto.userId, `Заказ ${dto.id} доставлен`, 'Ваш заказ доставлен.');
    return dto;
  }
}

/**
 * Частичный возврат: менеджер/администратор региона возвращает деньги за часть позиций, не отменяя заказ.
 * Позиции возвращаются на склад в той же транзакции; деньги возвращает payments по событию
 * (распределяя сумму по платежам заказа).
 */
export class ReturnOrderItems {
  constructor(
    private orders: OrderRepository, private catalog: CatalogPort, private tx: TransactionManager,
    private clock: Clock, private events: EventPublisher,
  ) {}

  async execute(actor: Actor, orderId: string, items: { productId: string; quantity: number }[], reason: string):
    Promise<{ order: OrderDto; refundKopecks: number }> {
    if (!reason || !reason.trim()) throw new ValidationError('Укажите причину возврата');
    let refundKopecks = 0;
    const order = await this.tx.run(async () => {
      const o = await this.orders.findByIdForUpdate(orderId);
      if (!o || !canViewOrder(actor, o)) throw new NotFoundError('Заказ не найден');
      if (!canReturnItems(actor, o)) throw new ForbiddenError('Возврат доступен менеджеру или администратору региона заказа');
      refundKopecks = o.returnItems(items, this.clock.now());
      await this.catalog.release(items);
      await this.orders.update(o);
      return toOrderDto(o);
    });
    if (refundKopecks > 0) {
      const event: OrderItemsReturned = {
        type: ORDER_ITEMS_RETURNED, occurredAt: this.clock.now(), orderId: order.id, userId: order.userId,
        amountKopecks: refundKopecks, currency: order.currency, reason: reason.trim(),
      };
      await this.events.publish(event);
    }
    return { order, refundKopecks };
  }
}

/** Менеджер/администратор начинает сборку заказа; с этого момента отмена невозможна. */
export class StartOrderAssembly {
  constructor(private orders: OrderRepository, private tx: TransactionManager, private clock: Clock) {}

  execute(actor: Actor, orderId: string): Promise<OrderDto> {
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order) throw new NotFoundError('Заказ не найден');
      if (!canStartAssembly(actor, order)) throw new ForbiddenError();
      order.startAssembly(this.clock.now());
      await this.orders.update(order);
      return toOrderDto(order);
    });
  }
}

/** Реакция на событие payments: возврат средств выполнен. */
export class NotifyRefund {
  constructor(private orders: OrderRepository, private notifier: CustomerNotifier) {}
  async execute(orderId: string, amountKopecks: number, currency: Currency, reason: string): Promise<void> {
    const order = await this.orders.findById(orderId);
    if (!order) return;
    await this.notifier.notify(order.userId, `Возврат по заказу ${order.id}`,
      `Возвращено ${(amountKopecks / 100).toFixed(2)} ${currency}. Причина: ${reason}`);
  }
}

export class ListOrders {
  constructor(private orders: OrderRepository) {}
  async execute(actor: Actor): Promise<OrderDto[]> {
    const list = isRegionalStaff(actor)
      ? await this.orders.findForStaff(actor.userId, actor.region as string)
      : await this.orders.findByUser(actor.userId);
    return list.map(toOrderDto);
  }
}

export class GetOrder {
  constructor(private orders: OrderRepository) {}
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');
    if (!canViewOrder(actor, order)) throw new ForbiddenError();
    return toOrderDto(order);
  }
}

/** Реакция на событие payments: заказ оплачен. */
export class MarkOrderPaid {
  constructor(private orders: OrderRepository, private tx: TransactionManager, private clock: Clock) {}
  execute(orderId: string): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order) throw new NotFoundError('Заказ не найден');
      order.markPaid(this.clock.now());
      await this.orders.update(order);
    });
  }
}
