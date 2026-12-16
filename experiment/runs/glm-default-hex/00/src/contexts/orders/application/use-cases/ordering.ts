import { Actor } from '../../../../shared/domain/actor';
import { ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Order } from '../../domain/order';
import { OrderRepository } from '../../domain/order-repository';
import { EmptyCartError, InsufficientStockError, ProductUnavailableError } from '../../domain/errors';
import { CartRepository } from '../../domain/cart-repository';
import { OrderDto, toOrderDto } from '../dto';
import { CatalogGateway, StockReservation } from '../ports/catalog-gateway';

export class PlaceOrder {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly ids: IdGenerator,
  ) {}

  /**
   * Checkout: converts the cart into an order.
   * 1. Load the cart, resolve current product data from the catalog.
   * 2. Atomically reserve (decrement) stock — all or nothing.
   * 3. Persist the order; on failure compensate by releasing the stock.
   * 4. Clear the cart.
   */
  async execute(actor: Actor): Promise<OrderDto> {
    const cart = await this.carts.find(actor.userId);
    if (!cart || cart.isEmpty) {
      throw new EmptyCartError();
    }

    const productIds = cart.items.map((item) => item.productId);
    const snapshots = await this.catalog.getSnapshots(productIds);
    for (const item of cart.items) {
      if (!snapshots.has(item.productId)) {
        throw new ProductUnavailableError(item.productId);
      }
    }

    const reservations: StockReservation[] = cart.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));
    await this.catalog.reserveStock(reservations);

    const items = cart.items.map((item) => {
      const snapshot = snapshots.get(item.productId);
      if (!snapshot) {
        throw new ProductUnavailableError(item.productId);
      }
      return {
        productId: item.productId,
        title: snapshot.title,
        unitPriceKopecks: snapshot.priceKopecks,
        quantity: item.quantity,
      };
    });

    const order = Order.place({
      id: this.ids.next(),
      userId: actor.userId,
      items,
      createdAt: new Date(),
    });

    try {
      await this.orders.save(order);
    } catch (saveError) {
      // Compensation: the order could not be persisted, return the stock.
      await this.catalog.releaseStock(reservations).catch(() => undefined);
      throw saveError;
    }

    await this.carts.delete(actor.userId);
    return toOrderDto(order);
  }
}

export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.userId && actor.role !== 'admin') {
      throw new ForbiddenError('You can only cancel your own orders');
    }
    order.cancel(); // throws InvalidOrderTransitionError unless pending_payment
    await this.orders.save(order);
    await this.catalog.releaseStock(
      order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
    );
    return toOrderDto(order);
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.userId && actor.role !== 'admin') {
      throw new ForbiddenError('Access to this order is denied');
    }
    return toOrderDto(order);
  }
}

export interface ListOrdersQuery {
  limit: number;
  offset: number;
  /** Admin-only filter; ignored for customers. */
  userId?: string;
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, query: ListOrdersQuery): Promise<OrderDto[]> {
    if (actor.role === 'admin') {
      const orders = query.userId
        ? await this.orders.listByUser(query.userId, query.limit, query.offset)
        : await this.orders.listAll(query.limit, query.offset);
      return orders.map(toOrderDto);
    }
    const orders = await this.orders.listByUser(actor.userId, query.limit, query.offset);
    return orders.map(toOrderDto);
  }
}
