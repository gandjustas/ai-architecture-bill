import { ConflictError, ValidationError } from '../../../shared/domain/errors';
import {
  Currency,
  MinorUnits,
  assertCurrency,
  assertMinorUnits,
} from '../../../shared/domain/money';
import { EmptyOrderError, InvalidOrderTransitionError } from './errors';
import { DeliveryAddress } from './delivery-address';
import { allocateDiscountMinor, calculateDiscountMinor } from './discount';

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
  private refundedQuantityValue: number;

  constructor(
    public readonly productId: string,
    public readonly title: string,
    /** Price per unit in the ORDER's currency. */
    public readonly unitPriceMinor: MinorUnits,
    public readonly quantity: number,
    refundedQuantity = 0,
  ) {
    if (!Number.isInteger(refundedQuantity) || refundedQuantity < 0 || refundedQuantity > quantity) {
      throw new ValidationError('Invalid refunded quantity');
    }
    this.refundedQuantityValue = refundedQuantity;
  }

  get subtotalMinor(): MinorUnits {
    return this.unitPriceMinor * this.quantity;
  }

  get refundedQuantity(): number {
    return this.refundedQuantityValue;
  }

  /** Units not refunded yet (they return to stock on order cancellation). */
  get refundableQuantity(): number {
    return this.quantity - this.refundedQuantityValue;
  }

  applyRefund(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > this.refundableQuantity) {
      throw new ValidationError('Invalid refund quantity');
    }
    this.refundedQuantityValue += quantity;
  }
}

export interface OrderItemInput {
  productId: string;
  title: string;
  unitPriceMinor: MinorUnits;
  quantity: number;
}

export interface RefundPlanItem {
  productId: string;
  quantity: number;
  amountMinor: MinorUnits;
}

export interface RefundPlan {
  items: RefundPlanItem[];
  amountMinor: MinorUnits;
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
  refundedMinor: MinorUnits;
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
 * longer be canceled, whether it is paid or not. Items can be partially
 * refunded without canceling the order (calculateRefund/applyRefund); the
 * money actually moved is validated by the payments context (paid-based cap).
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
    private refundedMinorValue: MinorUnits,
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

  /** Total money refunded for this order's items so far. */
  get refundedMinor(): MinorUnits {
    return this.refundedMinorValue;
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
      0,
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
      state.refundedMinor,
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

  /**
   * Computes (purely) a partial item refund: per-item net prices (the order
   * discount is allocated across items proportionally), guards against
   * refunding more units than bought and more money than the order total
   * minus already refunded (the actually-paid-based cap is enforced by the
   * payments context).
   */
  calculateRefund(requests: readonly { productId: string; quantity: number }[]): RefundPlan {
    if (this.statusValue !== 'paid' && this.statusValue !== 'delivered') {
      throw new InvalidOrderTransitionError(
        `Only paid orders can be partially refunded (order ${this.id} is "${this.statusValue}")`,
      );
    }
    if (!Array.isArray(requests) || requests.length === 0) {
      throw new ValidationError('Refund must specify at least one item');
    }
    const shares = allocateDiscountMinor(
      this.discountMinor,
      this.items.map((item) => item.subtotalMinor),
    );
    const indexByProduct = new Map(this.items.map((item, index) => [item.productId, index]));
    const planItems: RefundPlanItem[] = [];
    let amountMinor: MinorUnits = 0;
    for (const request of requests) {
      const index = indexByProduct.get(request.productId);
      if (index === undefined) {
        throw new ValidationError(`Product ${request.productId} is not in the order`);
      }
      const item = this.items[index];
      if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
        throw new ValidationError('Refund quantity must be a positive integer');
      }
      if (item.refundedQuantity + request.quantity > item.quantity) {
        throw new ValidationError(
          `Only ${item.refundableQuantity} more unit(s) of "${item.title}" can be refunded`,
          { productId: item.productId, refundableQuantity: item.refundableQuantity },
        );
      }
      const netSubtotal = item.subtotalMinor - shares[index];
      const itemAmount = Math.round((netSubtotal * request.quantity) / item.quantity);
      planItems.push({
        productId: item.productId,
        quantity: request.quantity,
        amountMinor: itemAmount,
      });
      amountMinor += itemAmount;
    }
    // Never plan more money than the order total minus what is refunded already.
    const refundableMoney = this.totalMinor - this.refundedMinorValue;
    if (amountMinor > refundableMoney) {
      amountMinor = refundableMoney;
    }
    if (amountMinor <= 0) {
      throw new ConflictError('There is nothing left to refund for this order');
    }
    return { items: planItems, amountMinor };
  }

  /** Records the executed refund on the aggregate (called after money moved). */
  applyRefund(plan: RefundPlan): void {
    const itemByProduct = new Map(this.items.map((item) => [item.productId, item]));
    for (const planItem of plan.items) {
      const item = itemByProduct.get(planItem.productId);
      if (!item) {
        throw new ValidationError(`Product ${planItem.productId} is not in the order`);
      }
      item.applyRefund(planItem.quantity);
    }
    this.refundedMinorValue += plan.amountMinor;
  }
}
