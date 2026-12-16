import { conflictError, validationError } from '../../shared/kernel/errors';
import { Currency, formatMoney } from '../../shared/kernel/money';
import { parseCancellationReason } from './cancellation-reason';
import { calculateDiscount, parsePromoCode } from './discount-rules';
import { isPayableAmount, MINIMUM_PAYABLE_AMOUNT } from './payment-rules';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

/** Snapshot of a purchased product: later catalog changes do not alter existing orders. */
export interface OrderItem {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

/** What the customer is buying, as priced at checkout; each line carries the currency of its price. */
export interface OrderLine extends OrderItem {
  readonly currency: Currency;
}

export interface OrderProps {
  readonly id: string;
  readonly userId: string;
  readonly items: readonly OrderItem[];
  /** Sum of price x quantity of all lines, before any discount (minor units of `currency`). */
  readonly subtotalKopecks: number;
  /** Discount subtracted from the subtotal. */
  readonly discountKopecks: number;
  /** The percentage the discount amounts to (0 when none). */
  readonly discountPercent: number;
  /** The promo code the customer entered at checkout, if any. */
  readonly promoCode: string | null;
  /** What the customer pays: subtotal minus discount, in minor units of `currency`. Payments, refunds and the minimum amount rule use it. */
  readonly totalKopecks: number;
  /** The single currency of the whole order; payment and refund happen in it. */
  readonly currency: Currency;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly paidAt: Date | null;
  readonly deliveredAt: Date | null;
  /** Set once the warehouse has started picking the order: from then on it can no longer be cancelled. */
  readonly assemblyStartedAt: Date | null;
  readonly cancelledAt: Date | null;
  /** Why the order was cancelled, as stated by whoever cancelled it. */
  readonly cancellationReason: string | null;
  /** Id of the refund (in the payments context) that returned the money of a cancelled paid order. */
  readonly refundId: string | null;
}

/**
 * Lifecycle: pending -> paid -> delivered, and pending|paid -> cancelled.
 * A delivered order is final; a paid order can only be cancelled together with a refund.
 */
export class Order {
  private props: OrderProps;

  private constructor(props: OrderProps) {
    this.props = props;
  }

