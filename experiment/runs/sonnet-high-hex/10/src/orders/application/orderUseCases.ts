import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/kernel/errors';
import { Clock, DomainEvent, EventBus, IdGenerator, TransactionManager } from '../../shared/kernel/ports';
import { Currency } from '../../shared/kernel/money';
import { Permission, Principal, assertCan, can, canInRegion } from '../../shared/kernel/principal';
import { Region } from '../../shared/kernel/region';
import { DeliveryAddress, DeliveryAddressInput } from '../domain/DeliveryAddress';
import { ItemRefundStatus, Order, OrderStatus, ReturnedItem, payoutOf } from '../domain/Order';
import { DiscountRule } from '../domain/pricing';
import { OrdersApi, PayableOrder } from '../public-api';
import {
  ORDER_CANCELLED,
  ORDER_ITEMS_REFUND_REQUESTED,
  ORDER_REFUND_REQUESTED,
  OrderCancelled,
  OrderItemsRefundRequested,
  OrderRefundRequested,
} from '../public-events';
import { CartRepository, CatalogGateway, OrderRepository } from './ports';

export interface OrderItemView {
  productId: string;
  productName: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
  /** Сколько штук уже возвращено (возвратами за позиции). */
  returnedQuantity: number;
}

export interface ItemRefundView {
  id: string;
  items: ReturnedItem[];
  /** Стоимость возвращаемых позиций с учётом скидки заказа. */
  amountKopecks: number;
  /** Сколько денег реально возвращено покупателю по этому возврату. */
  refundedKopecks: number;
  reason: string;
  status: ItemRefundStatus;
  failureReason: string | null;
  requestedBy: string;
  createdAt: string;
  completedAt: string | null;
}

export interface OrderView {
  id: string;
  customerId: string;
  status: OrderStatus;
  /** Адрес доставки, указанный при оформлении. */
  deliveryAddress: DeliveryAddress;
  /** Регион заказа (регион доставки): определяет, какие сотрудники видят заказ и управляют им. */
  region: Region;
  /** Валюта заказа; суммы в минимальных единицах этой валюты. */
  currency: Currency;
  /** Сумма позиций до скидки. */
  subtotalKopecks: number;
  discountKopecks: number;
  discountPercent: number;
  /** Применённый промокод; null - не указан. */
  promoCode: string | null;
  /** Какая скидка применена (большая из возможных); null - скидки нет. */
  discountRule: DiscountRule | null;
  /** Итог к оплате - сумма после скидки: именно её платят и возвращают. */
  totalKopecks: number;
  /** Сумма успешных платежей. Заказ оплачен (PAID), когда она достигает totalKopecks. */
  paidKopecks: number;
  /** Сумма платежей, которые проводятся прямо сейчас. */
  pendingKopecks: number;
  /** Сколько осталось оплатить (итог - успешные платежи). */
  remainingKopecks: number;
  /** Сколько денег возвращено покупателю (возвраты за позиции и при отмене). Деньги у нас: paidKopecks - refundedKopecks. */
  refundedKopecks: number;
  /** Возвраты за часть позиций (без отмены заказа); по заказу их может быть несколько. */
  itemRefunds: ItemRefundView[];
  /** Минимальная сумма (после скидки), с которой заказ можно оплатить. */
  minimumPayableKopecks: number;
  items: OrderItemView[];
  createdAt: string;
  paidAt: string | null;
  /** Когда началась сборка (после этого отмена невозможна); null - сборка не начата. */
  assemblyStartedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

export function toOrderView(order: Order): OrderView {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    deliveryAddress: order.deliveryAddress,
    region: order.region,
    currency: order.currency,
    subtotalKopecks: order.subtotalKopecks,
    discountKopecks: order.discountKopecks,
    discountPercent: order.discountPercent,
    promoCode: order.promoCode,
    discountRule: order.discountRule,
    totalKopecks: order.totalKopecks,
    paidKopecks: order.paidKopecks,
    pendingKopecks: order.pendingKopecks,
    remainingKopecks: order.remainingKopecks,
    refundedKopecks: order.refundedKopecks,
    itemRefunds: order.itemRefunds.map((r) => ({
      id: r.id,
      items: [...r.items],
      amountKopecks: r.amountKopecks,
      refundedKopecks: r.refundedKopecks,
      reason: r.reason,
      status: r.status,
      failureReason: r.failureReason,
      requestedBy: r.requestedBy,
      createdAt: r.createdAt.toISOString(),
      completedAt: r.completedAt?.toISOString() ?? null,
    })),
    minimumPayableKopecks: order.minimumPayableKopecks,
    items: order.items.map((i) => ({
      productId: i.productId,
      productName: i.productName,
      unitPriceKopecks: i.unitPriceKopecks,
      quantity: i.quantity,
      lineTotalKopecks: i.unitPriceKopecks * i.quantity,
      returnedQuantity: order.returnedQuantity(i.productId),
    })),
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    assemblyStartedAt: order.assemblyStartedAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancellationReason: order.cancellationReason,
  };
}

