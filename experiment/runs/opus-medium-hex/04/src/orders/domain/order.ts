import { Actor, can } from '../../shared/domain/actor';
import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { singleCurrencyOf } from './currencyPolicy';

/**
 * PENDING_PAYMENT → PAID → DELIVERED
 *        ↓            ↓
 *    CANCELLED    CANCELLED (с возвратом денег)
 */
export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'DELIVERED' | 'CANCELLED';

export interface CancellationOutcome {
  /** Что нужно вернуть покупателю; null — заказ не был оплачен. */
  refund: { paymentId: string; amount: Money } | null;
}

export interface OrderLine {
  readonly productId: string;
  readonly productName: string;
  readonly unitPrice: Money;
  readonly quantity: number;
}

export interface OrderProps {
  id: string;
  customerId: string;
  currency: Currency;
  lines: readonly OrderLine[];
  status: OrderStatus;
  paymentId: string | null;
  createdAt: Date;
  paidAt: Date | null;
  deliveredAt: Date | null;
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
    // Все позиции заказа — в одной валюте; она и становится валютой заказа.
    const currency = singleCurrencyOf(input.lines.map((line) => line.unitPrice.currency))!;
    return new Order({
      id: input.id,
      customerId: input.customerId,
      currency,
      lines: [...input.lines],
      status: 'PENDING_PAYMENT',
      paymentId: null,
      createdAt: input.now,
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: [...props.lines] });
  }

  /** Валюта заказа: в ней считается сумма, проходит оплата и возврат. */
  get currency(): Currency {
    return this.props.currency;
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
  get deliveredAt(): Date | null {
    return this.props.deliveredAt;
  }
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
  }

  get total(): Money {
    return this.props.lines.reduce((sum, line) => sum.add(lineTotal(line)), Money.zero(this.props.currency));
  }

  get isAwaitingPayment(): boolean {
    return this.props.status === 'PENDING_PAYMENT';
  }

  isOwnedBy(actor: Actor): boolean {
    return actor.userId === this.props.customerId;
  }

  /** Покупатель видит свои заказы; менеджер и администратор — любые. */
  canBeViewedBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || can(actor, 'orders.view_any');
  }

  /** Покупатель отменяет свои заказы; чужие — только администратор. */
  canBeCancelledBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || can(actor, 'orders.cancel_any');
  }

  /**
   * Отмена разрешена до доставки. Для оплаченного заказа возвращает сведения
   * о платеже, который нужно вернуть покупателю; для неоплаченного — null.
   */
  cancel(now: Date): CancellationOutcome {
    if (this.props.status === 'DELIVERED') {
      throw new ConflictError('Доставленный заказ нельзя отменить', 'ORDER_ALREADY_DELIVERED');
    }
    if (this.props.status === 'CANCELLED') {
      throw new ConflictError('Заказ уже отменён', 'ORDER_ALREADY_CANCELLED');
    }
    const refund =
      this.props.status === 'PAID' && this.props.paymentId
        ? { paymentId: this.props.paymentId, amount: this.total }
        : null;
    this.props = { ...this.props, status: 'CANCELLED', cancelledAt: now };
    return { refund };
  }

  /** Доставить можно только оплаченный заказ. */
  markDelivered(now: Date): void {
    if (this.props.status !== 'PAID') {
      throw new ConflictError('Доставленным можно отметить только оплаченный заказ', 'ORDER_NOT_DELIVERABLE');
    }
    this.props = { ...this.props, status: 'DELIVERED', deliveredAt: now };
  }

  markPaid(paymentId: string, now: Date): void {
    if (this.props.status !== 'PENDING_PAYMENT') {
      throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
    }
    this.props = { ...this.props, status: 'PAID', paymentId, paidAt: now };
  }
}
