import { conflictError, validationError } from '../../shared/kernel/errors';
import { Currency, formatMoney } from '../../shared/kernel/money';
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
  /** Total in minor units of `currency`. */
  readonly totalKopecks: number;
  /** The single currency of the whole order; payment and refund happen in it. */
  readonly currency: Currency;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly paidAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly cancelledAt: Date | null;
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
  static place(input: { id: string; userId: string; items: OrderLine[]; now: Date }): Order {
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
    let total = 0;
    for (const item of input.items) {
      total += item.unitPriceKopecks * item.quantity;
    }
    if (!Number.isSafeInteger(total)) {
      throw validationError('order_too_large', 'Order total is too large');
    }
    return new Order({
      id: input.id,
      userId: input.userId,
      items: input.items.map(({ productId, productName, unitPriceKopecks, quantity }) => ({
        productId,
        productName,
        unitPriceKopecks,
        quantity,
      })),
      totalKopecks: total,
      currency,
      status: 'pending',
      createdAt: input.now,
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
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
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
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

  /** Throws unless the order can still be cancelled (not delivered, not already cancelled). */
  assertCancellable(): void {
    if (this.props.status === 'delivered') {
      throw conflictError('order_already_delivered', 'A delivered order cannot be cancelled');
    }
    if (this.props.status === 'cancelled') {
      throw conflictError('order_already_cancelled', 'The order is already cancelled');
    }
  }

  /** True if cancelling this order requires returning the customer's money. */
  needsRefund(): boolean {
    return this.props.status === 'paid';
  }

  /** Cancels the order; a paid order must come with the id of the refund that returned the money. */
  cancel(now: Date, refundId?: string): void {
    this.assertCancellable();
    if (this.needsRefund() && !refundId) {
      throw conflictError('refund_required', 'A paid order can only be cancelled together with a refund');
    }
    this.props = { ...this.props, status: 'cancelled', cancelledAt: now, refundId: refundId ?? null };
  }
}
