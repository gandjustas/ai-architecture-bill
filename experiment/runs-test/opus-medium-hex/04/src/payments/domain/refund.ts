import { assertKopecks, Currency } from '../../shared/domain/money';
import { PaymentMethod } from './payment';

/** Money returned to the customer through the provider of the original payment. */
export interface RefundProps {
  id: string;
  paymentId: string;
  orderId: string;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  providerRefundId: string;
  reason: string;
  createdAt: Date;
}

export class Refund {
  private constructor(private readonly props: RefundProps) {}

  static create(props: RefundProps): Refund {
    assertKopecks(props.amountKopecks, 'amountKopecks');
    return new Refund({ ...props });
  }

  static restore(props: RefundProps): Refund {
    return new Refund({ ...props });
  }

  get id() {
    return this.props.id;
  }
  get paymentId() {
    return this.props.paymentId;
  }
  get orderId() {
    return this.props.orderId;
  }
  get method() {
    return this.props.method;
  }
  get amountKopecks() {
    return this.props.amountKopecks;
  }
  get currency() {
    return this.props.currency;
  }
  get providerRefundId() {
    return this.props.providerRefundId;
  }
  get reason() {
    return this.props.reason;
  }
  get createdAt() {
    return this.props.createdAt;
  }
}
