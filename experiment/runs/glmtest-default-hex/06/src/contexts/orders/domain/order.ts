import { ConflictError, ValidationError } from '../../../shared/errors';
import { Currency, validateCurrency } from '../../../shared/money';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: string;
  title: string;
  /** Unit price in minor units of the order currency. */
  unitPriceMinorUnits: number;
  quantity: number;
  currency: Currency;
}

const STATUSES: readonly OrderStatus[] = ['pending', 'paid', 'delivered', 'cancelled'];

export function validateCancellationReason(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('cancellation reason is required');
  }
  const reason = raw.trim();
  if (reason.length > 500) {
    throw new ValidationError('cancellation reason must be at most 500 characters');
  }
  return reason;
}

/**
 * Order aggregate. Lifecycle: pending -> paid -> (assembly) -> delivered,
 * with cancellation only from the pre-assembly window:
 * an order whose assembly has started can no longer be cancelled, paid or
 * not. Prices are immutable snapshots taken at checkout time, all in one
 * currency.
 */
export class Order {
  private _status: OrderStatus;
  private _assemblyStarted: boolean;
  private _cancellationReason: string | null;

  private constructor(
    readonly id: string,
    readonly userId: string,
    readonly currency: Currency,
    readonly items: readonly OrderItem[],
    readonly createdAt: Date,
    status: OrderStatus,
    assemblyStarted: boolean,
    cancellationReason: string | null,
  ) {
    this._status = status;
    this._assemblyStarted = assemblyStarted;
    this._cancellationReason = cancellationReason;
  }

  get status(): OrderStatus {
    return this._status;
  }

  get assemblyStarted(): boolean {
    return this._assemblyStarted;
  }

  get cancellationReason(): string | null {
    return this._cancellationReason;
  }

  get totalMinorUnits(): number {
    return this.items.reduce(
      (sum, item) => sum + item.unitPriceMinorUnits * item.quantity,
      0,
    );
  }

  static place(id: string, userId: string, items: OrderItem[], createdAt = new Date()): Order {
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new ValidationError('userId is required');
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('order must contain at least one item');
    }
    for (const item of items) {
      if (typeof item.productId !== 'string' || item.productId.length === 0) {
        throw new ValidationError('order item productId is required');
      }
      if (typeof item.title !== 'string' || item.title.length === 0) {
        throw new ValidationError('order item title is required');
      }
      if (!Number.isInteger(item.unitPriceMinorUnits) || item.unitPriceMinorUnits < 0) {
        throw new ValidationError('order item price must be a non-negative integer');
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        throw new ValidationError('order item quantity must be a positive integer');
      }
      validateCurrency(item.currency);
    }
    const currency = items[0].currency;
    if (items.some((item) => item.currency !== currency)) {
      throw new ConflictError('all items of an order must be in the same currency');
    }
    return new Order(
      id,
      userId,
      currency,
      items.map((item) => ({ ...item })),
      createdAt,
      'pending',
      false,
      null,
    );
  }

  static fromPersistence(
    id: string,
    userId: string,
    currency: string,
    status: string,
    items: OrderItem[],
    createdAt: Date,
    assemblyStarted: boolean,
    cancellationReason: string | null,
  ): Order {
    if (!STATUSES.includes(status as OrderStatus)) {
      throw new ValidationError(`unknown order status: ${status}`);
    }
    return new Order(
      id,
      userId,
      validateCurrency(currency),
      items,
      createdAt,
      status as OrderStatus,
      assemblyStarted,
      cancellationReason,
    );
  }

  /** Starts the picking/packing stage. Allowed while pending or paid, once. */
  startAssembly(): void {
    if (this._status !== 'pending' && this._status !== 'paid') {
      throw new ConflictError(`order in status "${this._status}" cannot enter assembly`);
    }
    if (this._assemblyStarted) {
      throw new ConflictError('assembly has already started');
    }
    this._assemblyStarted = true;
  }

  /**
   * Throws when the order cannot be cancelled in its current state. Called
   * by the use case before any money moves (before the refund).
   */
  ensureCancellable(): void {
    if (this._status === 'cancelled') {
      throw new ConflictError('order is already cancelled');
    }
    if (this._status === 'delivered') {
      throw new ConflictError('delivered orders cannot be cancelled');
    }
    if (this._assemblyStarted) {
      throw new ConflictError('assembly has started, the order can no longer be cancelled');
    }
  }

  /**
   * Cancels the order. The reason given by the caller is kept on the order
   * and travels into the refund and the buyer notification.
   */
  cancel(reason: string): void {
    this.ensureCancellable();
    this._cancellationReason = validateCancellationReason(reason);
    this._status = 'cancelled';
  }

  markPaid(): void {
    if (this._status !== 'pending') {
      throw new ConflictError(`order in status "${this._status}" cannot be paid`);
    }
    this._status = 'paid';
  }

  /** Marks a paid order as delivered. Delivered orders are final. */
  markDelivered(): void {
    if (this._status !== 'paid') {
      throw new ConflictError(`order in status "${this._status}" cannot be delivered`);
    }
    this._status = 'delivered';
  }
}
