import { Currency } from '../../shared/domain/currency';
import { PaymentMethod, PaymentStatus } from './Payment';

export interface RefundProps {
  id: string; paymentId: string; orderId: string; amountKopecks: number; currency: Currency;
  method: PaymentMethod; status: PaymentStatus; transactionId: string | null;
  failureReason: string | null;
  /** Причина отмены заказа, по которой делается возврат. */
  cancellationReason: string;
  createdAt: Date;
}

/** Возврат средств по платежу — всегда через того же провайдера, что и оплата. */
export class Refund {
  private constructor(private readonly props: RefundProps) {}
  static create(props: RefundProps): Refund { return new Refund({ ...props }); }

  get id() { return this.props.id; }
  get paymentId() { return this.props.paymentId; }
  get orderId() { return this.props.orderId; }
  get amountKopecks() { return this.props.amountKopecks; }
  get currency() { return this.props.currency; }
  get method() { return this.props.method; }
  get status() { return this.props.status; }
  get transactionId() { return this.props.transactionId; }
  get failureReason() { return this.props.failureReason; }
  get cancellationReason() { return this.props.cancellationReason; }
  get createdAt() { return this.props.createdAt; }
}
