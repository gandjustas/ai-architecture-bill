import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor, can, requirePermission } from '../../shared/domain/actor';
import { DeliveryAddress } from '../domain/delivery-address';
import { forbidden, notFound, validation } from '../../shared/domain/errors';
import { Cart } from '../domain/cart';
import { assertSingleCurrency, Order } from '../domain/order';
import { parsePromoCode } from '../domain/pricing';
import { parseDeliveryAddress } from '../domain/delivery-address';
import { CartRepository, OrderRepository } from '../domain/repositories';
import { OrderPaymentApi, PayableOrder } from './order-payment-api';
import { ORDER_CANCELLED, OrderCancelledEvent } from './events';
import { OrderRefund, PaymentRefundPort, ProductCatalogPort } from './ports';

export interface CartDto {
  items: { productId: string; name: string; unitPriceKopecks: number; quantity: number; lineTotalKopecks: number }[];
  totalKopecks: number;
  /** Currency of every item in the cart; null when the cart is empty. */
  currency: string | null;
}

export interface OrderDto {
  id: string;
  customerId: string;
  status: string;
  currency: string;
  deliveryAddress: DeliveryAddress | null;
  region: string | null;
  assemblyStarted: boolean;
  assemblyStartedAt: string | null;
  cancellationReason: string | null;
  items: {
    productId: string;
    name: string;
    unitPriceKopecks: number;
    quantity: number;
    /** Units returned by partial refunds. */
    refundedQuantity: number;
    lineTotalKopecks: number;
  }[];
  /** Sum of line totals before discount. */
  subtotalKopecks: number;
  promoCode: string | null;
  discount: { type: string; percent: number; amountKopecks: number } | null;
  discountKopecks: number;
  /** Amount payable: subtotal minus discount. */
  totalKopecks: number;
  /** Sum of successful payments so far and what is still outstanding. */
  paidKopecks: number;
  remainingKopecks: number;
  /** Money returned to the customer (partial refunds of items, refund on cancellation). */
  refundedKopecks: number;
  createdAt: string;
  updatedAt: string;
}

export const toOrderDto = (o: Order): OrderDto => ({
  id: o.id,
  customerId: o.customerId,
  status: o.status,
  currency: o.currency,
  deliveryAddress: o.deliveryAddress,
  region: o.region,
  assemblyStarted: o.isAssemblyStarted,
  assemblyStartedAt: o.assemblyStartedAt?.toISOString() ?? null,
  cancellationReason: o.cancellationReason,
  items: o.lines.map((l) => ({
    productId: l.productId,
    name: l.productName,
    unitPriceKopecks: l.unitPriceKopecks,
    quantity: l.quantity,
    refundedQuantity: l.refundedQuantity,
    lineTotalKopecks: l.unitPriceKopecks * l.quantity,
  })),
  subtotalKopecks: o.subtotalKopecks,
  promoCode: o.promoCode,
  discount: o.discount,
  discountKopecks: o.discountKopecks,
  totalKopecks: o.totalKopecks,
  paidKopecks: o.paidKopecks,
  remainingKopecks: o.remainingKopecks,
  refundedKopecks: o.refundedKopecks,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

function productId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw validation('productId is required');
  return value;
}

/* ---------------------------------- cart ---------------------------------- */

export class CartUseCases {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: ProductCatalogPort,
    private readonly tx: TransactionManager,
  ) {}

  async view(actor: Actor): Promise<CartDto> {
    return this.present(await this.carts.get(actor.userId));
  }

  addItem(actor: Actor, cmd: { productId: unknown; quantity: unknown }): Promise<CartDto> {
    const id = productId(cmd.productId);
    return this.tx.run(async () => {
      const [product] = await this.catalog.findProducts([id]);
      if (!product) throw notFound('product not found');
      const cart = await this.carts.get(actor.userId);
      const inCart = await this.catalog.findProducts(cart.lines.map((l) => l.productId));
      assertSingleCurrency([...inCart.map((p) => p.currency), product.currency]);
      cart.add(id, cmd.quantity ?? 1);
      await this.carts.save(cart);
      return this.present(cart);
    });
  }

  changeQuantity(actor: Actor, id: string, quantity: unknown): Promise<CartDto> {
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      cart.changeQuantity(id, quantity);
      await this.carts.save(cart);
      return this.present(cart);
    });
  }

  removeItem(actor: Actor, id: string): Promise<CartDto> {
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      cart.remove(id);
      await this.carts.save(cart);
      return this.present(cart);
    });
  }

  private async present(cart: Cart): Promise<CartDto> {
    const products = new Map(
      (await this.catalog.findProducts(cart.lines.map((l) => l.productId))).map((p) => [p.productId, p]),
    );
    const items = cart.lines
      .filter((l) => products.has(l.productId))
      .map((l) => {
        const p = products.get(l.productId)!;
        return {
          productId: l.productId,
          name: p.name,
          unitPriceKopecks: p.priceKopecks,
          quantity: l.quantity,
          lineTotalKopecks: p.priceKopecks * l.quantity,
        };
      });
    const currencies = cart.lines.filter((l) => products.has(l.productId)).map((l) => products.get(l.productId)!.currency);
    return {
      items,
      totalKopecks: items.reduce((s, i) => s + i.lineTotalKopecks, 0),
      currency: [...new Set(currencies)].length === 1 ? currencies[0] : null,
    };
  }
}