  /** Creates a new unpaid order; the stock must already be reserved by the caller. */
  static place(input: { id: string; userId: string; items: OrderLine[]; now: Date; promoCode?: unknown }): Order {
    if (input.items.length === 0) {
      throw validationError('empty_order', 'An order must contain at least one item');
    }
    const currencies = new Set(input.items.map((item) => item.currency));
    if (currencies.size > 1) {
      throw conflictError(
        'currency_mismatch',
        'An order cannot mix currencies (found ' + [...currencies].join(', ') + ')',
      );
    }
    const currency = input.items[0].currency;
    let subtotal = 0;
    for (const item of input.items) {
      subtotal += item.unitPriceKopecks * item.quantity;
    }
    if (!Number.isSafeInteger(subtotal)) {
      throw validationError('order_too_large', 'Order total is too large');
    }
    const promoCode = parsePromoCode(input.promoCode);
    const discount = calculateDiscount(subtotal, currency, promoCode);
    return new Order({
      id: input.id,
      userId: input.userId,
      items: input.items.map(({ productId, productName, unitPriceKopecks, quantity }) => ({
        productId,
        productName,
        unitPriceKopecks,
        quantity,
      })),
      subtotalKopecks: subtotal,
      discountKopecks: discount.kopecks,
      discountPercent: discount.percent,
      promoCode,
      totalKopecks: subtotal - discount.kopecks,
      currency,
      status: 'pending',
      createdAt: input.now,
      paidAt: null,
      deliveredAt: null,
      assemblyStartedAt: null,
      cancelledAt: null,
      cancellationReason: null,
      refundId: null,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order(props);
  }

  get id(): string {
    return this.props.id;
  }
  get userId(): string {
    return this.props.userId;
  }
  get items(): readonly OrderItem[] {
    return this.props.items;
  }
  get subtotalKopecks(): number {
    return this.props.subtotalKopecks;
  }
  get discountKopecks(): number {
    return this.props.discountKopecks;
  }
  get discountPercent(): number {
    return this.props.discountPercent;
  }
  get promoCode(): string | null {
    return this.props.promoCode;
  }
  get totalKopecks(): number {
    return this.props.totalKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get paidAt(): Date | null {
    return this.props.paidAt;
  }
  get deliveredAt(): Date | null {
    return this.props.deliveredAt;
  }
  get assemblyStartedAt(): Date | null {
    return this.props.assemblyStartedAt;
  }
  get assemblyStarted(): boolean {
    return this.props.assemblyStartedAt !== null;
  }
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
  }
  get cancellationReason(): string | null {
    return this.props.cancellationReason;
  }
  get refundId(): string | null {
    return this.props.refundId;
  }

  isOwnedBy(userId: string): boolean {
    return this.props.userId === userId;
  }

  /** Throws unless the order can still be paid: it must be pending and not below the minimum amount. */
  assertPayable(): void {
    switch (this.props.status) {
      case 'pending':
        break;
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      default:
        throw conflictError('order_already_paid', 'The order is already paid');
    }
    if (!isPayableAmount(this.props.totalKopecks, this.props.currency)) {
      const { currency } = this.props;
      throw conflictError(
        'order_below_minimum',
        `An order below ${formatMoney(MINIMUM_PAYABLE_AMOUNT[currency], currency)} cannot be paid ` +
          `(this one is ${formatMoney(this.props.totalKopecks, currency)})`,
      );
    }
  }

  markPaid(now: Date): void {
    this.assertPayable();
    this.props = { ...this.props, status: 'paid', paidAt: now };
  }

  /** Only a paid order can be delivered. */
  markDelivered(now: Date): void {
    switch (this.props.status) {
      case 'paid':
        this.props = { ...this.props, status: 'delivered', deliveredAt: now };
        return;
      case 'pending':
        throw conflictError('order_not_paid', 'An unpaid order cannot be delivered');
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      case 'delivered':
        throw conflictError('order_already_delivered', 'The order is already delivered');
    }
  }

  /** Assembly can begin on an unpaid or a paid order, once. */
  startAssembly(now: Date): void {
    switch (this.props.status) {
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      case 'delivered':
        throw conflictError('order_already_delivered', 'The order is already delivered');
      default:
        break;
    }
    if (this.assemblyStarted) {
      throw conflictError('order_assembly_already_started', 'Assembly of the order has already started');
    }
    this.props = { ...this.props, assemblyStartedAt: now };
  }

  /**
   * Throws unless the order can still be cancelled: not delivered, not already cancelled,
   * and assembly has not started (paid or not).
   */
  assertCancellable(): void {
    if (this.props.status === 'delivered') {
      throw conflictError('order_already_delivered', 'A delivered order cannot be cancelled');
    }
    if (this.props.status === 'cancelled') {
      throw conflictError('order_already_cancelled', 'The order is already cancelled');
    }
    if (this.assemblyStarted) {
      throw conflictError('order_assembly_started', 'Assembly has started, the order can no longer be cancelled');
    }
  }

  /** True if cancelling this order requires returning the customer's money. */
  needsRefund(): boolean {
    return this.props.status === 'paid';
  }

  /**
   * Cancels the order for the given reason; a paid order must come with the id of the
   * refund that returned the money.
   */
  cancel(now: Date, reason: string, refundId?: string): void {
    this.assertCancellable();
    const stated = parseCancellationReason(reason);
    if (this.needsRefund() && !refundId) {
      throw conflictError('refund_required', 'A paid order can only be cancelled together with a refund');
    }
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: now,
      cancellationReason: stated,
      refundId: refundId ?? null,
    };
  }
}
