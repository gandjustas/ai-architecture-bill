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

/**
 * Order aggregate. State transitions live here: an order can be paid or
 * cancelled only while it is pending (cancelling a paid order is allowed —
 * the use case must return the money first), delivered orders are final.
 * Prices are immutable snapshots taken at checkout time, all in one currency:
 * an order must not mix items priced in different currencies.
 */
export class Order {
  private _status: OrderStatus;

  private constructor(
    readonly id: string,
    readonly userId: string,
    readonly currency: Currency,
    readonly items: readonly OrderItem[],
    readonly createdAt: Date,
    status: OrderStatus,
  ) {
    this._status = status;
  }

  get status(): OrderStatus {
    return this._status;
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
    );
  }

  static fromPersistence(
    id: string,
    userId: string,
    currency: string,
    status: string,
    items: OrderItem[],
    createdAt: Date,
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
    );
  }

  /**
   * Cancels the order. Allowed while it is pending (no money moved) or paid
   * (the use case must return the money first). A delivered order can only
   * be cancelled with the explicit force override granted to administrators.
   */
  cancel(options: { force?: boolean } = {}): void {
    if (this._status === 'cancelled') {
      throw new ConflictError('order is already cancelled');
    }
    if (this._status === 'delivered' && options.force !== true) {
      throw new ConflictError('delivered orders cannot be cancelled');
    }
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
