import { conflictError, validationError } from '../../shared/kernel/errors';

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

/** Snapshot of a purchased product: later catalog changes do not alter existing orders. */
export interface OrderItem {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

export interface OrderProps {
  readonly id: string;
  readonly userId: string;
  readonly items: readonly OrderItem[];
  readonly totalKopecks: number;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly paidAt: Date | null;
  readonly cancelledAt: Date | null;
}

export class Order {
  private props: OrderProps;

  private constructor(props: OrderProps) {
    this.props = props;
  }

  /** Creates a new unpaid order; the stock must already be reserved by the caller. */
  static place(input: { id: string; userId: string; items: OrderItem[]; now: Date }): Order {
    if (input.items.length === 0) {
      throw validationError('empty_order', 'An order must contain at least one item');
    }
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
      items: [...input.items],
      totalKopecks: total,
      status: 'pending',
      createdAt: input.now,
      paidAt: null,
      cancelledAt: null,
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
  get status(): OrderStatus {
    return this.props.status;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get paidAt(): Date | null {
    return this.props.paidAt;
  }
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
  }

  isOwnedBy(userId: string): boolean {
    return this.props.userId === userId;
  }

  /** Throws unless the order can still be paid. */
  assertPayable(): void {
    if (this.props.status === 'paid') {
      throw conflictError('order_already_paid', 'The order is already paid');
    }
    if (this.props.status === 'cancelled') {
      throw conflictError('order_cancelled', 'The order is cancelled');
    }
  }

  markPaid(now: Date): void {
    this.assertPayable();
    this.props = { ...this.props, status: 'paid', paidAt: now };
  }

  /** Only unpaid orders can be cancelled. */
  cancel(now: Date): void {
    if (this.props.status === 'paid') {
      throw conflictError('order_already_paid', 'A paid order cannot be cancelled');
    }
    if (this.props.status === 'cancelled') {
      throw conflictError('order_already_cancelled', 'The order is already cancelled');
    }
    this.props = { ...this.props, status: 'cancelled', cancelledAt: now };
  }
}