/* --------------------------------- orders --------------------------------- */

/** Turns the cart into an order, reserving (writing off) stock atomically. */
export class Checkout {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: ProductCatalogPort,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, cmd: { promoCode?: unknown; deliveryAddress?: unknown } = {}): Promise<OrderDto> {
    const deliveryAddress = parseDeliveryAddress(cmd.deliveryAddress);
    const promoCode = parsePromoCode(cmd.promoCode);
    return this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId);
      if (cart.isEmpty) throw validation('cart is empty');
      const reserved = await this.catalog.reserve(cart.lines);
      const order = Order.place({
        id: this.ids.next(),
        customerId: actor.userId,
        lines: reserved.map((r) => ({
          productId: r.productId,
          productName: r.name,
          unitPriceKopecks: r.unitPriceKopecks,
          currency: r.currency,
          quantity: r.quantity,
        })),
        deliveryAddress,
        promoCode,
        now: this.clock.now(),
      });
      await this.orders.save(order);
      cart.clear();
      await this.carts.save(cart);
      return toOrderDto(order);
    });
  }
}

export interface CancelledOrderDto extends OrderDto {
  /** Summary of the money returned: total over all refunded payments. */
  refund: {
    /** The single method used, or "mixed" when payments were made with several methods. */
    method: string;
    amountKopecks: number;
    currency: string;
    reason: string;
    refunds: { refundId: string; paymentId: string; method: string; amountKopecks: number }[];
  } | null;
}

/**
 * Cancels an order whose assembly has not started: returns its items to stock and,
 * if it was paid, refunds the money via the original payment provider. All of that
 * is atomic; the customer is notified (via an event) after the commit.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: ProductCatalogPort,
    private readonly refunds: PaymentRefundPort,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, reason: unknown): Promise<CancelledOrderDto> {
    const result = await this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
      if (!order.isCancellableBy(actor)) throw forbidden('you may not cancel this order');
      // Units already returned by partial refunds are back in stock; release only the rest.
      const toRelease = order.unreturnedItems;
      const cancellation = order.cancel(reason, this.clock.now());
      await this.catalog.release(toRelease);
      const refunded = cancellation.refundRequired
        ? await this.refunds.refundOrder(order.id, cancellation.reason, actor)
        : null;
      const refund = refunded && summarize(refunded);
      await this.orders.save(order);
      return { ...toOrderDto(order), refund };
    });
    const event: OrderCancelledEvent = {
      type: ORDER_CANCELLED,
      occurredAt: result.updatedAt,
      orderId: result.id,
      customerId: result.customerId,
      totalKopecks: result.totalKopecks,
      currency: result.currency,
      reason: result.cancellationReason!,
      refund: result.refund && {
        methods: [...new Set(result.refund.refunds.map((r) => r.method))],
        amountKopecks: result.refund.amountKopecks,
        currency: result.refund.currency,
        reason: result.refund.reason,
      },
    };
    await this.events.publish(event);
    return result;
  }
}

const summarize = (refunded: OrderRefund) => {
  const methods = [...new Set(refunded.refunds.map((r) => r.method))];
  return {
    method: methods.length === 1 ? methods[0] : 'mixed',
    amountKopecks: refunded.totalKopecks,
    currency: refunded.currency,
    reason: refunded.reason,
    refunds: refunded.refunds,
  };
};

export interface ItemsRefundDto extends OrderDto {
  /** The refund just made: returned units and the money, spread over the order's payments. */
  refund: NonNullable<CancelledOrderDto['refund']> & { items: { productId: string; quantity: number }[] };
}

