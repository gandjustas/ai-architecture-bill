import { Actor } from '../../../../shared/domain/actor';
import { ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { DomainEventBus } from '../../../../shared/domain/events';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Currency, MinorUnits } from '../../../../shared/domain/money';
import { Order, ensureValidCancellationReason } from '../../domain/order';
import { resolvePromo } from '../../domain/discount';
import { OrderRepository } from '../../domain/order-repository';
import { EmptyCartError, MixedCurrenciesError, ProductUnavailableError } from '../../domain/errors';
import { CartRepository } from '../../domain/cart-repository';
import { OrderCanceledEvent } from '../events/order-canceled';
import { OrderDto, toOrderDto } from '../dto';
import { CatalogGateway, StockReservation } from '../ports/catalog-gateway';
import { RefundGateway } from '../ports/refund-gateway';

export interface PlaceOrderInput {
  /** Promo code entered by the buyer at checkout (e.g. "SALE20"). */
  promoCode?: string;
  /**
   * Delivery address the buyer enters at checkout; the delivery REGION (a part
   * of the address) determines which regional staff can see and operate the order.
   */
  deliveryAddress: {
    region: string;
    details: string;
  };
}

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
   * 2. Reject orders mixing currencies — an order lives in a single currency.
   * 3. Fail fast on an unknown promo code — before stock is reserved.
   * 4. Atomically reserve (decrement) stock — all or nothing.
   * 5. Persist the order (total = items sum − discount, see discount.ts;
   *    the delivery region is taken from the delivery address);
   *    on failure compensate by releasing the stock.
   * 6. Clear the cart.
   */
  async execute(actor: Actor, input: PlaceOrderInput): Promise<OrderDto> {
    const cart = await this.carts.find(actor.userId);
    if (!cart || cart.isEmpty) {
      throw new EmptyCartError();
    }

    const productIds = cart.items.map((item) => item.productId);
    const snapshots = await this.catalog.getSnapshots(productIds);
    const itemSnapshots = cart.items.map((item) => {
      const snapshot = snapshots.get(item.productId);
      if (!snapshot) {
        throw new ProductUnavailableError(item.productId);
      }
      return snapshot;
    });

    const currencies = new Set(itemSnapshots.map((snapshot) => snapshot.currency));
    if (currencies.size > 1) {
      throw new MixedCurrenciesError('Cart contains products in different currencies', {
        currencies: Array.from(currencies),
      });
    }
    const currency: Currency = itemSnapshots[0].currency;

    // Fail fast on an unknown promo code — before stock is reserved.
    resolvePromo(input.promoCode);

    const reservations: StockReservation[] = cart.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));
    await this.catalog.reserveStock(reservations);

    const items = cart.items.map((item, index) => ({
      productId: item.productId,
      title: itemSnapshots[index].title,
      unitPriceMinor: itemSnapshots[index].priceMinor,
      quantity: item.quantity,
    }));

    const order = Order.place({
      id: this.ids.next(),
      userId: actor.userId,
      currency,
      deliveryAddress: input.deliveryAddress,
      items,
      promoCode: input.promoCode,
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
    private readonly refunds: RefundGateway,
    private readonly eventBus: DomainEventBus,
  ) {}

  /**
   * Cancels an order with the reason given by the canceler:
   * - unpaid (pending_payment): stock is released back to the catalog;
   * - paid: ALL successful payments are refunded first, each through the
   *   provider it was made with (RefundGateway port → RefundApi), in the
   *   order's currency, with the cancellation reason attached; if any refund
   *   is not possible the cancellation is aborted and the order stays paid;
   * - orders with packing started cannot be canceled, paid or not (domain guard);
   * - delivered/canceled orders cannot be canceled (domain guard).
   * Authorization: the owner — or admin/manager of the order's delivery
   * region (they can cancel in-region orders, thereby triggering the
   * refunds). Support has no order access. Afterwards the buyer is notified
   * via the orders.order-canceled event, including the reason.
   */
  async execute(actor: Actor, orderId: string, reason: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    // The owner — or regional staff (admin/manager of the delivery region).
    const isRegionalStaff =
      (actor.role === 'admin' || actor.role === 'manager') &&
      order.deliveryRegion === actor.region;
    if (order.userId !== actor.userId && !isRegionalStaff) {
      throw new ForbiddenError('You can only cancel your own orders, or orders of your region');
    }

    // Validate the reason before any refund: a failed refund must never be
    // combined with an invalid reason (the refund cannot be undone here).
    const validatedReason = ensureValidCancellationReason(reason);

    let refundMinor: MinorUnits | null = null;
    if (order.status === 'paid') {
      const refund = await this.refunds.refundOrderPayment(orderId, validatedReason);
      refundMinor = refund.totalMinor;
    }

    order.cancel(validatedReason);
    await this.orders.save(order);
    // Units already refunded (partially) returned to stock earlier — release
    // only the remaining ones.
    await this.catalog.releaseStock(
      order.items
        .filter((item) => item.refundableQuantity > 0)
        .map((item) => ({ productId: item.productId, quantity: item.refundableQuantity })),
    );

    await this.eventBus.publish(
      new OrderCanceledEvent({
        orderId: order.id,
        userId: order.userId,
        currency: order.currency,
        totalMinor: order.totalMinor,
        refundMinor,
        reason: order.cancellationReason ?? validatedReason,
      }),
    );
    return toOrderDto(order);
  }
}

