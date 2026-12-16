import { ConflictError } from '../../shared/kernel/errors';
import { assertKopecks, assertNonBlank } from '../../shared/kernel/guards';
import { Currency } from '../../shared/kernel/money';
import { PaymentMethod } from './PaymentInstrument';

export type RefundStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface RefundProps {
  id: string;
  paymentId: string;
  orderId: string;
  customerId: string;
  amountKopecks: number;
  /** Валюта исходного платежа: возврат всегда в ней. */
  currency: Currency;
  /** Способ оплаты исходного платежа: возврат идёт тем же провайдером. */
  method: PaymentMethod;
  /** Причина отмены заказа, которую указал отменяющий. */
  reason: string;
  status: RefundStatus;
  providerRefundId: string | null;
  failureReason: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export class Refund {
  private constructor(private props: RefundProps) {}

  static initiate(input: {
    id: string;
    paymentId: string;
    orderId: string;
    customerId: string;
    amountKopecks: number;
    currency: Currency;
    method: PaymentMethod;
    reason: string;
    createdAt: Date;
  }): Refund {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    return new Refund({ ...input, reason: assertNonBlank(input.reason, 'reason', 500), status: 'PENDING', providerRefundId: null, failureReason: null, completedAt: null });
  }

  static restore(props: RefundProps): Refund {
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
  get customerId(): string {
    return this.props.customerId;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get method(): PaymentMethod {
    return this.props.method;
  }
  get reason(): string {
    return this.props.reason;
  }
  get status(): RefundStatus {
    return this.props.status;
  }
  get providerRefundId(): string | null {
    return this.props.providerRefundId;
  }
  get failureReason(): string | null {
    return this.props.failureReason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get completedAt(): Date | null {
    return this.props.completedAt;
  }

  succeed(providerRefundId: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'SUCCEEDED', providerRefundId, completedAt: at };
  }

  fail(reason: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'FAILED', failureReason: reason, completedAt: at };
  }

  private requirePending(): void {
    if (this.props.status !== 'PENDING') {
      throw new ConflictError(`Refund is already ${this.props.status}`, 'INVALID_REFUND_STATE');
    }
  }
}
