import { ConflictError, ValidationError } from '../../shared/kernel/errors';
import { assertKopecks, assertPositiveInt } from '../../shared/kernel/guards';

export type OrderStatus = 'PENDING_PAYMENT' | 'PAYMENT_IN_PROGRESS' | 'PAID' | 'CANCELLED';

export interface OrderItem {
  readonly productId: string;
  readonly productName: string;
  /** Цена за единицу в копейках на момент оформления заказа. */
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

export interface OrderProps {
  id: string;
  customerId: string;
  items: readonly OrderItem[];
  status: OrderStatus;
  createdAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
}

export class InvalidOrderStateError extends ConflictError {
  constructor(message: string) {
    super(message, 'INVALID_ORDER_STATE');
  }
}

/**
 * Жизненный цикл:
 *   PENDING_PAYMENT -> PAYMENT_IN_PROGRESS -> PAID
 *         |                    |
 *         v                    +--> PENDING_PAYMENT (платёж отклонён)
 *     CANCELLED
 */
export class Order {
  private constructor(private props: OrderProps) {}

  static place(input: { id: string; customerId: string; items: OrderItem[]; createdAt: Date }): Order {
    if (input.items.length === 0) throw new ValidationError('Order must contain at least one item');
    for (const item of input.items) {
      assertPositiveInt(item.quantity, 'quantity');
      assertKopecks(item.unitPriceKopecks, 'unitPriceKopecks');
    }
    const order = new Order({
      id: input.id,
      customerId: input.customerId,
      items: input.items.map((i) => ({ ...i })),
      status: 'PENDING_PAYMENT',
      createdAt: input.createdAt,
      paidAt: null,
      cancelledAt: null,
    });
    assertKopecks(order.totalKopecks, 'order total');
    return order;
  }

  static restore(props: OrderProps): Order {
    return new Order(props);
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get items(): readonly OrderItem[] {
    return this.props.items;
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

  get totalKopecks(): number {
    return this.props.items.reduce((sum, i) => sum + i.unitPriceKopecks * i.quantity, 0);
  }

  /** Начало оплаты: блокирует отмену, пока шлюз не ответил. */
  startPayment(): void {
    if (this.props.status !== 'PENDING_PAYMENT') {
      throw new InvalidOrderStateError(`Order cannot be paid in status ${this.props.status}`);
    }
    this.props = { ...this.props, status: 'PAYMENT_IN_PROGRESS' };
  }

  completePayment(at: Date): void {
    this.require('PAYMENT_IN_PROGRESS', 'complete payment');
    this.props = { ...this.props, status: 'PAID', paidAt: at };
  }

  /** Платёж отклонён: заказ снова ждёт оплаты. */
  failPayment(): void {
    this.require('PAYMENT_IN_PROGRESS', 'fail payment');
    this.props = { ...this.props, status: 'PENDING_PAYMENT' };
  }

  /** Отмена возможна только для ещё не оплаченного заказа. */
  cancel(at: Date): void {
    if (this.props.status === 'PAID') throw new InvalidOrderStateError('A paid order cannot be cancelled');
    if (this.props.status === 'PAYMENT_IN_PROGRESS') {
      throw new InvalidOrderStateError('Payment is in progress, the order cannot be cancelled now');
    }
    if (this.props.status === 'CANCELLED') throw new InvalidOrderStateError('Order is already cancelled');
    this.props = { ...this.props, status: 'CANCELLED', cancelledAt: at };
  }

  private require(status: OrderStatus, action: string): void {
    if (this.props.status !== status) {
      throw new InvalidOrderStateError(`Cannot ${action}: order is in status ${this.props.status}`);
    }
  }
}
