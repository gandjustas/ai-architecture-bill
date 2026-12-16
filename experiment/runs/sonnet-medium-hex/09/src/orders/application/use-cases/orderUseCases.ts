import { Currency } from '../../../shared/domain/currency';
import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Clock, EventPublisher, IdGenerator, TransactionManager } from '../../../shared/domain/ports';
import { Order } from '../../domain/Order';
import { DeliveryAddress, DeliveryAddressInput } from '../../domain/DeliveryAddress';
import { canCancelOrder, canDeliver, canStartAssembly, canViewOrder, isRegionalStaff } from '../../domain/policy';
import { ORDER_CANCELLED, OrderCancelled } from '../events';
import { CartRepository, CatalogPort, CustomerNotifier, OrderRepository } from '../ports/ports';

export interface OrderDto {
  id: string; userId: string; status: string; totalKopecks: number; currency: Currency; createdAt: string;
  assemblyStarted: boolean; cancellationReason: string | null;
  subtotalKopecks: number; discountKopecks: number; promoCode: string | null;
  deliveryAddress: DeliveryAddress;
  lines: { productId: string; name: string; unitPriceKopecks: number; currency: Currency; quantity: number }[];
}
export const toOrderDto = (o: Order): OrderDto => ({
  id: o.id, userId: o.userId, status: o.status, totalKopecks: o.totalKopecks, currency: o.currency,
  createdAt: o.createdAt.toISOString(),
  assemblyStarted: o.assemblyStarted, cancellationReason: o.cancellationReason,
  subtotalKopecks: o.subtotalKopecks, discountKopecks: o.discountKopecks, promoCode: o.promoCode,
  deliveryAddress: o.deliveryAddress, lines: o.lines.map(l => ({ ...l })),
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
      await this.catalog.release(order.lines.map(l => ({ productId: l.productId, quantity: l.quantity })));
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
