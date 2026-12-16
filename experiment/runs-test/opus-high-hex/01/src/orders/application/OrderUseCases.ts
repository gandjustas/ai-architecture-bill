import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { isAdmin, type Actor } from '../../shared/domain/Actor';
import { Order, type OrderLine } from '../domain/Order';
import { EmptyCartError, OrderNotFoundError, OutOfStockError, ProductUnavailableError } from '../domain/errors';
import type { CartRepository, OrderRepository } from '../domain/repositories';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway, StockLine } from './ports';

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

  execute(actor: Actor): Promise<OrderDto> {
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
      const lines: OrderLine[] = cart.items.map((item) => {
        const product = products.get(item.productId);
        if (!product) throw new ProductUnavailableError(item.productId);
        return { productId: product.id, productName: product.name, unitPriceKopecks: product.priceKopecks, quantity: item.quantity };
      });

      const order = Order.place({ id: this.ids.next(), customerId: actor.userId, lines, now: this.clock.now() });
      await this.orders.save(order);
      cart.clear();
      await this.carts.save(cart);
      return toOrderDto(order);
    });
  }
}

/** Отменяет неоплаченный заказ и возвращает остатки на склад. */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string): Promise<OrderDto> {
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw new OrderNotFoundError(orderId);
      order.cancel(this.clock.now());
      await this.catalog.release(order.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })));
      await this.orders.save(order);
      return toOrderDto(order);
    });
  }
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor): Promise<OrderDto[]> {
    const orders = isAdmin(actor) ? await this.orders.listAll() : await this.orders.listByCustomer(actor.userId);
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
