import { DomainError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';
import { Payment, PaymentMethod } from './payment';

export class RefundFailedError extends DomainError {
  constructor(reason: string) {
    super('UNPROCESSABLE', `Не удалось вернуть деньги: ${reason}`, 'REFUND_FAILED');
  }
}

export interface RefundProps {
  id: string;
  /** Ключ идемпотентности: отмена — `cancel:<orderId>:<paymentId>`, возврат позиций — `return:<returnId>:<paymentId>`. */
  requestKey: string;
  paymentId: string;
  orderId: string;
  customerId: string;
  amount: Money;
  /** Возврат всегда идёт через того же провайдера, что и платёж. */
  method: PaymentMethod;
  providerRefundId: string;
  reason: string;
  createdAt: Date;
}

/** Выполненный возврат денег по платежу (полный или частичный; их может быть несколько). Неизменяем. */
export class Refund {
  private constructor(private readonly props: RefundProps) {}

  /**
   * Возврат части (или всей) суммы успешного платежа; платёж учитывает возвращённое
   * и становится REFUNDED, когда возвращено всё.
   */
  static forPayment(input: {
    id: string;
    payment: Payment;
    amount: Money;
    requestKey: string;
    providerRefundId: string;
    reason: string;
    now: Date;
  }): Refund {
    input.payment.refund(input.amount, input.now);
    return new Refund({
      id: input.id,
      requestKey: input.requestKey,
      paymentId: input.payment.id,
      orderId: input.payment.orderId,
      customerId: input.payment.customerId,
      amount: input.amount,
      method: input.payment.method,
      providerRefundId: input.providerRefundId,
      reason: input.reason,
      createdAt: input.now,
    });
  }

  /** Ключ идемпотентности: повторная обработка того же события не вернёт деньги дважды. */
  get requestKey(): string {
    return this.props.requestKey;
  }

  static restore(props: RefundProps): Refund {
    return new Refund({ ...props });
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
  get amount(): Money {
    return this.props.amount;
  }
  get method(): PaymentMethod {
    return this.props.method;
  }
  get providerRefundId(): string {
    return this.props.providerRefundId;
  }
  get reason(): string {
    return this.props.reason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