/**
 * A manager or admin of the order's region returns money for some of its units without
 * cancelling the order: the amount is computed by the order (returned units minus their
 * share of the discount), the units go back to stock and the money is refunded through
 * the order's payments. Several such refunds are possible, never more than was paid.
 */
export class RefundOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: ProductCatalogPort,
    private readonly refunds: PaymentRefundPort,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string, cmd: { items?: unknown; reason?: unknown }): Promise<ItemsRefundDto> {
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
      if (!order.allowsItemRefundBy(actor)) throw forbidden('only a manager or admin of the order region may refund items');
      const returned = order.refundItems(cmd.items, cmd.reason, this.clock.now());
      await this.catalog.release(returned.items);
      const refunded = await this.refunds.refundAmount(order.id, returned.amountKopecks, returned.reason, actor);
      await this.orders.save(order);
      return { ...toOrderDto(order), refund: { ...summarize(refunded), items: returned.items } };
    });
  }
}

/** Staff with "orders.deliver" (manager, admin) mark a paid order delivered; after that it cannot be cancelled. */
export class DeliverOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string): Promise<OrderDto> {
    requirePermission(actor, 'orders.deliver');
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
      if (!order.allowsStaffAction(actor, 'orders.deliver')) throw forbidden('order is outside your region');
      order.markDelivered(this.clock.now());
      await this.orders.save(order);
      return toOrderDto(order);
    });
  }
}

/** Customers see their own orders; managers and administrators see the orders of their region. */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor): Promise<OrderDto[]> {
    if (can(actor, 'orders.view_all')) {
      // Staff: orders delivered to their region, plus any orders they placed themselves.
      const regional = actor.region ? await this.orders.listByRegion(actor.region) : [];
      const own = await this.orders.listByCustomer(actor.userId);
      const byId = new Map([...regional, ...own].map((o) => [o.id, o]));
      return [...byId.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).map(toOrderDto);
    }
    return (await this.orders.listByCustomer(actor.userId)).map(toOrderDto);
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
    return toOrderDto(order);
  }
}

/** Implementation of the API that the orders context publishes for payments. */
export class OrderPaymentService implements OrderPaymentApi {
  constructor(
    private readonly orders: OrderRepository,
    private readonly clock: Clock,
  ) {}

  async getPayableOrder(orderId: string, actor: Actor): Promise<PayableOrder> {
    const order = await this.orders.findByIdForUpdate(orderId);
    if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
    if (!order.isOwnedBy(actor)) throw forbidden('only the customer can pay for the order');
    order.assertPayable();
    return {
      orderId: order.id,
      totalKopecks: order.totalKopecks,
      paidKopecks: order.paidKopecks,
      remainingKopecks: order.remainingKopecks,
      currency: order.currency,
    };
  }

  async recordPayment(orderId: string, amountKopecks: number): Promise<{ fullyPaid: boolean }> {
    const order = await this.orders.findByIdForUpdate(orderId);
    if (!order) throw notFound('order not found');
    const result = order.recordPayment(amountKopecks, this.clock.now());
    await this.orders.save(order);
    return result;
  }

  async getOrderAccess(orderId: string): Promise<{ customerId: string; region: string | null } | null> {
    const order = await this.orders.findById(orderId);
    return order ? { customerId: order.customerId, region: order.region } : null;
  }

  async listOrderIdsInRegion(region: string): Promise<string[]> {
    return (await this.orders.listByRegion(region)).map((o) => o.id);
  }
}

/** Staff with "orders.assemble" (manager, admin) mark that assembly has started; the order can no longer be cancelled. */
export class StartOrderAssembly {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string): Promise<OrderDto> {
    requirePermission(actor, 'orders.assemble');
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw notFound('order not found');
      if (!order.allowsStaffAction(actor, 'orders.assemble')) throw forbidden('order is outside your region');
      order.startAssembly(this.clock.now());
      await this.orders.save(order);
      return toOrderDto(order);
    });
  }
}
