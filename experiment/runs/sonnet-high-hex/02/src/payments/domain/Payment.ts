import { ConflictError } from '../../shared/kernel/errors';
import { assertKopecks } from '../../shared/kernel/guards';
import { PaymentMethod } from './PaymentInstrument';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED';

export interface PaymentProps {
  id: string;
  orderId: string;
  customerId: string;
  /** Сумма в копейках. */
  amountKopecks: number;
  method: PaymentMethod;
  /** Маскированная подпись плательщика: последние цифры карты или email PayPal. */
  payerReference: string;
  status: PaymentStatus;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export class Payment {
  private constructor(private props: PaymentProps) {}

  static initiate(input: {
    id: string;
    orderId: string;
    customerId: string;
    amountKopecks: number;
    method: PaymentMethod;
    payerReference: string;
    createdAt: Date;
  }): Payment {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    return new Payment({ ...input, status: 'PENDING', transactionId: null, failureReason: null, completedAt: null });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment(props);
  }

  get id(): string {
    return this.props.id;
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
  get method(): PaymentMethod {
    return this.props.method;
  }
  get payerReference(): string {
    return this.props.payerReference;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get transactionId(): string | null {
    return this.props.transactionId;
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

  succeed(transactionId: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'SUCCEEDED', transactionId, completedAt: at };
  }

  fail(reason: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'FAILED', failureReason: reason, completedAt: at };
  }

  /** Деньги по этому платежу возвращены покупателю (полный возврат). */
  markRefunded(): void {
    if (this.props.status !== 'SUCCEEDED') {
      throw new ConflictError(`Only a succeeded payment can be refunded (status ${this.props.status})`, 'INVALID_PAYMENT_STATE');
    }
    this.props = { ...this.props, status: 'REFUNDED' };
  }

  private requirePending(): void {
    if (this.props.status !== 'PENDING') {
      throw new ConflictError(`Payment is already ${this.props.status}`, 'INVALID_PAYMENT_STATE');
    }
  }
}