/**
 * Смотреть заказ может владелец, а также менеджер и администратор (право orders:view-all) - но только
 * если заказ из их региона (регион доставки заказа = регион сотрудника).
 */
function assertCanView(principal: Principal, order: Order): void {
  if (order.customerId !== principal.userId && !canInRegion(principal, 'orders:view-all', order.region)) {
    throw new ForbiddenError('You do not have access to this order');
  }
}

/**
 * Отменять заказ может владелец или администратор (право orders:cancel-any), причём администратор - только заказы
 * своего региона. Менеджер заказы не отменяет (у него нет такого права), только просматривает.
 */
function assertCanCancel(principal: Principal, order: Order): void {
  if (order.customerId !== principal.userId && !canInRegion(principal, 'orders:cancel-any', order.region)) {
    throw new ForbiddenError('Only the order owner or an administrator of the order region can cancel this order');
  }
}

/** Действие сотрудника над заказом (сборка, доставка): право обязательно и действует только в регионе заказа. */
function assertCanActInRegion(principal: Principal, permission: Permission, order: Order, message: string): void {
  assertCan(principal, permission, message);
  if (!canInRegion(principal, permission, order.region)) {
    throw new ForbiddenError('This order belongs to another region');
  }
}

/** Оформление заказа из корзины: списание остатков, создание заказа и очистка корзины - одной транзакцией. */
export class Checkout {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  /**
   * deliveryAddress - адрес доставки, который покупатель обязан указать при оформлении; из него берётся регион заказа.
   * promoCode - необязательный промокод (например SALE20).
   */
  execute(principal: Principal, input: { deliveryAddress: DeliveryAddressInput; promoCode?: string }): Promise<OrderView> {
    return this.tx.run(async () => {
      const cart = await this.carts.findByCustomerId(principal.userId);
      if (cart.isEmpty()) throw new ValidationError('Cart is empty');

      const reserved = await this.catalog.reserve(cart.lines);
      const order = Order.place({
        id: this.ids.next(),
        customerId: principal.userId,
        deliveryAddress: input.deliveryAddress,
        items: reserved.map((r) => ({
          productId: r.productId,
          productName: r.name,
          unitPriceKopecks: r.unitPriceKopecks,
          currency: r.currency,
          quantity: r.quantity,
        })),
        promoCode: input.promoCode, // скидку (объёмную или по промокоду) считает домен: Order.place -> calculatePrice
        createdAt: this.clock.now(),
      });
      await this.orders.save(order);

      cart.clear();
      await this.carts.save(cart);
      return toOrderView(order);
    });
  }
}

