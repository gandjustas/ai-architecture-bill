import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { RefundService, RefundSummary, RefundItemSummary } from '../ports/refundService.js';
import type { NotificationService } from '../ports/notificationService.js';
import type { UserRole } from '../../users/domain/user.js';
import { canCancelAnyOrder, sameRegion } from '../../users/domain/user.js';
import { assertValidCancellationReason, type Order as OrderType } from '../domain/order.js';

export interface CancelOrderDeps {
  orders: OrdersRepository;
  stock: StockService;
  /** Refund of the remaining payments through the providers used to pay. */
  refunds: RefundService;
  notifications: NotificationService;
  transactionManager: TransactionManager;
}

export interface CancelOrderResult {
  order: OrderType;
  /** All refunds created for the order (empty when the order was never paid
   *  or nothing remained to refund). */
  refunds: RefundSummary[];
}

/** Quantities already returned by prior refunds (per product), from the
 *  recorded refund rows. */
function refundedByProduct(refunds: RefundSummary[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of refunds) {
    for (const item of r.items ?? []) {
      map.set(item.productId, (map.get(item.productId) ?? 0) + item.quantity);
    }
  }
  return map;
}

/**
 * Cancels an unpaid or partially paid or paid (but never delivered) order —
 * only while assembly hasn't started.
 * - reason: required, passed by the caller; lands in the refund rows and in the
 *   buyer notification.
 * - pending_payment / partial payment: remaining stock is returned; remaining
 *   payments are refunded through the same provider that was used to pay.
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

    // Remaining items — earlier partial refunds may already have returned some.
    const priorRefunds = await this.deps.refunds.findByOrderId(order.id);
    const returned = refundedByProduct(priorRefunds);
    const remainingItems: RefundItemSummary[] = [];
    for (const item of order.items) {
      const left = item.quantity - (returned.get(item.productId) ?? 0);
      if (left > 0) {
        remainingItems.push({ productId: item.productId, quantity: left });
      }
    }

    // Refund before touching the transaction (mirrors charge-then-markPaid in PayOrder).
    // Returns one summary per payment that had money to return; empty when there is nothing to refund.
    const refunds = await this.deps.refunds.execute(order.id, remainingItems, reason);

    const cancelled = await this.deps.transactionManager.withTransaction(async (tx) => {
      for (const item of remainingItems) {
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
