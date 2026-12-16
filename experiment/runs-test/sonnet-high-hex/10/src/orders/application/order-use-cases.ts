import { conflictError, notFoundError, validationError } from '../../shared/kernel/errors';
import { EventPublisher } from '../../shared/kernel/events';
import { Clock, IdGenerator, TransactionManager } from '../../shared/kernel/ports';
import { Currency } from '../../shared/kernel/money';
import { forbiddenError } from '../../shared/kernel/errors';
import { Principal, requireRole } from '../../shared/kernel/principal';
import {
  canCancelOrder,
  canCancelOrders,
  canManageOrder,
  canRefundOrder,
  canRefundOrders,
  canViewOrder,
  canViewOrders,
  isRegionalStaff,
} from '../domain/access-policy';
import { parseCancellationReason } from '../domain/cancellation-reason';
import { parseItemReturns } from '../domain/item-returns';
import { Order } from '../domain/order';
import { ORDER_CANCELLED, OrderCancelledEvent } from '../index';
import {
  CartRepository,
  CatalogGateway,
  OrderRepository,
  PaymentGateway,
  PaymentMethod,
  RefundedPayment,
  RefundOutcome,
} from './ports';

export interface OrderItemView {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  /** Units given back by refunds of part of the order. */
  readonly returnedQuantity: number;
  readonly lineTotalKopecks: number;
}

export interface OrderView {
  readonly id: string;
  readonly userId: string;
  readonly status: 'pending' | 'paid' | 'delivered' | 'cancelled';
  readonly items: OrderItemView[];
  /** Sum of price x quantity before the discount. */
  readonly subtotalKopecks: number;
  readonly discountKopecks: number;
  readonly discountPercent: number;
  /** The promo code entered at checkout, if any. */
  readonly promoCode: string | null;
  readonly deliveryAddress: { region: string; city: string; street: string } | null;
  /** The region of the delivery address, which decides which staff see the order. */
  readonly deliveryRegion: string | null;
  /** To pay: subtotal minus discount, in minor units of `currency`. */
  readonly totalKopecks: number;
  readonly currency: Currency;
  readonly createdAt: string;
  readonly paidAt: string | null;
  readonly deliveredAt: string | null;
  /** True once the warehouse started picking the order; from then on it cannot be cancelled. */
  readonly assemblyStarted: boolean;
  readonly assemblyStartedAt: string | null;
  readonly cancelledAt: string | null;
  /** Why the order was cancelled, as stated by whoever cancelled it. */
  readonly cancellationReason: string | null;
  /** What has been paid so far (successful payments); the order is paid once this reaches the total. */
  readonly paidKopecks: number;
  /** What is still to be paid. */
  readonly remainingKopecks: number;
  /** Money returned so far (item refunds and cancellation). */
  readonly refundedKopecks: number;
  /** All refunds made for the order. */
  readonly refundIds: string[];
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
    returnedQuantity: item.returnedQuantity,
    lineTotalKopecks: item.unitPriceKopecks * item.quantity,
  })),
  subtotalKopecks: order.subtotalKopecks,
  discountKopecks: order.discountKopecks,
  discountPercent: order.discountPercent,
  promoCode: order.promoCode,
  deliveryAddress: order.deliveryAddress ? { ...order.deliveryAddress } : null,
  deliveryRegion: order.deliveryRegion,
  totalKopecks: order.totalKopecks,
  currency: order.currency,
  createdAt: order.createdAt.toISOString(),
  paidAt: order.paidAt?.toISOString() ?? null,
  deliveredAt: order.deliveredAt?.toISOString() ?? null,
  assemblyStarted: order.assemblyStarted,
  assemblyStartedAt: order.assemblyStartedAt?.toISOString() ?? null,
  cancelledAt: order.cancelledAt?.toISOString() ?? null,
  cancellationReason: order.cancellationReason,
  paidKopecks: order.paidKopecks,
  remainingKopecks: order.status === 'cancelled' ? 0 : order.remainingKopecks,
  refundedKopecks: order.refundedKopecks,
  refundIds: [...order.refundIds],
});

/**
 * Customers open their own orders, managers and administrators those of their region; anything
 * else looks "not found".
 */
function assertCanView(order: Order | null, principal: Principal): Order {
  if (!order || !canViewOrder(principal, order)) {
    throw notFoundError('order_not_found', 'Order not found');
  }
  return order;
}

function assertMayLookAtOrders(principal: Principal): void {
  if (!canViewOrders(principal.role)) {
    throw forbiddenError('forbidden', 'Your role cannot access orders');
  }
}

