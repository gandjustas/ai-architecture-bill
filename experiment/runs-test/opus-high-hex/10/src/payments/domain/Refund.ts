import type { Currency, Kopecks } from '../../shared/domain/money';
import type { Payment, PaymentMethod } from './Payment';

export interface RefundProps {
  readonly id: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly method: PaymentMethod;
  readonly amountKopecks: Kopecks;
  readonly currency: Currency;
  /** Идентификатор возврата у провайдера. */
  readonly providerRefundId: string;
  readonly reason: string;
  readonly createdAt: Date;
}

/** Проведённый возврат денег по платежу (всегда через того же провайдера). */
export class Refund {
  private constructor(private readonly props: RefundProps) {}

  /** Возврат всей суммы платежа или её части. */
  static forPayment(input: {
    id: string;
    payment: Payment;
    amountKopecks: Kopecks;
    providerRefundId: string;
    reason: string;
    now: Date;
  }): Refund {
    input.payment.assertRefundable(input.amountKopecks, input.payment.currency);
    return new Refund({
      id: input.id,
      paymentId: input.payment.id,
      orderId: input.payment.orderId,
      method: input.payment.method,
      amountKopecks: input.amountKopecks,
      currency: input.payment.currency,
      providerRefundId: input.providerRefundId,
      reason: input.reason,
      createdAt: input.now,
    });
  }

  static restore(props: RefundProps): Refund {
    return new Refund(props);
  }

  get id(): string { return this.props.id; }
  get paymentId(): string { return this.props.paymentId; }
  get orderId(): string { return this.props.orderId; }
  get method(): PaymentMethod { return this.props.method; }
  get amountKopecks(): Kopecks { return this.props.amountKopecks; }
  get currency(): Currency { return this.props.currency; }
  get providerRefundId(): string { return this.props.providerRefundId; }
  get reason(): string { return this.props.reason; }
  get createdAt(): Date { return this.props.createdAt; }
}