export class RefundOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly refunds: RefundGateway,
  ) {}

  /**
   * Partial item refund WITHOUT canceling the order. Admin/manager of the
   * order's delivery region only. The refund amount is derived from the
   * refunded items (order discount allocated proportionally); money moves via
   * the payments context — distributed across the order's payments, capped by
   * the paid amount; refunded items return to stock.
   */
  async execute(
    actor: Actor,
    orderId: string,
    items: readonly { productId: string; quantity: number }[],
    reason: string,
  ): Promise<OrderDto> {
    const validatedReason = ensureValidCancellationReason(reason);
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (
      (actor.role !== 'admin' && actor.role !== 'manager') ||
      order.deliveryRegion !== actor.region
    ) {
      throw new ForbiddenError('Only administrators and managers of the order region can refund items');
    }

    const plan = order.calculateRefund(items);
    await this.refunds.refundAmount(orderId, plan.amountMinor, validatedReason);
    order.applyRefund(plan);
    await this.orders.save(order);
    await this.catalog.releaseStock(
      plan.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
    );
    return toOrderDto(order);
  }
}

export class StartPacking {
  constructor(private readonly orders: OrderRepository) {}

  /**
   * Admin/manager operational action, restricted to the order's delivery
   * region: sets the one-way "packing started" flag. From this moment the
   * order cannot be canceled, paid or not.
   */
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (
      (actor.role !== 'admin' && actor.role !== 'manager') ||
      order.deliveryRegion !== actor.region
    ) {
      throw new ForbiddenError('Only administrators and managers of the order region can start packing');
    }
    order.startPacking();
    await this.orders.save(order);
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
    // Owners — or regional staff: admin/manager see orders of their region.
    if (order.userId !== actor.userId) {
      const isRegionalStaff =
        (actor.role === 'admin' || actor.role === 'manager') &&
        order.deliveryRegion === actor.region;
      if (!isRegionalStaff) {
        throw new ForbiddenError('Access to this order is denied');
      }
    }
    return toOrderDto(order);
  }
}

export interface ListOrdersQuery {
  limit: number;
  offset: number;
  /** Admin/manager filter (within their region); ignored for other roles. */
  userId?: string;
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  /** Admins and managers see all orders of THEIR region (optionally filtered
   *  by buyer); everyone else sees only their own orders. */
  async execute(actor: Actor, query: ListOrdersQuery): Promise<OrderDto[]> {
    if (actor.role === 'admin' || actor.role === 'manager') {
      const orders = query.userId
        ? await this.orders.listByUserInRegion(query.userId, actor.region, query.limit, query.offset)
        : await this.orders.listByRegion(actor.region, query.limit, query.offset);
      return orders.map(toOrderDto);
    }
    const orders = await this.orders.listByUser(actor.userId, query.limit, query.offset);
    return orders.map(toOrderDto);
  }
}

export class DeliverOrder {
  constructor(private readonly orders: OrderRepository) {}

  /** Admin action, restricted to the order's delivery region. */
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (actor.role !== 'admin' || order.deliveryRegion !== actor.region) {
      throw new ForbiddenError('Only administrators of the order region can mark orders as delivered');
    }
    order.markDelivered();
    await this.orders.save(order);
    return toOrderDto(order);
  }
}
