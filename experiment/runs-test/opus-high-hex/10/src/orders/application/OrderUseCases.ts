import { parseDeliveryAddress, type DeliveryAddressInput } from '../domain/DeliveryAddress';
import type { EventPublisher } from '../../shared/application/events';
import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';
import { OrderAccessPolicy } from '../domain/accessPolicy';
import { Order, parseCancellationReason, type PricedLine } from '../domain/Order';
import {
  EmptyCartError,
  OrderAssemblyForbiddenError,
  OrderCancellationForbiddenError,
  OrderDeliveryForbiddenError,
  OrderNotFoundError,
  OutOfStockError,
  ProductUnavailableError,
  RefundFailedError,
} from '../domain/errors';
import type { CartRepository, OrderRepository } from '../domain/repositories';
import { toOrderDto, type OrderDto } from './dto';
import { ORDER_CANCELLED, type OrderCancelled } from './events';
import { parsePromoCode } from '../domain/pricing';
import type { CatalogGateway, PaymentsGateway, StockLine } from './ports';

/** Оформляет заказ из корзины и списывает остатки — всё в одной транзакции. */
export class PlaceOrder {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, input: { promoCode?: string; deliveryAddress: DeliveryAddressInput }): Promise<OrderDto> {
    // Неизвестный промокод отклоняем до списания остатков.
    const promoCode = parsePromoCode(input.promoCode);
    // Адрес проверяем до резерва товара.
    const deliveryAddress = parseDeliveryAddress(input.deliveryAddress);
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      if (cart.isEmpty) throw new EmptyCartError();
      const stockLines: StockLine[] = cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity }));

      // Сначала списываем остатки: каталог блокирует строки товаров,
      // поэтому цены, прочитанные следом, согласованы со списанием.
      const reservation = await this.catalog.reserve(stockLines);
      if (!reservation.ok) {
        if (reservation.reason === 'not_found') throw new ProductUnavailableError(reservation.productId);
        throw new OutOfStockError(reservation.productId, reservation.requested, reservation.available);
      }

      const products = new Map((await this.catalog.getProducts(stockLines.map((l) => l.productId))).map((p) => [p.id, p]));
      const lines: PricedLine[] = cart.items.map((item) => {
        const product = products.get(item.productId);
        if (!product) throw new ProductUnavailableError(item.productId);
        return {
          productId: product.id,
          productName: product.name,
          unitPriceKopecks: product.priceKopecks,
          currency: product.currency,
          quantity: item.quantity,
        };
      });

      const order = Order.place({
        id: this.ids.next(),
        customerId: actor.userId,
        lines,
        promoCode,
        deliveryAddress,
        now: this.clock.now(),
      });
      await this.orders.save(order);
      cart.clear();
      await this.carts.save(cart);
      return toOrderDto(order);
    });
  }
}

/**
 * Отменяет заказ, сборка которого ещё не началась. Если заказ оплачен — сначала возвращает
 * деньги через того же провайдера. Остатки возвращаются на склад. Причину отмены передаёт
 * отменяющий — она попадает в возврат, в заказ и в уведомление. Всё в одной транзакции;
 * событие OrderCancelled уходит подписчикам (уведомление покупателю) после коммита.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly payments: PaymentsGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string, rawReason: string): Promise<OrderDto> {
    // Проверяем причину до обращения к провайдеру возврата.
    const reason = parseCancellationReason(rawReason);
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw new OrderNotFoundError(orderId);
      if (!order.canBeCancelledBy(actor)) throw new OrderCancellationForbiddenError(order.id);
      order.assertCancellable();
      const cancelledBy = order.isOwnedBy(actor) ? 'customer' : 'staff';

      const wasPaid = order.status === 'paid';
      const paidKopecks = order.paidKopecks;
      // Возвращаем каждый успешный платёж тем провайдером, которым платили. Если какой-то возврат отклонён,
      // транзакция откатывается целиком; повторная отмена безопасна — возвраты у провайдеров идемпотентны.
      const refunds: { refundId: string; paymentId: string; amountKopecks: number; currency: Currency; method: string }[] = [];
      // Уже возвращённое при возврате позиций повторно не возвращаем.
      for (const payment of order.refundableBalances.filter((b) => b.refundableKopecks > 0)) {
        const outcome = await this.payments.refund({
          orderId: order.id,
          paymentId: payment.paymentId,
          amountKopecks: payment.refundableKopecks,
          currency: order.currency,
          reason,
          requestedBy: actor,
        });
        if (!outcome.ok) throw new RefundFailedError(order.id, outcome.reason);
        refunds.push({
          refundId: outcome.refundId,
          paymentId: payment.paymentId,
          amountKopecks: outcome.amountKopecks,
          currency: outcome.currency,
          method: outcome.method,
        });
      }

      const now = this.clock.now();
      // Возвращённые раньше позиции уже на складе — возвращаем только оставшиеся у покупателя.
      const kept = order.keptLines;
      order.cancel({ now, reason, refunds });
      if (kept.length > 0) await this.catalog.release(kept);
      await this.orders.save(order);

      const event: OrderCancelled = {
        type: ORDER_CANCELLED,
        occurredAt: now.toISOString(),
        payload: {
          orderId: order.id,
          customerId: order.customerId,
          totalKopecks: order.totalKopecks,
          currency: order.currency,
          cancelledBy,
          reason,
          wasPaid,
          paidKopecks,
          refunds,
          items: order.lines.map((l) => ({ productName: l.productName, quantity: l.quantity })),
        },
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}

/** Менеджер или администратор своего региона начинает сборку заказа — после этого заказ отменить нельзя. */
export class StartOrderAssembly {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    if (!OrderAccessPolicy.mayStartAssembly(actor)) throw new OrderAssemblyForbiddenError();
    return this.tx.run(async () => {
      // Блокировка строки упорядочивает сборку и отмену: одна из них увидит результат другой.
      const order = await this.orders.findByIdForUpdate(orderId);
      // Заказ чужого региона сотрудник не видит — для него он неотличим от несуществующего.
      if (!order || !OrderAccessPolicy.canStartAssembly(actor, order.region)) throw new OrderNotFoundError(orderId);
      order.startAssembly(this.clock.now());
      await this.orders.save(order);
      return toOrderDto(order);
    });
  }
}

/** Администратор своего региона отмечает оплаченный заказ доставленным; после этого отменить его нельзя. */
export class MarkOrderDelivered {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    if (!OrderAccessPolicy.mayMarkDelivered(actor)) throw new OrderDeliveryForbiddenError();
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !OrderAccessPolicy.canMarkDelivered(actor, order.region)) throw new OrderNotFoundError(orderId);
      order.markDelivered(this.clock.now());
      await this.orders.save(order);
      return toOrderDto(order);
    });
  }
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor): Promise<OrderDto[]> {
    // Свои заказы видит каждый; менеджер и администратор — ещё и все заказы своего региона.
    const orders = await this.orders.listVisible({ customerId: actor.userId, region: OrderAccessPolicy.viewableRegion(actor) });
    return orders.map(toOrderDto);
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    // Чужой заказ для покупателя неотличим от несуществующего.
    if (!order || !order.isVisibleTo(actor)) throw new OrderNotFoundError(orderId);
    return toOrderDto(order);
  }
}
