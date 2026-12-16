import { Actor, can } from '../../shared/domain/actor';
import { businessRule, conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, Currency, formatMoney, Kopecks, parseCurrency } from '../../shared/domain/money';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  productName: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
}

/** A line priced in some currency, before it becomes part of an order. */
export interface PricedLine extends OrderLine {
  currency: string;
}

/** Domain rule: one order (and one cart) holds goods in a single currency. */
export function assertSingleCurrency(currencies: string[]): Currency | null {
  const distinct = [...new Set(currencies)];
  if (distinct.length > 1) {
    throw conflict(`products in different currencies (${distinct.join(', ')}) cannot be mixed in one order`);
  }
  return distinct.length === 1 ? parseCurrency(distinct[0]) : null;
}

/** Business rule: smallest order total that may be paid, in minor units (100 RUB or 2 USD / 2 EUR). */
export const MIN_PAYABLE_TOTAL: Record<Currency, Kopecks> = { RUB: 100_00, USD: 2_00, EUR: 2_00 };

export interface OrderProps {
  id: string;
  customerId: string;
  currency: Currency;
  status: OrderStatus;
  lines: OrderLine[];
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(params: { id: string; customerId: string; lines: PricedLine[]; now: Date }): Order {
    if (params.lines.length === 0) throw validation('order must contain at least one item');
    const currency = assertSingleCurrency(params.lines.map((l) => l.currency))!;
    for (const line of params.lines) {
      assertPositiveInt(line.quantity, 'quantity');
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
    }
    return new Order({
      id: params.id,
      customerId: params.customerId,
      currency,
      status: 'pending_payment',
      lines: params.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        unitPriceKopecks: l.unitPriceKopecks,
        quantity: l.quantity,
      })),
      createdAt: params.now,
      updatedAt: params.now,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: props.lines.map((l) => ({ ...l })) });
  }

  get id() {
    return this.props.id;
  }
  get customerId() {
    return this.props.customerId;
  }
  get currency() {
    return this.props.currency;
  }
  get status() {
    return this.props.status;
  }
  get lines(): OrderLine[] {
    return this.props.lines.map((l) => ({ ...l }));
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get updatedAt() {
    return this.props.updatedAt;
  }
  get totalKopecks(): Kopecks {
    return this.props.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
  }

  isOwnedBy(actor: Actor): boolean {
    return actor.userId === this.props.customerId;
  }

  /** Customers see their own orders; staff with "orders.view_all" (manager, admin) see every order. */
  isVisibleTo(actor: Actor): boolean {
    return this.isOwnedBy(actor) || can(actor, 'orders.view_all');
  }

  /** Customers cancel their own orders; only "orders.cancel_any" (admin) cancels anyone's. */
  isCancellableBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || can(actor, 'orders.cancel_any');
  }

  /**
   * An order can be cancelled until it is delivered.
   * Returns whether the money must be refunded (the order had been paid).
   */
  cancel(now: Date): { refundRequired: boolean } {
    if (this.props.status === 'cancelled') throw conflict('order is already cancelled');
    if (this.props.status === 'delivered') throw conflict('delivered order cannot be cancelled');
    const refundRequired = this.props.status === 'paid';
    this.props.status = 'cancelled';
    this.props.updatedAt = now;
    return { refundRequired };
  }

  /** Only a paid order can be handed over to the customer. */
  markDelivered(now: Date): void {
    if (this.props.status === 'delivered') throw conflict('order is already delivered');
    if (this.props.status !== 'paid') throw conflict('only a paid order can be delivered');
    this.props.status = 'delivered';
    this.props.updatedAt = now;
  }

  assertPayable(): void {
    if (this.props.status === 'paid' || this.props.status === 'delivered') throw conflict('order is already paid');
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be paid');
    const minimum = MIN_PAYABLE_TOTAL[this.props.currency];
    if (this.totalKopecks < minimum) {
      throw businessRule(
        `order total ${formatMoney(this.totalKopecks, this.props.currency)} is below the minimum payable amount ${formatMoney(minimum, this.props.currency)}`,
      );
    }
  }

  markPaid(now: Date): void {
    this.assertPayable();
    this.props.status = 'paid';
    this.props.updatedAt = now;
  }
}
