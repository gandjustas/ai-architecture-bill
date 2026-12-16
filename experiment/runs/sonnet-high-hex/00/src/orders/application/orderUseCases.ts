import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/kernel/errors';
import { Clock, IdGenerator, TransactionManager } from '../../shared/kernel/ports';
import { Principal, isAdmin } from '../../shared/kernel/principal';
import { Order, OrderStatus } from '../domain/Order';
import { OrdersApi, PayableOrder } from '../public-api';
import { CartRepository, CatalogGateway, OrderRepository } from './ports';

export interface OrderItemView {
  productId: string;
  productName: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
}

export interface OrderView {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalKopecks: number;
  items: OrderItemView[];
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
}

export function toOrderView(order: Order): OrderView {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    totalKopecks: order.totalKopecks,
    items: order.items.map((i) => ({
      productId: i.productId,
      productName: i.productName,
      unitPriceKopecks: i.unitPriceKopecks,
      quantity: i.quantity,
      lineTotalKopecks: i.unitPriceKopecks * i.quantity,
    })),
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
  };
}

function assertCanView(principal: Principal, order: Order): void {
  if (!isAdmin(principal) && order.customerId !== principal.userId) {
    throw new ForbiddenError('This order belongs to another customer');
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

  execute(principal: Principal): Promise<OrderView> {
    return this.tx.run(async () => {
      const cart = await this.carts.findByCustomerId(principal.userId);
      if (cart.isEmpty()) throw new ValidationError('Cart is empty');

      const reserved = await this.catalog.reserve(cart.lines);
      const order = Order.place({
        id: this.ids.next(),
        customerId: principal.userId,
        items: reserved.map((r) => ({
          productId: r.productId,
          productName: r.name,
          unitPriceKopecks: r.unitPriceKopecks,
          quantity: r.quantity,
        })),
        createdAt: this.clock.now(),
      });
      await this.orders.save(order);

      cart.clear();
      await this.carts.save(cart);
      return toOrderView(order);
    });
  }
}

/** Отмена неоплаченного заказа с возвратом остатков на склад. */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(principal: Principal, orderId: string): Promise<OrderView> {
    return this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      assertCanView(principal, order);

      order.cancel(this.clock.now());
      await this.orders.save(order);
      await this.catalog.release(order.items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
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

/** Покупатель видит свои заказы, администратор - все. */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal): Promise<OrderView[]> {
    const orders = isAdmin(principal)
      ? await this.orders.findAll()
      : await this.orders.findByCustomerId(principal.userId);
    return orders.map(toOrderView);
  }
}

/** Реализация публичного контракта контекста orders для payments. */
export class OrdersFacade implements OrdersApi {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
  ) {}

  beginPayment(orderId: string, payerId: string): Promise<PayableOrder> {
    return this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      if (order.customerId !== payerId) throw new ForbiddenError('This order belongs to another customer');

      order.startPayment();
      await this.orders.save(order);
      return { orderId: order.id, amountKopecks: order.totalKopecks };
    });
  }
}
