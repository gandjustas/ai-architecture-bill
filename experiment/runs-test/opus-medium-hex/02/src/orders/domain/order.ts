import { Actor, isAdmin } from '../../shared/domain/actor';
import { conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, Kopecks } from '../../shared/domain/money';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  productName: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
}

export interface OrderProps {
  id: string;
  customerId: string;
  status: OrderStatus;
  lines: OrderLine[];
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(params: { id: string; customerId: string; lines: OrderLine[]; now: Date }): Order {
    if (params.lines.length === 0) throw validation('order must contain at least one item');
    for (const line of params.lines) {
      assertPositiveInt(line.quantity, 'quantity');
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
    }
    return new Order({
      id: params.id,
      customerId: params.customerId,
      status: 'pending_payment',
      lines: params.lines.map((l) => ({ ...l })),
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

  isAccessibleBy(actor: Actor): boolean {
    return isAdmin(actor) || actor.userId === this.props.customerId;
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
  }

  markPaid(now: Date): void {
    this.assertPayable();
    this.props.status = 'paid';
    this.props.updatedAt = now;
  }
}
