import { cancelOrder, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ForbiddenError, NotFoundError, ValidationError } from '../../domain/shared/errors';
import { StockManager } from './ports/stockManager';
import { RefundService, RefundResult } from './ports/refundService';
import { NotificationService } from './ports/notificationService';

export interface CancelOrderCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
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
 * - pending_payment → plain cancel (stock is returned).
 * - paid → full refund via the same provider the order was paid with, then cancel.
 * - delivered → rejected (cannot cancel a delivered order).
 * - cancelled → rejected.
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

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role !== 'admin' && order.userId !== command.userId) {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    const wasPaid = order.status === 'paid';

    // Resolve the refund first (paid orders only): if it fails, nothing is persisted.
    let refund: RefundResult | null = null;
    if (wasPaid) {
      refund = await this.refunds.refundOrder({ orderId: order.id, amountKopecks: order.totalKopecks });
    }

    // Return stock before marking the order cancelled.
    for (const item of order.items) {
      await this.stock.increment(item.productId, item.quantity);
    }

    const cancelled = cancelOrder(order); // throws ConflictError if delivered/cancelled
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
        });
      } catch {
        // ignore — notification is best-effort
      }
    }

    return { order: saved, refund };
  }
}
