import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { RefundService, RefundSummary } from '../ports/refundService.js';
import type { NotificationService } from '../ports/notificationService.js';
import type { UserRole } from '../../users/domain/user.js';
import { canCancelAnyOrder, sameRegion } from '../../users/domain/user.js';
import { assertValidCancellationReason, type Order as OrderType } from '../domain/order.js';

export interface CancelOrderDeps {
  orders: OrdersRepository;
  stock: StockService;
  /** Refund of the succeeded payments through the providers used to pay. */
  refunds: RefundService;
  notifications: NotificationService;
  transactionManager: TransactionManager;
}

export interface CancelOrderResult {
  order: OrderType;
  /** All refunds created for the order (empty when the order was never paid). */
  refunds: RefundSummary[];
}

/**
 * Cancels an unpaid or partially paid or paid (but never delivered) order —
 * only while assembly hasn't started.
 * - reason: required, passed by the caller; lands in the refund rows and in the
 *   buyer notification.
 * - pending_payment / partial payment: stock is returned; every succeeded
 *   payment is refunded through the same provider that was used to pay.
 * - assembly started: rejected (paid or not).
 * - delivered / cancelled: rejected.
 */
export class CancelOrder {
  constructor(private readonly deps: CancelOrderDeps) {}

  async execute(orderId: string, userId: string, role: UserRole, reasonInput: unknown, viewerRegion: string | null = null): Promise<CancelOrderResult> {
    assertValidCancellationReason(reasonInput);
    const reason = reasonInput.trim();
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== userId) {
      if (!canCancelAnyOrder(role)) {
        throw new ForbiddenError('you can only cancel your own orders');
      }
      if (!sameRegion(order.deliveryRegion, viewerRegion)) {
        throw new ForbiddenError('you can only cancel orders in your region');
      }
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('order is cancelled');
    }
    if (order.status === 'delivered') {
      throw new ConflictError('delivered order cannot be cancelled');
    }
    if (order.assemblyStartedAt) {
      throw new ConflictError('assembly has already started — the order cannot be cancelled');
    }

    // Refund before touching the transaction (mirrors charge-then-markPaid in PayOrder).
    // Returns one summary per succeeded payment; empty when the order was never paid.
    const refunds = await this.deps.refunds.execute(order.id, reason);

    const cancelled = await this.deps.transactionManager.withTransaction(async (tx) => {
      for (const item of order.items) {
        await this.deps.stock.incrementStock(item.productId, item.quantity, tx);
      }
      return this.deps.orders.updateStatus(
        order.id,
        'cancelled',
        { cancelledAt: new Date() },
        tx,
      );
    });

    // Notification is best-effort after the commit; never hide a cancellation failure.
    try {
      await this.deps.notifications.sendOrderCancelled({
        recipientUserId: order.userId,
        orderId: order.id,
        reason,
        refunded: refunds.length > 0,
        refundAmountKopecks: refunds.length > 0
          ? refunds.reduce((sum, r) => sum + r.amountKopecks, 0)
          : null,
        refunds: refunds.map((r) => ({
          method: r.method,
          amountKopecks: r.amountKopecks,
          providerRef: r.providerRef,
        })),
      });
    } catch {
      // swallow — the buyer notification is a side effect, not a business precondition
    }

    return { order: cancelled, refunds };
  }
}
