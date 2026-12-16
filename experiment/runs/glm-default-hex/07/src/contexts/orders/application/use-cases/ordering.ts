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
   * 5. Persist the order (total = items sum − discount, see discount.ts);
   *    on failure compensate by releasing the stock.
   * 6. Clear the cart.
   */
  async execute(actor: Actor, input: PlaceOrderInput = {}): Promise<OrderDto> {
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
   * - paid: a full refund is issued first through the same provider the buyer
   *   paid with (RefundGateway port), in the order's currency, with the
   *   cancellation reason attached; if the refund is not possible the
   *   cancellation is aborted and the order stays paid;
   * - orders with packing started cannot be canceled, paid or not (domain guard);
   * - delivered/canceled orders cannot be canceled (domain guard).
   * Authorization: the owner or an administrator only — managers/support
   * cannot cancel (and therefore cannot trigger refunds for) other people's
   * orders. Afterwards the buyer is notified via the orders.order-canceled
   * event, including the reason.
   */
  async execute(actor: Actor, orderId: string, reason: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.userId && actor.role !== 'admin') {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    // Validate the reason before any refund: a failed refund must never be
    // combined with an invalid reason (the refund cannot be undone here).
    const validatedReason = ensureValidCancellationReason(reason);

    let refundMinor: MinorUnits | null = null;
    if (order.status === 'paid') {
      const refund = await this.refunds.refundOrderPayment(orderId, validatedReason);
      refundMinor = refund.amountMinor;
    }

    order.cancel(validatedReason);
    await this.orders.save(order);
    await this.catalog.releaseStock(
      order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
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

export class StartPacking {
  constructor(private readonly orders: OrderRepository) {}

  /**
   * Admin/manager operational action: sets the one-way "packing started"
   * flag. From this moment the order cannot be canceled, paid or not.
   */
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    if (actor.role !== 'admin' && actor.role !== 'manager') {
      throw new ForbiddenError('Only administrators and managers can start packing');
    }
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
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
    // Owners, admins and managers (managers see all orders).
    if (order.userId !== actor.userId && actor.role !== 'admin' && actor.role !== 'manager') {
      throw new ForbiddenError('Access to this order is denied');
    }
    return toOrderDto(order);
  }
}

export interface ListOrdersQuery {
  limit: number;
  offset: number;
  /** Admin/manager filter; ignored for other roles. */
  userId?: string;
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  /** Admins and managers see all orders (optionally filtered by buyer);
   *  everyone else sees only their own orders. */
  async execute(actor: Actor, query: ListOrdersQuery): Promise<OrderDto[]> {
    if (actor.role === 'admin' || actor.role === 'manager') {
      const orders = query.userId
        ? await this.orders.listByUser(query.userId, query.limit, query.offset)
        : await this.orders.listAll(query.limit, query.offset);
      return orders.map(toOrderDto);
    }
    const orders = await this.orders.listByUser(actor.userId, query.limit, query.offset);
    return orders.map(toOrderDto);
  }
}

export class DeliverOrder {
  constructor(private readonly orders: OrderRepository) {}

  /** Admin action: marks a paid order as delivered (terminal state). */
  async execute(actor: Actor, orderId: string): Promise<OrderDto> {
    if (actor.role !== 'admin') {
      throw new ForbiddenError('Only administrators can mark orders as delivered');
    }
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    order.markDelivered();
    await this.orders.save(order);
    return toOrderDto(order);
  }
}