/**
 * Отмена заказа.
 *  - не оплачен: сразу отменяется, остатки возвращаются на склад;
 *  - оплачен (полностью или частично, несколькими платежами): заказ переходит в REFUND_IN_PROGRESS и публикуется
 *    событие orders.order-refund-requested. Контекст payments возвращает ВСЕ успешные платежи, каждый - тем же
 *    провайдером, которым платили, после чего orders отменяет заказ и возвращает остатки (см. PaymentEventHandlers).
 *    Если хоть один возврат отклонён, заказ не отменяется (уже возвращённое вычитается из оплаченной суммы);
 *  - сборка уже началась / доставлен / уже отменён / идёт оплата: отказ (409).
 * Причина отмены обязательна, её указывает отменяющий; она сохраняется в заказе и уходит в возврат (payments)
 * и в уведомление (notifications).
 * Об окончательной отмене публикуется orders.order-cancelled (на него подписан контекст notifications).
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly events: EventBus,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, orderId: string, input: { reason: string }): Promise<OrderView> {
    const outcome = await this.tx.run(async (): Promise<{ order: Order; event: DomainEvent; refund: boolean }> => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      assertCanCancel(principal, order);

      const now = this.clock.now();
      if (order.requiresRefundOnCancel) {
        // Оплачен полностью или частично: возвращаются все успешные платежи
        order.requestRefund(input.reason); // бросает, если сборка уже началась или причина пуста
        await this.orders.save(order);
        const event: OrderRefundRequested = {
          type: ORDER_REFUND_REQUESTED,
          occurredAt: now,
          orderId: order.id,
          customerId: order.customerId,
          // Возвращаем все деньги, которые сейчас у нас: оплачено минус уже возвращённое возвратами за позиции
          amountKopecks: order.heldKopecks,
          currency: order.currency,
          reason: order.cancellationReason as string,
        };
        return { order, event, refund: true };
      }

      order.cancel(now, input.reason); // для недопустимых статусов (в т.ч. сборка начата) бросает ConflictError
      await this.orders.save(order);
      // На склад возвращаются только позиции, которые остались у покупателя (возвращённые уже вернулись при возврате)
      await this.catalog.release(order.unreturnedItems());
      const event: OrderCancelled = {
        type: ORDER_CANCELLED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        currency: order.currency,
        refundedKopecks: order.refundedKopecks,
        reason: order.cancellationReason as string,
      };
      return { order, event, refund: false };
    });

    // События публикуются после коммита: обработчики видят уже сохранённое состояние
    await this.events.publish(outcome.event);
    if (!outcome.refund) return toOrderView(outcome.order);

    const updated = await this.orders.findById(orderId);
    if (!updated || updated.status !== 'CANCELLED') {
      throw new ConflictError(
        'Not all payments could be refunded by the payment providers; the order is not cancelled, repeat the cancellation to refund the rest',
        'REFUND_FAILED',
      );
    }
    return toOrderView(updated);
  }
}

/**
 * Возврат денег за часть позиций заказа без его отмены (менеджер или администратор, только заказы своего региона).
 *  - сумма считается по возвращаемым позициям с учётом скидки заказа (Order.requestItemRefund);
 *  - по одному заказу возвратов может быть несколько, в сумме они не больше оплаченного;
 *  - возврат создаётся в заказе (PENDING) и публикуется orders.order-items-refund-requested: контекст payments
 *    распределяет сумму по успешным платежам заказа и возвращает деньги каждым провайдером;
 *  - по результату (PaymentEventHandlers) позиции считаются возвращёнными и возвращаются на склад, либо возврат
 *    помечается неудавшимся и позиции остаются за покупателем (запрос получает 409 ITEMS_REFUND_FAILED).
 */
