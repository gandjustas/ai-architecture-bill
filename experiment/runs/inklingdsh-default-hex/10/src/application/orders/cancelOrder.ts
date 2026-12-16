import { cancelOrder, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../domain/shared/errors';
import { StockManager } from './ports/stockManager';
import { RefundService, RefundResult } from './ports/refundService';
import { NotificationService } from './ports/notificationService';

export interface CancelOrderCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
  /** Region of the canceller (for manager/admin — their orders are region-scoped). */
  readonly region: string | null;
  /** Cancellation reason — required, carried by the refund and the notification. */
  readonly reason: string;
  /** Email of the customer (for the cancellation notification). */
  readonly email?: string;
}

export interface CancelOrderResult {
  readonly order: Order;
  /** Refunds for every successful payment of the order — empty when the order was never paid. */
  readonly refunds: RefundResult[];
}

/**
 * Cancels an order and returns reserved stock to the catalog.
 * - Paid in whole or in parts → every successful payment is refunded (then cancel).
 * - Unpaid → plain cancel, stock returned.
 * - Once assembly has started the order cannot be cancelled (paid or not).
 * - delivered → rejected; cancelled → rejected.
 * Only the order owner (customer) or a manager/admin of the same region may cancel.
 * Delivered/cancelled orders cannot be cancelled; assembled orders cannot be cancelled (paid or not).
 */
export class CancelOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly stock: StockManager,
    private readonly refunds: RefundService,
    private readonly notifications: NotificationService,
  ) {}

  async execute(command: CancelOrderCommand): Promise<CancelOrderResult> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Reason is required');
    }
    const reason = command.reason.trim();

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role === 'customer') {
      if (order.userId !== command.userId) {
        throw new ForbiddenError('You can only cancel your own orders');
      }
    } else if (command.role === 'manager' || command.role === 'admin') {
      // Region-scoped: only orders in the canceller's region may be cancelled.
      if (!command.region || order.deliveryRegion !== command.region) {
        throw new ForbiddenError('You can only cancel orders in your region');
      }
    } else {
      throw new ForbiddenError('You are not allowed to cancel orders');
    }

    // Assembly started → the order can no longer be cancelled (paid or not).
    if (order.assemblyStartedAt) {
      throw new ConflictError('Cannot cancel an order that assembly has started');
    }

    // Refund every successful payment first (no-op for an unpaid order):
    // if any refund fails, nothing is persisted.
    const refunds = await this.refunds.refundOrder({
      orderId: order.id,
      reason,
      returnedItems: order.items.map((item) => ({
        orderItemId: item.id,
        productId: item.productId,
        quantity: item.quantity,
      })),
    });

    // Return stock before marking the order cancelled.
    for (const item of order.items) {
      await this.stock.increment(item.productId, item.quantity);
    }

    const cancelled = cancelOrder(order, reason); // throws ConflictError if delivered/cancelled/assembled
    const saved = await this.orders.save(cancelled);

    const totalRefunded = refunds.reduce((sum, r) => sum + r.amountKopecks, 0);

    // Notify the customer (best effort — never fail a cancel because of a notification hiccup).
    if (command.email) {
      try {
        await this.notifications.sendOrderCancelled({
          email: command.email,
          orderId: saved.id,
          currency: saved.currency,
          refundedAmountKopecks: totalRefunded > 0 ? totalRefunded : null,
          refundIds: refunds.map((r) => r.refundId),
          reason,
        });
      } catch {
        // ignore — notification is best-effort
      }
    }

    return { order: saved, refunds };
  }
}
