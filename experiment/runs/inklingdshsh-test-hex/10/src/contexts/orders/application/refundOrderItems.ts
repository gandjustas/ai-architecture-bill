import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { RefundService, RefundSummary, RefundItemSummary } from '../ports/refundService.js';
import type { UserRole } from '../../users/domain/user.js';
import { sameRegion } from '../../users/domain/user.js';
import { assertValidCancellationReason, type Order as OrderType } from '../domain/order.js';

export interface RefundOrderItemsDeps {
  orders: OrdersRepository;
  stock: StockService;
  /** Refund of the remaining payments through the providers used to pay. */
  refunds: RefundService;
  transactionManager: TransactionManager;
}

export interface RefundOrderItemsResult {
  /** The order, after the partial refund (status unchanged). */
  order: OrderType;
  /** Normalized, de-duplicated items that were refunded. */
  items: RefundItemSummary[];
  /** Total amount refunded (with the order discount applied). */
  amountKopecks: number;
  /** Refund rows created by this operation. */
  refunds: RefundSummary[];
}

interface RawItemInput {
  productId: unknown;
  quantity: unknown;
}

/** Validate the caller-supplied items and aggregate duplicates by product. */
function validateItems(rawItems: unknown): RefundItemSummary[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ValidationError('items is required (an array of { productId, quantity })');
  }
  const aggregated = new Map<string, number>();
  rawItems.forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ValidationError(`items[${index}] must be an object with productId and quantity`);
    }
    const item = raw as RawItemInput;
    if (typeof item.productId !== 'string' || item.productId.trim().length === 0) {
      throw new ValidationError(`items[${index}].productId must be a non-empty string`);
    }
    const quantity = item.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
      throw new ValidationError(`items[${index}].quantity must be a positive integer`);
    }
    const productId = item.productId.trim();
    aggregated.set(productId, (aggregated.get(productId) ?? 0) + quantity);
  });
  return [...aggregated.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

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
 * Partial refund: manager/admin return part of the order's items — stock goes
 * back, money goes back through the providers that were used to pay, nothing
 * is cancelled. The amount is the returned items' subtotal adjusted by the
 * order's discount (rounded down, never exceeding the subtotal).
 *
 * - The order must not be cancelled, delivered or in assembly.
 * - Only manager/admin (any region of the order) can refund; they may refund
 *   only orders in their own region.
 * - The sum of all refunds never exceeds what was paid.
 * - Refunded items return to stock and are never refunded twice.
 */
export class RefundOrderItems {
  constructor(private readonly deps: RefundOrderItemsDeps) {}

  async execute(orderId: string, userId: string, role: UserRole, input: unknown, viewerRegion: string | null = null): Promise<RefundOrderItemsResult> {
    if (role !== 'manager' && role !== 'admin') {
      throw new ForbiddenError('only managers and admins can refund orders');
    }

    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new ValidationError('refund input is required ({ items: [{ productId, quantity }], reason })');
    }
    const raw = input as { items?: unknown; reason?: unknown };
    assertValidCancellationReason(raw.reason);
    const reason = raw.reason.trim();
    const items = validateItems(raw.items);

    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!sameRegion(order.deliveryRegion, viewerRegion)) {
      throw new ForbiddenError('you can only refund orders in your region');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('order is cancelled');
    }
    if (order.status === 'delivered') {
      throw new ConflictError('delivered order cannot be refunded');
    }
    if (order.assemblyStartedAt) {
      throw new ConflictError('assembly has already started — the order cannot be refunded');
    }

    const priorRefunds = await this.deps.refunds.findByOrderId(order.id);
    const returned = refundedByProduct(priorRefunds);

    const normalized: RefundItemSummary[] = [];
    for (const { productId, quantity } of items) {
      const orderItem = order.items.find((i) => i.productId === productId);
      if (!orderItem) {
        throw new ValidationError(`product ${productId} is not part of the order`);
      }
      const remaining = orderItem.quantity - (returned.get(productId) ?? 0);
      if (quantity > remaining) {
        throw new ValidationError(`cannot refund ${quantity} unit(s) of product ${productId} — only ${remaining} unit(s) remain to be refunded`);
      }
      normalized.push({ productId, quantity });
    }

    // The refund amount: the returned items' subtotal adjusted by the order's
    // discount (rounded down, never more than the returned subtotal).
    let returnedSubtotal = 0;
    for (const { productId, quantity } of normalized) {
      const orderItem = order.items.find((i) => i.productId === productId)!;
      returnedSubtotal += orderItem.priceKopecks * quantity;
    }
    if (returnedSubtotal <= 0 || order.subtotalKopecks <= 0) {
      throw new ValidationError('returned items have no value — nothing to refund');
    }
    const amountKopecks = Math.floor((returnedSubtotal * order.totalKopecks) / order.subtotalKopecks);
    if (amountKopecks <= 0) {
      throw new ValidationError('refundable amount rounds to zero — nothing to refund');
    }

    // The payments context validates that the amount does not exceed the
    // remaining refundable balance and spreads it across the payments.
    const refunds = await this.deps.refunds.executePartial(order.id, normalized, amountKopecks, reason);

    // Stock back — inside a unit of work. No status change: the order stays
    // exactly where it was (paid or pending_payment).
    await this.deps.transactionManager.withTransaction(async (tx) => {
      for (const item of normalized) {
        await this.deps.stock.incrementStock(item.productId, item.quantity, tx);
      }
    });

    return { order, items: normalized, amountKopecks, refunds };
  }
}