export class RefundOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly events: EventBus,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(
    principal: Principal,
    orderId: string,
    input: { items: ReturnedItem[]; reason: string },
  ): Promise<OrderView> {
    const message = 'Only a manager or an administrator can refund items of an order';
    assertCan(principal, 'orders:refund-items', message);

    const { refundId, event } = await this.tx.run(async () => {
      // Блокировка заказа сериализует возвраты, отмену и оплату: два возврата не пройдут параллельно
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      assertCanActInRegion(principal, 'orders:refund-items', order, message);

      const now = this.clock.now();
      const refund = order.requestItemRefund({
        id: this.ids.next(),
        items: input.items,
        reason: input.reason,
        requestedBy: principal.userId,
        at: now,
      });
      const payout = payoutOf(refund);
      if (payout === 0) {
        // Деньгами возвращать нечего (нулевая цена или сумма уже возвращена прежними попытками): позиции возвращаем сразу
        order.completeItemRefund(refund.id, 0, now);
        await this.orders.save(order);
        await this.catalog.release([...refund.items]);
        return { refundId: refund.id, event: null };
      }
      await this.orders.save(order);
      const requested: OrderItemsRefundRequested = {
        type: ORDER_ITEMS_REFUND_REQUESTED,
        occurredAt: now,
        orderId: order.id,
        itemRefundId: refund.id,
        customerId: order.customerId,
        amountKopecks: payout,
        currency: order.currency,
        reason: refund.reason,
      };
      return { refundId: refund.id, event: requested };
    });

    // Событие публикуется после коммита: payments видит уже сохранённый возврат в состоянии PENDING
    if (event) await this.events.publish(event);

    const updated = await this.orders.findById(orderId);
    const refund = updated?.itemRefunds.find((r) => r.id === refundId);
    if (!updated || !refund || refund.status !== 'SUCCEEDED') {
      throw new ConflictError(
        `The refund was not completed by the payment providers${refund?.failureReason ? ` (${refund.failureReason})` : ''}; the items stay with the customer`,
        'ITEMS_REFUND_FAILED',
      );
    }
    return toOrderView(updated);
  }
}

/** Начало сборки (менеджер, администратор). С этого момента заказ нельзя отменить - ни оплаченный, ни неоплаченный. */
export class StartOrderAssembly {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(principal: Principal, orderId: string): Promise<OrderView> {
    assertCan(principal, 'orders:start-assembly', 'Only a manager or an administrator can start order assembly');
    return this.tx.run(async () => {
      // Блокировка строки заказа сериализует начало сборки и отмену: выиграет только одна из операций
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      // Сотрудник работает только с заказами своего региона
      assertCanActInRegion(principal, 'orders:start-assembly', order, 'Only a manager or an administrator can start order assembly');
      order.startAssembly(this.clock.now());
      await this.orders.save(order);
      return toOrderView(order);
    });
  }
}

/** Отметка «доставлен» - только администратор. После неё отменить заказ нельзя. */
export class MarkOrderDelivered {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(principal: Principal, orderId: string): Promise<OrderView> {
    assertCan(principal, 'orders:deliver', 'Only an administrator can mark an order as delivered');
    return this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      assertCanActInRegion(principal, 'orders:deliver', order, 'Only an administrator can mark an order as delivered');
      order.markDelivered(this.clock.now());
      await this.orders.save(order);
      return toOrderView(order);
    });
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new NotFoundError('Order not found');
    assertCanView(principal, order);
    return toOrderView(order);
  }
}

/**
 * Покупатель (и поддержка) видят свои заказы. Менеджер и администратор - заказы своего региона (плюс свои собственные,
 * если сами что-то заказывали); сотрудник без региона видит только свои. Заказов других регионов в списке нет.
 */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal): Promise<OrderView[]> {
    const own = await this.orders.findByCustomerId(principal.userId);
    if (!can(principal, 'orders:view-all') || principal.region === null) return own.map(toOrderView);

    const ofRegion = await this.orders.findByRegion(principal.region);
    const byId = new Map([...own, ...ofRegion].map((order) => [order.id, order] as const));
    return [...byId.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(toOrderView);
  }
}

/** Реализация публичного контракта контекста orders для payments. */
export class OrdersFacade implements OrdersApi {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
  ) {}

  beginPayment(orderId: string, payerId: string, amountKopecks?: number): Promise<PayableOrder> {
    return this.tx.run(async () => {
      // Блокировка строки заказа сериализует параллельные платежи: остаток считается без гонок, переплаты не будет
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      if (order.customerId !== payerId) throw new ForbiddenError('This order belongs to another customer');

      const amount = order.startPayment(amountKopecks);
      await this.orders.save(order);
      return { orderId: order.id, amountKopecks: amount, currency: order.currency, region: order.region };
    });
  }
}
