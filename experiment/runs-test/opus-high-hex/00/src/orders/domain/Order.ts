import { isAdmin, type Actor } from '../../shared/domain/Actor';
import { ValidationError } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, type Kopecks } from '../../shared/domain/money';
import { OrderStatusConflictError } from './errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

/** Строка заказа — снимок товара и цены на момент оформления. */
export interface OrderLine {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: Kopecks;
  readonly quantity: number;
}

export interface OrderProps {
  readonly id: string;
  readonly customerId: string;
  readonly lines: readonly OrderLine[];
  status: OrderStatus;
  paymentId: string | null;
  readonly createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(input: { id: string; customerId: string; lines: readonly OrderLine[]; now: Date }): Order {
    if (input.lines.length === 0) {
      throw new ValidationError('empty_order', 'Order must contain at least one line');
    }
    const seen = new Set<string>();
    for (const line of input.lines) {
      if (seen.has(line.productId)) {
        throw new ValidationError('duplicate_order_line', `Product ${line.productId} appears twice in the order`);
      }
      seen.add(line.productId);
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
      assertPositiveInt(line.quantity, 'quantity');
    }
    const order = new Order({
      id: input.id,
      customerId: input.customerId,
      lines: input.lines.map((l) => ({ ...l })),
      status: 'pending_payment',
      paymentId: null,
      createdAt: input.now,
      updatedAt: input.now,
      paidAt: null,
      cancelledAt: null,
    });
    assertKopecks(order.totalKopecks, 'totalKopecks');
    return order;
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: props.lines.map((l) => ({ ...l })) });
  }

  get id(): string { return this.props.id; }
  get customerId(): string { return this.props.customerId; }
  get lines(): readonly OrderLine[] { return this.props.lines; }
  get status(): OrderStatus { return this.props.status; }
  get paymentId(): string | null { return this.props.paymentId; }
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }
  get paidAt(): Date | null { return this.props.paidAt; }
  get cancelledAt(): Date | null { return this.props.cancelledAt; }

  get totalKopecks(): Kopecks {
    return this.props.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
  }

  isOwnedBy(actor: Actor): boolean {
    return this.props.customerId === actor.userId;
  }

  /** Покупатель видит только свои заказы, администратор — все. */
  isVisibleTo(actor: Actor): boolean {
    return isAdmin(actor) || this.isOwnedBy(actor);
  }

  /** Отменить можно только ещё не оплаченный заказ. */
  cancel(now: Date): void {
    if (this.props.status !== 'pending_payment') {
      throw new OrderStatusConflictError('order_not_cancellable', `Order in status "${this.props.status}" cannot be cancelled`, this.props.status);
    }
    this.props.status = 'cancelled';
    this.props.cancelledAt = now;
    this.props.updatedAt = now;
  }

  markPaid(paymentId: string, now: Date): void {
    if (this.props.status !== 'pending_payment') {
      throw new OrderStatusConflictError('order_not_payable', `Order in status "${this.props.status}" cannot be paid`, this.props.status);
    }
    this.props.status = 'paid';
    this.props.paymentId = paymentId;
    this.props.paidAt = now;
    this.props.updatedAt = now;
  }
}
