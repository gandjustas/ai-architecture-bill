import { DomainError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

export type PaymentStatus = 'SUCCEEDED' | 'DECLINED';

export interface PaymentProps {
  id: string;
  orderId: string;
  customerId: string;
  amount: Money;
  status: PaymentStatus;
  cardLast4: string;
  providerTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
}

export class PaymentDeclinedError extends DomainError {
  constructor(reason: string) {
    super('UNPROCESSABLE', `Платёж отклонён: ${reason}`, 'PAYMENT_DECLINED');
  }
}

/** Попытка оплаты заказа картой. Неизменяема после создания. */
export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  static succeeded(input: {
    id: string;
    orderId: string;
    customerId: string;
    amount: Money;
    cardLast4: string;
    providerTransactionId: string;
    now: Date;
  }): Payment {
    return new Payment({
      id: input.id,
      orderId: input.orderId,
      customerId: input.customerId,
      amount: input.amount,
      status: 'SUCCEEDED',
      cardLast4: input.cardLast4,
      providerTransactionId: input.providerTransactionId,
      failureReason: null,
      createdAt: input.now,
    });
  }

  static declined(input: {
    id: string;
    orderId: string;
    customerId: string;
    amount: Money;
    cardLast4: string;
    reason: string;
    now: Date;
  }): Payment {
    return new Payment({
      id: input.id,
      orderId: input.orderId,
      customerId: input.customerId,
      amount: input.amount,
      status: 'DECLINED',
      cardLast4: input.cardLast4,
      providerTransactionId: null,
      failureReason: input.reason,
      createdAt: input.now,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment({ ...props });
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
  get amount(): Money {
    return this.props.amount;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string {
    return this.props.cardLast4;
  }
  get providerTransactionId(): string | null {
    return this.props.providerTransactionId;
  }
  get failureReason(): string | null {
    return this.props.failureReason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get isSuccessful(): boolean {
    return this.props.status === 'SUCCEEDED';
  }
}