/**
 * Turns the caller's cart into an order and takes the goods out of stock, atomically.
 * The order is priced with the discount (large order or promo code) at this moment.
 */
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

  async execute(
    principal: Principal,
    input: { promoCode?: unknown; deliveryAddress?: unknown } = {},
  ): Promise<OrderView> {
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
          currency: product.currency,
          quantity: line.quantity,
        };
      });

      // refuses carts mixing currencies before any stock is touched
      const order = Order.place({
        id: this.deps.ids.next(),
        userId: principal.userId,
        items,
        now: this.deps.clock.now(),
        deliveryAddress: input.deliveryAddress,
        promoCode: input.promoCode,
      });
      await this.deps.catalog.reserveStock(
        items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      );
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
      /** What this payment was for; the order is paid fully once its payments cover the total. */
      readonly amountKopecks: number;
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
    input: { orderId: string; method: PaymentMethod; amountKopecks?: unknown },
  ): Promise<PayOrderResult> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const order = await this.deps.orders.findByIdForUpdate(input.orderId);
      if (!order || !order.isOwnedBy(principal.userId)) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      // what is asked (or all that is left); more than what is left is refused before any charge
      const amountKopecks = order.resolvePaymentAmount(input.amountKopecks);

      const outcome = await this.deps.payments.charge({
        orderId: order.id,
        amountKopecks,
        currency: order.currency,
        method: input.method,
        region: order.deliveryRegion,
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
      order.registerPayment(amountKopecks, this.deps.clock.now());
      await this.deps.orders.save(order);
      return {
        status: 'paid',
        order: toOrderView(order),
        paymentId: outcome.paymentId,
        paymentMethod: outcome.method,
        amountKopecks,
      };
    });
  }
}

export type CancelOrderResult =
  | { readonly status: 'cancelled'; readonly order: OrderView }
  | {
      /** The provider refused the refund: the order stays as it was (still paid). */
      readonly status: 'refund_failed';
      readonly order: OrderView;
      readonly failureReason: string;
    };

/**
 * Cancels an order that has not been delivered and whose assembly has not started, and returns
 * its goods to stock, atomically. The canceller must state a reason. A paid order is refunded through the provider it was paid with; the customer is notified
 * (by an event, after the transaction committed).
 */
export class CancelOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      payments: PaymentGateway;
      events: EventPublisher;
      clock: Clock;
      tx: TransactionManager;
    },
  ) {}

  async execute(principal: Principal, orderId: string, rawReason: unknown): Promise<CancelOrderResult> {
    // support and managers can look but not cancel: a cancellation of a paid order means a refund
    if (!canCancelOrders(principal.role)) {
      throw forbiddenError('forbidden', 'Your role cannot cancel orders');
    }
    const reason = parseCancellationReason(rawReason);
    const { result, event } = await this.deps.tx.run(async () => {
      const found = await this.deps.orders.findByIdForUpdate(orderId);
      const order = found && canCancelOrder(principal, found) ? found : null;
      if (!order) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      order.assertCancellable();

      let refund: RefundOutcome | null = null;
      if (order.needsRefund()) {
        // everything paid that has not been returned yet (item refunds may have returned part of it)
        refund = await this.deps.payments.refund({ orderId: order.id, reason });
        if (!refund.succeeded) {
          // the failed attempt stays recorded by the payments context; nothing else changes
          const failed: CancelOrderResult = {
            status: 'refund_failed',
            order: toOrderView(order),
            failureReason: refund.failureReason ?? 'refund_failed',
          };
          return { result: failed, event: null };
        }
      }

      // refunds made before (item refunds) were announced then; only the others belong to this cancellation
      const announced = new Set(order.refundIds);
      const newRefunds = (refund?.refunds ?? []).filter((r) => !announced.has(r.refundId));
      order.cancel(
        this.deps.clock.now(),
        reason,
        refund
          ? { refundedKopecks: refund.refundedKopecks, refundIds: refund.refunds.map((r) => r.refundId) }
          : undefined,
      );
      // units given back by item refunds are in stock already
      const toRestock = order.unitsToRestock();
      if (toRestock.length > 0) {
        await this.deps.catalog.releaseStock(toRestock);
      }
      await this.deps.orders.save(order);

      const cancelled: OrderCancelledEvent = {
        type: ORDER_CANCELLED,
        orderId: order.id,
        userId: order.userId,
        totalKopecks: order.totalKopecks,
        currency: order.currency,
        reason,
        refunds: newRefunds.map((r) => ({
          refundId: r.refundId,
          amountKopecks: r.amountKopecks,
          currency: r.currency,
          method: r.method,
        })),
      };
      return { result: { status: 'cancelled', order: toOrderView(order) } as CancelOrderResult, event: cancelled };
    });
    if (event) {
      await this.deps.events.publish(event);
    }
    return result;
  }
}

