import { Actor, isAdmin } from '../../shared/domain/actor';
import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED';

export interface OrderLine {
  readonly productId: string;
  readonly productName: string;
  readonly unitPrice: Money;
  readonly quantity: number;
}

export interface OrderProps {
  id: string;
  customerId: string;
  lines: readonly OrderLine[];
  status: OrderStatus;
  paymentId: string | null;
  createdAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
}

export function lineTotal(line: OrderLine): Money {
  return line.unitPrice.multiply(line.quantity);
}

/** Агрегат «Заказ». Цены позиций фиксируются в момент оформления. */
export class Order {
  private constructor(private props: OrderProps) {}

  static place(input: { id: string; customerId: string; lines: readonly OrderLine[]; now: Date }): Order {
    if (input.lines.length === 0) {
      throw new ValidationError('Заказ должен содержать хотя бы одну позицию', 'EMPTY_ORDER');
    }
    const seen = new Set<string>();
    for (const line of input.lines) {
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
        throw new ValidationError('Количество в позиции заказа должно быть положительным');
      }
      if (seen.has(line.productId)) {
        throw new ValidationError('Позиции заказа не должны повторяться');
      }
      seen.add(line.productId);
    }
    return new Order({
      id: input.id,
      customerId: input.customerId,
      lines: [...input.lines],
      status: 'PENDING_PAYMENT',
      paymentId: null,
      createdAt: input.now,
      paidAt: null,
      cancelledAt: null,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: [...props.lines] });
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get lines(): readonly OrderLine[] {
    return this.props.lines;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get paymentId(): string | null {
    return this.props.paymentId;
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

  get total(): Money {
    return this.props.lines.reduce((sum, line) => sum.add(lineTotal(line)), Money.zero());
  }

  get isAwaitingPayment(): boolean {
    return this.props.status === 'PENDING_PAYMENT';
  }

  canBeAccessedBy(actor: Actor): boolean {
    return isAdmin(actor) || actor.userId === this.props.customerId;
  }

  /** Отмена разрешена только для неоплаченного заказа. */
  cancel(now: Date): void {
    if (this.props.status === 'PAID') {
      throw new ConflictError('Оплаченный заказ нельзя отменить', 'ORDER_ALREADY_PAID');
    }
    if (this.props.status === 'CANCELLED') {
      throw new ConflictError('Заказ уже отменён', 'ORDER_ALREADY_CANCELLED');
    }
    this.props = { ...this.props, status: 'CANCELLED', cancelledAt: now };
  }

  markPaid(paymentId: string, now: Date): void {
    if (this.props.status !== 'PENDING_PAYMENT') {
      throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
    }
    this.props = { ...this.props, status: 'PAID', paymentId, paidAt: now };
  }
}
