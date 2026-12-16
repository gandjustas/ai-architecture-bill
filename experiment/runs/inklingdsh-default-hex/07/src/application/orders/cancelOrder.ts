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
  /** Cancellation reason — required, carried by the refund and the notification. */
  readonly reason: string;
  /** Email of the customer (for the cancellation notification). */
  readonly email?: string;
}

export interface CancelOrderResult {
  readonly order: Order;
  /** Present when the order was paid — money was returned via the same provider. */
  readonly refund: RefundResult | null;
}

/**
 * Cancels an order and returns reserved stock to the catalog.
 * - Paid orders may be cancelled only before assembly starts (full refund, then cancel).
 * - Unpaid orders may be cancelled only before assembly starts (plain cancel, stock returned).
 * - Once assembly has started the order cannot be cancelled (paid or not).
 * - delivered → rejected; cancelled → rejected.
 * Only the order owner or an admin may cancel.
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

    if (command.role !== 'admin' && order.userId !== command.userId) {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    // Assembly started → the order can no longer be cancelled (paid or not).
    if (order.assemblyStartedAt) {
      throw new ConflictError('Cannot cancel an order that assembly has started');
    }

    const wasPaid = order.status === 'paid';

    // Resolve the refund first (paid orders only): if it fails, nothing is persisted.
    let refund: RefundResult | null = null;
    if (wasPaid) {
      refund = await this.refunds.refundOrder({
        orderId: order.id,
        amountKopecks: order.totalKopecks,
        reason,
      });
    }

    // Return stock before marking the order cancelled.
    for (const item of order.items) {
      await this.stock.increment(item.productId, item.quantity);
    }

    const cancelled = cancelOrder(order, reason); // throws ConflictError if delivered/cancelled/assembled
    const saved = await this.orders.save(cancelled);

    // Notify the customer (best effort — never fail a cancel because of a notification hiccup).
    if (command.email) {
      try {
        await this.notifications.sendOrderCancelled({
          email: command.email,
          orderId: saved.id,
          currency: saved.currency,
          refundedAmountKopecks: refund ? order.totalKopecks : null,
          refundId: refund?.refundId ?? null,
          reason,
        });
      } catch {
        // ignore — notification is best-effort
      }
    }

    return { order: saved, refund };
  }
}
