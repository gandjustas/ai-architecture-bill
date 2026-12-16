import { Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../domain/shared/errors';
import { StockManager } from './ports/stockManager';
import { RefundResult, RefundService } from './ports/refundService';

export interface RefundOrderItemCommand {
  readonly itemId: string;
  readonly quantity: number;
}

export interface RefundOrderPartCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
  /** Region of the refunding manager/admin — refunds are region-scoped. */
  readonly region: string | null;
  /** Positions to return — each item is identified by its order-item id. */
  readonly items: RefundOrderItemCommand[];
  /** Cancellation/refund reason — carried by every refund. */
  readonly reason: string;
}

export interface RefundOrderPartResult {
  readonly order: Order;
  readonly refunds: RefundResult[];
  readonly refundAmountKopecks: number;
}

/**
 * Refunds money for returned positions of an order — without cancelling it.
 * - Manager/admin of the order's region only.
 * - Positions are validated against the original order quantities and the
 *   quantities already returned (across past successful refunds).
 * - The refund amount is computed from the returned positions with the order's
 *   discount applied proportionally (full refund of the whole order → exactly the total).
 * - The refund is distributed across the order's successful payments.
 * - The sum of refunds for the order must not exceed the amount actually paid.
 * - Returned positions are returned to stock (only after the refund succeeds).
 * Order status is left unchanged — the order is neither cancelled nor delivered.
 */
export class RefundOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly refunds: RefundService,
    private readonly stock: StockManager,
  ) {}

  async execute(command: RefundOrderPartCommand): Promise<RefundOrderPartResult> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Reason is required');
    }
    if (!Array.isArray(command.items) || command.items.length === 0) {
      throw new ValidationError('At least one position must be returned');
    }
    const reason = command.reason.trim();

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    // Cancelled/delivered orders are terminal — refunds are handled by the cancel flow.
    if (order.status === 'cancelled') throw new ConflictError('Cannot refund a cancelled order');
    if (order.status === 'delivered') throw new ConflictError('Cannot refund a delivered order');

    // Access gate: manager/admin of the order's region only.
    if (command.role === 'customer') {
      throw new ForbiddenError('Customers cannot refund orders');
    }
    if (command.role !== 'manager' && command.role !== 'admin') {
      throw new ForbiddenError('You are not allowed to refund orders');
    }
    if (!command.region || order.deliveryRegion !== command.region) {
      throw new ForbiddenError('You can only refund orders in your region');
    }

    // Aggregate requested quantities per order item.
    const byId = new Map(order.items.map((i) => [i.id, i]));
    const requested = new Map<string, number>();
    for (const it of command.items) {
      if (!it || !it.itemId) throw new ValidationError('Position itemId is required');
      if (!Number.isInteger(it.quantity) || it.quantity <= 0) {
        throw new ValidationError('Position quantity must be a positive integer');
      }
      if (!byId.has(it.itemId)) throw new ValidationError(`Order item ${it.itemId} not found in the order`);
      requested.set(it.itemId, (requested.get(it.itemId) ?? 0) + it.quantity);
    }

    // How much of each position was already returned across past successful refunds.
    const balance = await this.refunds.refundBalance(order.id);
    const remaining = new Map<string, number>();
    for (const item of order.items) {
      remaining.set(item.id, item.quantity - (balance.returnedQuantityByItem[item.id] ?? 0));
    }

    for (const [itemId, qty] of requested) {
      const original = byId.get(itemId)!;
      const allowed = remaining.get(itemId) ?? 0;
      if (qty > allowed) {
        throw new ValidationError(
          `Cannot return ${qty} units of "${original.productName}" — only ${allowed} remaining in the order`,
        );
      }
    }

    // Compute the refund amount: returned positions with the discount applied proportionally.
    let returnedSubtotal = 0;
    const returnedItems = [];
    for (const [itemId, qty] of requested) {
      const item = byId.get(itemId)!;
      returnedSubtotal += item.unitPriceKopecks * qty;
      returnedItems.push({ orderItemId: item.id, productId: item.productId, quantity: qty });
    }
    if (returnedSubtotal <= 0) throw new ValidationError('Returned positions have no value');
    if (order.subtotalKopecks <= 0) throw new ValidationError('Order has no subtotal');
    const refundAmount = Math.floor((returnedSubtotal * order.totalKopecks) / order.subtotalKopecks);
    if (refundAmount <= 0) throw new ValidationError('Refund amount is zero');

    // The sum of all refunds for the order must not exceed what was actually paid.
    const remainingRefundable = balance.paidKopecks - balance.refundedKopecks;
    if (refundAmount > remainingRefundable) {
      throw new ConflictError(
        `Refund amount (${refundAmount}) exceeds the remaining refundable amount (${remainingRefundable})`,
      );
    }

    // Refund (distributed across the order's successful payments) then restock.
    const refunds = await this.refunds.refundPart({
      orderId: order.id,
      amountKopecks: refundAmount,
      reason,
      returnedItems,
    });
    for (const item of returnedItems) {
      await this.stock.increment(item.productId, item.quantity);
    }

    return { order, refunds, refundAmountKopecks: refundAmount };
  }
}
