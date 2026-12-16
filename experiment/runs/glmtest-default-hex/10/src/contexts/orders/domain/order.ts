import { ConflictError, ValidationError } from '../../../shared/errors';
import { Currency, validateCurrency } from '../../../shared/money';
import { Region, validateRegion } from '../../../shared/regions';
import { OrderDiscount, resolveDiscount } from './discount';
import { validateDeliveryAddress } from './delivery';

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

export interface OrderPlacementOptions {
  /** Optional promo code entered by the buyer at checkout. */
  promoCode?: unknown;
  /** Delivery address entered by the buyer; its region scopes staff access. */
  deliveryAddress?: unknown;
  createdAt?: Date;
}

/**
 * Order aggregate. Lifecycle: pending -> paid -> (assembly) -> delivered,
 * with cancellation only from the pre-assembly window. The total is an
 * immutable snapshot taken at checkout: subtotal (sum of price x quantity)
 * minus the discount resolved at placement time; all in one currency.
 */
export class Order {
  private _status: OrderStatus;
  private _assemblyStarted: boolean;
  private _cancellationReason: string | null;
  private readonly _subtotalMinorUnits: number;
  private readonly _discount: OrderDiscount;

  private constructor(
    readonly id: string,
    readonly userId: string,
    readonly currency: Currency,
    readonly deliveryRegion: Region,
    readonly deliveryAddress: string,
    readonly items: readonly OrderItem[],
    readonly createdAt: Date,
    status: OrderStatus,
    assemblyStarted: boolean,
    cancellationReason: string | null,
    subtotalMinorUnits: number,
    discount: OrderDiscount,
  ) {
    this._status = status;
    this._assemblyStarted = assemblyStarted;
    this._cancellationReason = cancellationReason;
    this._subtotalMinorUnits = subtotalMinorUnits;
    this._discount = discount;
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

  /** Sum of price x quantity over all items, before any discount. */
  get subtotalMinorUnits(): number {
    return this._subtotalMinorUnits;
  }

  get discountPercent(): number {
    return this._discount.percent;
  }

  get discountSource(): OrderDiscount['source'] {
    return this._discount.source;
  }

  get discountMinorUnits(): number {
    return this._discount.amountMinorUnits;
  }

  /** Payable amount: subtotal minus discount, in minor units. */
  get totalMinorUnits(): number {
    return this._subtotalMinorUnits - this._discount.amountMinorUnits;
  }

  static place(
    id: string,
    userId: string,
    items: OrderItem[],
    options: OrderPlacementOptions = {},
  ): Order {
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
    const delivery = validateDeliveryAddress(options.deliveryAddress);
    const subtotalMinorUnits = items.reduce(
      (sum, item) => sum + item.unitPriceMinorUnits * item.quantity,
      0,
    );
    const discount = resolveDiscount(subtotalMinorUnits, currency, options.promoCode);
    return new Order(
      id,
      userId,
      currency,
      delivery.region,
      delivery.address,
      items.map((item) => ({ ...item })),
      options.createdAt ?? new Date(),
      'pending',
      false,
      null,
      subtotalMinorUnits,
      discount,
    );
  }

  static fromPersistence(data: {
    id: string;
    userId: string;
    currency: string;
    deliveryRegion: string;
    deliveryAddress: string;
    status: string;
    items: OrderItem[];
    createdAt: Date;
    assemblyStarted: boolean;
    cancellationReason: string | null;
    subtotalMinorUnits: number;
    discountPercent: number;
    discountSource: string | null;
    discountMinorUnits: number;
  }): Order {
    if (!STATUSES.includes(data.status as OrderStatus)) {
      throw new ValidationError(`unknown order status: ${data.status}`);
    }
    return new Order(
      data.id,
      data.userId,
      validateCurrency(data.currency),
      validateRegion(data.deliveryRegion),
      data.deliveryAddress,
      data.items,
      data.createdAt,
      data.status as OrderStatus,
      data.assemblyStarted,
      data.cancellationReason,
      data.subtotalMinorUnits,
      {
        percent: data.discountPercent,
        amountMinorUnits: data.discountMinorUnits,
        source: (data.discountSource as OrderDiscount['source']) ?? null,
      },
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
