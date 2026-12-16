import { conflictError, notFoundError, validationError } from '../../shared/kernel/errors';
import { Clock, IdGenerator, TransactionManager } from '../../shared/kernel/ports';
import { Principal, requireRole } from '../../shared/kernel/principal';
import { Order } from '../domain/order';
import {
  CartRepository,
  CatalogGateway,
  OrderRepository,
  PaymentGateway,
  PaymentMethod,
} from './ports';

export interface OrderItemView {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  readonly lineTotalKopecks: number;
}

export interface OrderView {
  readonly id: string;
  readonly userId: string;
  readonly status: 'pending' | 'paid' | 'cancelled';
  readonly items: OrderItemView[];
  readonly totalKopecks: number;
  readonly createdAt: string;
  readonly paidAt: string | null;
  readonly cancelledAt: string | null;
}

export const toOrderView = (order: Order): OrderView => ({
  id: order.id,
  userId: order.userId,
  status: order.status,
  items: order.items.map((item) => ({
    productId: item.productId,
    productName: item.productName,
    unitPriceKopecks: item.unitPriceKopecks,
    quantity: item.quantity,
    lineTotalKopecks: item.unitPriceKopecks * item.quantity,
  })),
  totalKopecks: order.totalKopecks,
  createdAt: order.createdAt.toISOString(),
  paidAt: order.paidAt?.toISOString() ?? null,
  cancelledAt: order.cancelledAt?.toISOString() ?? null,
});

/** Admins may act on any order; customers only on their own (others look "not found"). */
function assertCanAccess(order: Order | null, principal: Principal): Order {
  if (!order || (principal.role !== 'admin' && !order.isOwnedBy(principal.userId))) {
    throw notFoundError('order_not_found', 'Order not found');
  }
  return order;
}

/** Turns the caller's cart into an order and takes the goods out of stock, atomically. */
export class Checkout {
  constructor(
    private readonly deps: {
      carts: CartRepository;
      orders: OrderRepository;
      catalog: CatalogGateway;
      ids: IdGenerator;
      clock: Clock;
      tx: TransactionManager;
    },
  ) {}

  async execute(principal: Principal): Promise<OrderView> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const cart = await this.deps.carts.loadForUpdate(principal.userId);
      if (cart.isEmpty()) {
        throw validationError('cart_empty', 'The cart is empty');
      }
      const products = new Map(
        (await this.deps.catalog.findProducts(cart.items.map((i) => i.productId))).map((p) => [p.id, p]),
      );
      const items = cart.items.map((line) => {
        const product = products.get(line.productId);
        if (!product) {
          throw conflictError('product_unavailable', `Product ${line.productId} is no longer available`);
        }
        return {
          productId: product.id,
          productName: product.name,
          unitPriceKopecks: product.priceKopecks,
          quantity: line.quantity,
        };
      });

      await this.deps.catalog.reserveStock(
        items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      );
      const order = Order.place({
        id: this.deps.ids.next(),
        userId: principal.userId,
        items,
        now: this.deps.clock.now(),
      });
      await this.deps.orders.add(order);
      cart.clear();
      await this.deps.carts.save(cart);
      return toOrderView(order);
    });
  }
}

export type PayOrderResult =
  | {
      readonly status: 'paid';
      readonly order: OrderView;
      readonly paymentId: string;
      readonly paymentMethod: 'card' | 'paypal';
    }
  | {
      readonly status: 'declined';
      readonly order: OrderView;
      readonly paymentId: string;
      readonly paymentMethod: 'card' | 'paypal';
      readonly declineReason: string;
    };

export class PayOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      payments: PaymentGateway;
      clock: Clock;
      tx: TransactionManager;
    },
  ) {}

  async execute(
    principal: Principal,
    input: { orderId: string; method: PaymentMethod },
  ): Promise<PayOrderResult> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const order = await this.deps.orders.findByIdForUpdate(input.orderId);
      if (!order || !order.isOwnedBy(principal.userId)) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      order.assertPayable();

      const outcome = await this.deps.payments.charge({
        orderId: order.id,
        amountKopecks: order.totalKopecks,
        method: input.method,
      });
      if (!outcome.approved) {
        // the declined attempt stays recorded by the payments context; the order remains unpaid
        return {
          status: 'declined',
          order: toOrderView(order),
          paymentId: outcome.paymentId,
          paymentMethod: outcome.method,
          declineReason: outcome.declineReason ?? 'declined',
        };
      }
      order.markPaid(this.deps.clock.now());
      await this.deps.orders.save(order);
      return {
        status: 'paid',
        order: toOrderView(order),
        paymentId: outcome.paymentId,
        paymentMethod: outcome.method,
      };
    });
  }
}

/** Cancels an unpaid order and returns its goods to stock, atomically. */
export class CancelOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      clock: Clock;
      tx: TransactionManager;
    },
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    return this.deps.tx.run(async () => {
      const order = assertCanAccess(await this.deps.orders.findByIdForUpdate(orderId), principal);
      order.cancel(this.deps.clock.now());
      await this.deps.catalog.releaseStock(
        order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      );
      await this.deps.orders.save(order);
      return toOrderView(order);
    });
  }
}

export class ListOrders {
  constructor(private readonly deps: { orders: OrderRepository }) {}

  /** Customers see their own orders, administrators see all of them. */
  async execute(principal: Principal): Promise<OrderView[]> {
    const orders =
      principal.role === 'admin'
        ? await this.deps.orders.findAll()
        : await this.deps.orders.findByUserId(principal.userId);
    return orders.map(toOrderView);
  }
}

export class GetOrder {
  constructor(private readonly deps: { orders: OrderRepository }) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    return toOrderView(assertCanAccess(await this.deps.orders.findById(orderId), principal));
  }
}