export type RefundOrderItemsResult =
  | {
      readonly status: 'refunded';
      readonly order: OrderView;
      /** The money returned by this request. */
      readonly refund: { readonly amountKopecks: number; readonly refunds: RefundedPayment[] };
    }
  | {
      /** The provider refused; the order is unchanged (money returned before the refusal is kept in mind by payments). */
      readonly status: 'refund_failed';
      readonly order: OrderView;
      readonly failureReason: string;
    };

/**
 * Returns money for some of the items of a paid order without cancelling it: managers and
 * administrators of the order's region name the items and units; the amount is their value at
 * the order's discount. The units go back to stock. Several refunds per order are possible,
 * never more than what was paid; the money is spread over the order's payments.
 */
export class RefundOrderItems {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      payments: PaymentGateway;
      tx: TransactionManager;
    },
  ) {}

  async execute(
    principal: Principal,
    orderId: string,
    input: { items: unknown; reason: unknown },
  ): Promise<RefundOrderItemsResult> {
    if (!canRefundOrders(principal.role)) {
      throw forbiddenError('forbidden', 'Your role cannot refund orders');
    }
    const reason = parseCancellationReason(input.reason);
    const returns = parseItemReturns(input.items);
    return this.deps.tx.run(async () => {
      const order = await this.deps.orders.findByIdForUpdate(orderId);
      if (!order || !canRefundOrder(principal, order)) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      const plan = order.planReturn(returns);

      const outcome = await this.deps.payments.refund({
        orderId: order.id,
        reason,
        totalKopecks: plan.totalRefundKopecks,
      });
      if (!outcome.succeeded) {
        // what the payments context did manage to return counts next time: the same total is asked again
        const failed: RefundOrderItemsResult = {
          status: 'refund_failed',
          order: toOrderView(order),
          failureReason: outcome.failureReason ?? 'refund_failed',
        };
        return failed;
      }

      const announced = new Set(order.refundIds);
      const before = order.refundedKopecks;
      order.registerReturn(plan.items, {
        refundedKopecks: outcome.refundedKopecks,
        refundIds: outcome.refunds.map((r) => r.refundId),
      });
      await this.deps.catalog.releaseStock(plan.items);
      await this.deps.orders.save(order);
      return {
        status: 'refunded',
        order: toOrderView(order),
        refund: {
          amountKopecks: order.refundedKopecks - before,
          refunds: outcome.refunds.filter((r) => !announced.has(r.refundId)),
        },
      } as RefundOrderItemsResult;
    });
  }
}

/**
 * Administrators record that the warehouse started assembling an order (paid or not).
 * From then on the order can no longer be cancelled.
 */
export class StartOrderAssembly {
  constructor(
    private readonly deps: { orders: OrderRepository; clock: Clock; tx: TransactionManager },
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    requireRole(principal, 'admin');
    return this.deps.tx.run(async () => {
      const order = await this.deps.orders.findByIdForUpdate(orderId);
      if (!order || !canManageOrder(principal, order)) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      order.startAssembly(this.deps.clock.now());
      await this.deps.orders.save(order);
      return toOrderView(order);
    });
  }
}

/** Administrators mark a paid order as delivered; after that it can no longer be cancelled. */
export class MarkOrderDelivered {
  constructor(
    private readonly deps: { orders: OrderRepository; clock: Clock; tx: TransactionManager },
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    requireRole(principal, 'admin');
    return this.deps.tx.run(async () => {
      const order = await this.deps.orders.findByIdForUpdate(orderId);
      if (!order || !canManageOrder(principal, order)) {
        throw notFoundError('order_not_found', 'Order not found');
      }
      order.markDelivered(this.deps.clock.now());
      await this.deps.orders.save(order);
      return toOrderView(order);
    });
  }
}

export class ListOrders {
  constructor(private readonly deps: { orders: OrderRepository }) {}

  /** Customers see their own orders; managers and administrators those delivered to their region. */
  async execute(principal: Principal): Promise<OrderView[]> {
    assertMayLookAtOrders(principal);
    let orders: Order[];
    if (!isRegionalStaff(principal.role)) {
      orders = await this.deps.orders.findByUserId(principal.userId);
    } else {
      orders = principal.region ? await this.deps.orders.findByRegion(principal.region) : [];
    }
    return orders.map(toOrderView);
  }
}

export class GetOrder {
  constructor(private readonly deps: { orders: OrderRepository }) {}

  async execute(principal: Principal, orderId: string): Promise<OrderView> {
    assertMayLookAtOrders(principal);
    return toOrderView(assertCanView(await this.deps.orders.findById(orderId), principal));
  }
}
