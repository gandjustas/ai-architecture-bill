import { assertKopecks, type Kopecks } from '../../shared/domain/money';
import type { Card, CardBrand } from './Card';
import { OrderNotPayableError } from './errors';

export type PaymentStatus = 'succeeded' | 'declined';

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  readonly payerId: string;
  readonly amountKopecks: Kopecks;
  readonly status: PaymentStatus;
  readonly cardLast4: string;
  readonly cardBrand: CardBrand;
  readonly gatewayTransactionId: string | null;
  readonly failureReason: string | null;
  readonly createdAt: Date;
}

/** Заказ, который собираются оплатить, — как его видит контекст payments. */
export interface PayableOrder {
  readonly orderId: string;
  readonly amountKopecks: Kopecks;
  readonly status: 'pending_payment' | 'paid' | 'cancelled';
}

/** Оплатить можно только заказ, ожидающий оплаты, и с положительной суммой. */
export function assertOrderPayable(order: PayableOrder): void {
  if (order.status !== 'pending_payment') {
    throw new OrderNotPayableError(order.orderId, order.status);
  }
  assertKopecks(order.amountKopecks, 'amountKopecks');
}

export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  static fromGatewayResult(input: {
    id: string;
    order: PayableOrder;
    payerId: string;
    card: Card;
    result: { approved: true; transactionId: string } | { approved: false; reason: string };
    now: Date;
  }): Payment {
    assertOrderPayable(input.order);
    return new Payment({
      id: input.id,
      orderId: input.order.orderId,
      payerId: input.payerId,
      amountKopecks: input.order.amountKopecks,
      status: input.result.approved ? 'succeeded' : 'declined',
      cardLast4: input.card.last4,
      cardBrand: input.card.brand,
      gatewayTransactionId: input.result.approved ? input.result.transactionId : null,
      failureReason: input.result.approved ? null : input.result.reason,
      createdAt: input.now,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment(props);
  }

  get id(): string { return this.props.id; }
  get orderId(): string { return this.props.orderId; }
  get payerId(): string { return this.props.payerId; }
  get amountKopecks(): Kopecks { return this.props.amountKopecks; }
  get status(): PaymentStatus { return this.props.status; }
  get succeeded(): boolean { return this.props.status === 'succeeded'; }
  get cardLast4(): string { return this.props.cardLast4; }
  get cardBrand(): CardBrand { return this.props.cardBrand; }
  get gatewayTransactionId(): string | null { return this.props.gatewayTransactionId; }
  get failureReason(): string | null { return this.props.failureReason; }
  get createdAt(): Date { return this.props.createdAt; }
}
