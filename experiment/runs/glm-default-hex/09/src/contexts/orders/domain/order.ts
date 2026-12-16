import { ValidationError } from '../../../shared/domain/errors';
import {
  Currency,
  MinorUnits,
  assertCurrency,
  assertMinorUnits,
} from '../../../shared/domain/money';
import { EmptyOrderError, InvalidOrderTransitionError } from './errors';
import { DeliveryAddress } from './delivery-address';
import { calculateDiscountMinor } from './discount';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'canceled';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'pending_payment',
  'paid',
  'delivered',
  'canceled',
];

const MAX_REASON_LENGTH = 500;

/**
 * The cancellation reason is provided by whoever cancels and is required:
 * it is stored on the order, attached to the refund and included in the
 * buyer's notification.
 */
export function ensureValidCancellationReason(reason: string): string {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new ValidationError('Cancellation reason is required');
  }
  const trimmed = reason.trim();
  if (trimmed.length > MAX_REASON_LENGTH) {
    throw new ValidationError(
      `Cancellation reason must be at most ${MAX_REASON_LENGTH} characters long`,
    );
  }
  return trimmed;
}

export class OrderItem {
  constructor(
    public readonly productId: string,
    public readonly title: string,
    /** Price per unit in the ORDER's currency. */
    public readonly unitPriceMinor: MinorUnits,
    public readonly quantity: number,
  ) {}

  get subtotalMinor(): MinorUnits {
    return this.unitPriceMinor * this.quantity;
  }
}

export interface OrderItemInput {
  productId: string;
  title: string;
  unitPriceMinor: MinorUnits;
  quantity: number;
}

export interface OrderState {
  id: string;
  userId: string;
  status: OrderStatus;
  currency: Currency;
  deliveryAddress: DeliveryAddress;
  items: readonly OrderItem[];
  totalMinor: MinorUnits;
  discountMinor: MinorUnits;
  promoCode: string | null;
  packingStarted: boolean;
  cancellationReason: string | null;
  createdAt: Date;
}

/**
 * Aggregate root. Owns status transitions and pricing:
 * totalMinor = items sum − discount (the pricing policy lives in discount.ts;
 * discountMinor/promoCode are stored for transparency). All money operations
 * — payment, refund, the minimum-amount rule — work with this post-discount
 * total. An order lives in a single currency; mixing currencies is rejected
 * at checkout (PlaceOrder use case validates the catalog snapshots before
 * Order.place is called).
 *
 * Lifecycle: pending_payment → paid → delivered. Packing is a one-way flag
 * (packingStarted) that staff set once; from that moment the order can no
 * longer be canceled, whether it is paid or not.
 */
export class Order {
  private constructor(
    public readonly id: string,
    public readonly userId: string,
    public readonly currency: Currency,
    public readonly deliveryAddress: DeliveryAddress,
    public readonly items: readonly OrderItem[],
    public readonly totalMinor: MinorUnits,
    public readonly discountMinor: MinorUnits,
    public readonly promoCode: string | null,
    private statusValue: OrderStatus,
    private packingStartedValue: boolean,
    private cancellationReasonValue: string | null,
    public readonly createdAt: Date,
  ) {}

  get status(): OrderStatus {
    return this.statusValue;
  }

  /** The delivery region, taken from the delivery address specified at checkout. */
  get deliveryRegion(): string {
    return this.deliveryAddress.region.value;
  }

  get packingStarted(): boolean {
    return this.packingStartedValue;
  }

  get cancellationReason(): string | null {
    return this.cancellationReasonValue;
  }

  static place(input: {
    id: string;
    userId: string;
    currency: Currency;
    deliveryAddress: {
      region: string;
      details: string;
    };
    items: readonly OrderItemInput[];
    promoCode?: string;
    createdAt: Date;
  }): Order {
    assertCurrency(input.currency);
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new EmptyOrderError('An order must contain at least one item');
    }
    const deliveryAddress = DeliveryAddress.create(input.deliveryAddress);
    const items = input.items.map((item) => {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError('Order item quantity must be a positive integer');
      }
      assertMinorUnits(item.unitPriceMinor, 'unitPriceMinor');
      if (!Number.isSafeInteger(item.unitPriceMinor * item.quantity)) {
        throw new ValidationError('Order item subtotal exceeds the allowed maximum');
      }
      const title = item.title.trim();
      if (title.length === 0) {
        throw new ValidationError('Order item title is required');
      }
      return new OrderItem(item.productId, title, item.unitPriceMinor, item.quantity);
    });
    const grossTotal = items.reduce((sum, item) => sum + item.subtotalMinor, 0);
    if (!Number.isSafeInteger(grossTotal)) {
      throw new ValidationError('Order total exceeds the allowed maximum');
    }
    const { discountMinor, promoCode } = calculateDiscountMinor(
      grossTotal,
      input.currency,
      input.promoCode,
    );
    const total = grossTotal - discountMinor;
    if (!Number.isSafeInteger(total)) {
      throw new ValidationError('Order total exceeds the allowed maximum');
    }
    return new Order(
      input.id,
      input.userId,
      input.currency,
      deliveryAddress,
      items,
      total,
      discountMinor,
      promoCode,
      'pending_payment',
      false,
      null,
      input.createdAt,
    );
  }

  static rehydrate(state: OrderState): Order {
    if (!ORDER_STATUSES.includes(state.status)) {
      throw new ValidationError(`Unknown order status: ${String(state.status)}`);
    }
    assertCurrency(state.currency);
    return new Order(
      state.id,
      state.userId,
      state.currency,
      state.deliveryAddress,
      state.items,
      state.totalMinor,
      state.discountMinor,
      state.promoCode,
      state.status,
      state.packingStarted,
      state.cancellationReason,
      state.createdAt,
    );
  }

  markPaid(): void {
    if (this.statusValue !== 'pending_payment') {
      throw new InvalidOrderTransitionError(
        `Order ${this.id} cannot be marked as paid from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'paid';
  }

  /** One-way operational flag: once packing starts, the order is uncancellable. */
  startPacking(): void {
    if (this.statusValue !== 'pending_payment' && this.statusValue !== 'paid') {
      throw new InvalidOrderTransitionError(
        `Packing can only be started for orders awaiting payment or paid ` +
          `(order ${this.id} is "${this.statusValue}")`,
      );
    }
    if (this.packingStartedValue) {
      throw new InvalidOrderTransitionError(`Packing has already started for order ${this.id}`);
    }
    this.packingStartedValue = true;
  }

  /**
   * Possible only while packing has not started — for paid and unpaid orders
   * alike. The reason (given by the canceler) is stored on the order.
   */
  cancel(reason: string): void {
    if (this.packingStartedValue) {
      throw new InvalidOrderTransitionError(
        `Order ${this.id} cannot be canceled: packing has already started`,
      );
    }
    if (this.statusValue !== 'pending_payment' && this.statusValue !== 'paid') {
      throw new InvalidOrderTransitionError(
        `Only orders awaiting payment or paid (and not yet delivered) can be canceled ` +
          `(order ${this.id} is "${this.statusValue}")`,
      );
    }
    this.statusValue = 'canceled';
    this.cancellationReasonValue = ensureValidCancellationReason(reason);
  }

  markDelivered(): void {
    if (this.statusValue !== 'paid') {
      throw new InvalidOrderTransitionError(
        `Only paid orders can be marked as delivered (order ${this.id} is "${this.statusValue}")`,
      );
    }
    this.statusValue = 'delivered';
  }
}
