import { Currency } from '../../shared/kernel/money';
import { requireInteger } from '../../shared/kernel/validation';
import { PaymentMethodType } from './payment';

export type RefundStatus = 'succeeded' | 'failed';

export interface RefundProps {
  readonly id: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  /** Always the currency of the refunded payment. */
  readonly currency: Currency;
  /** The provider of the original payment: the money goes back the way it came. */
  readonly method: PaymentMethodType;
  readonly status: RefundStatus;
  readonly externalReference: string | null;
  readonly failureReason: string | null;
  /** Why the money is returned, as stated by whoever cancelled the order. */
  readonly reason: string | null;
  readonly createdAt: Date;
}

export class Refund {
  private constructor(readonly props: RefundProps) {}

  static record(props: RefundProps): Refund {
    requireInteger(props.amountKopecks, 'amountKopecks', { min: 1 });
    return new Refund(props);
  }

  get id(): string {
    return this.props.id;
  }
  get paymentId(): string {
    return this.props.paymentId;
  }
  get orderId(): string {
    return this.props.orderId;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get method(): PaymentMethodType {
    return this.props.method;
  }
  get status(): RefundStatus {
    return this.props.status;
  }
  get externalReference(): string | null {
    return this.props.externalReference;
  }
  get failureReason(): string | null {
    return this.props.failureReason;
  }
  get reason(): string | null {
    return this.props.reason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get succeeded(): boolean {
    return this.props.status === 'succeeded';
  }
}
