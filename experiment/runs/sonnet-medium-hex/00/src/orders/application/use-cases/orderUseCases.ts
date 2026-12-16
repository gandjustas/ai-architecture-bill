import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Clock, IdGenerator, TransactionManager } from '../../../shared/domain/ports';
import { Order } from '../../domain/Order';
import { CartRepository, CatalogPort, OrderRepository } from '../ports/ports';

export interface OrderDto {
  id: string; userId: string; status: string; totalKopecks: number; createdAt: string;
  lines: { productId: string; name: string; unitPriceKopecks: number; quantity: number }[];
}
export const toOrderDto = (o: Order): OrderDto => ({
  id: o.id, userId: o.userId, status: o.status, totalKopecks: o.totalKopecks,
  createdAt: o.createdAt.toISOString(), lines: o.lines.map(l => ({ ...l })),
});

/** Оформление заказа из корзины: снимок цен, списание остатков, очистка корзины — одна транзакция. */
export class Checkout {
  constructor(
    private carts: CartRepository, private orders: OrderRepository, private catalog: CatalogPort,
    private tx: TransactionManager, private ids: IdGenerator, private clock: Clock,
  ) {}

  execute(actor: Actor): Promise<OrderDto> {
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      if (cart.isEmpty()) throw new ValidationError('Корзина пуста');
      const items = cart.list();
      const products = new Map((await this.catalog.getProducts(items.map(i => i.productId))).map(p => [p.id, p]));
      const lines = items.map(i => {
        const p = products.get(i.productId);
        if (!p) throw new NotFoundError(`Товар ${i.productId} больше не доступен`);
        return { productId: p.id, name: p.name, unitPriceKopecks: p.priceKopecks, quantity: i.quantity };
      });
      await this.catalog.reserve(items); // бросит ConflictError при нехватке остатка -> откат
      const order = Order.place({ id: this.ids.next(), userId: actor.userId, lines, now: this.clock.now() });
      await this.orders.insert(order);
      cart.clear();
      await this.carts.save(cart);
      return toOrderDto(order);
    });
  }
}

/** Отмена неоплаченного заказа с возвратом остатков. */
export class CancelOrder {
  constructor(
    private orders: OrderRepository, private catalog: CatalogPort,
    private tx: TransactionManager, private clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string): Promise<OrderDto> {
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || (actor.role !== 'admin' && order.userId !== actor.userId)) {
        throw new NotFoundError('Заказ не найден');
      }
      order.cancel(this.clock.now());
      await this.catalog.release(order.lines.map(l => ({ productId: l.productId, quantity: l.quantity })));
      await this.orders.update(order);
      return toOrderDto(order);
    });
  }
}

export class ListOrders {
  constructor(private orders: OrderRepository) {}
  async execute(actor: Actor): Promise<OrderDto[]> {
    const list = actor.role === 'admin' ? await this.orders.findAll() : await this.orders.findByUser(actor.userId);
    return list.map(toOrderDto);
  }
}

export class GetOrder {
  constructor(private orders: OrderRepository) {}
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');
    if (actor.role !== 'admin' && order.userId !== actor.userId) throw new ForbiddenError();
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
