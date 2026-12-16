import { ConflictError, DomainError, ValidationError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

/** Способ оплаты, выбранный покупателем. */
export type PaymentMethod = 'CARD' | 'PAYPAL';

export const PAYMENT_METHODS: readonly PaymentMethod[] = ['CARD', 'PAYPAL'];

/**
 * PENDING   — платёж создан и ждёт результата (для PayPal — подтверждения покупателем);
 * SUCCEEDED — деньги списаны;
 * DECLINED  — провайдер отказал;
 * CANCELLED — платёж прерван нами до списания (например, заказ уже отменён);
 * REFUNDED  — списанные деньги возвращены покупателю полностью (частично
 *             возвращённый платёж остаётся SUCCEEDED, см. refundedAmount).
 */
export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'DECLINED' | 'CANCELLED' | 'REFUNDED';

export interface PaymentProps {
  id: string;
  orderId: string;
  customerId: string;
  amount: Money;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Последние 4 цифры карты — только для CARD. */
  cardLast4: string | null;
  /** Идентификатор платежа на стороне провайдера до списания (PayPal order id). */
  providerReference: string | null;
  /** Куда отправить покупателя для подтверждения — только для PAYPAL. */
  approvalUrl: string | null;
  /** Идентификатор списания у провайдера. */
  providerTransactionId: string | null;
  failureReason: string | null;
  /** Сколько уже возвращено (возвратов может быть несколько). */
  refundedAmount: Money;
  createdAt: Date;
  updatedAt: Date;
}

export class PaymentDeclinedError extends DomainError {
  constructor(reason: string) {
    super('UNPROCESSABLE', `Платёж отклонён: ${reason}`, 'PAYMENT_DECLINED');
  }
}

interface StartCommon {
  id: string;
  orderId: string;
  customerId: string;
  amount: Money;
  now: Date;
}

/** Попытка оплаты заказа. Жизненный цикл одинаков для всех способов оплаты. */
export class Payment {
  private constructor(private props: PaymentProps) {}

  static startCard(input: StartCommon & { cardLast4: string }): Payment {
    return new Payment({
      ...Payment.base(input, 'CARD'),
      cardLast4: input.cardLast4,
    });
  }

  static startPayPal(input: StartCommon & { providerReference: string; approvalUrl: string }): Payment {
    return new Payment({
      ...Payment.base(input, 'PAYPAL'),
      providerReference: input.providerReference,
      approvalUrl: input.approvalUrl,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment({ ...props, refundedAmount: props.refundedAmount ?? Money.zero(props.amount.currency) });
  }

  private static base(input: StartCommon, method: PaymentMethod): PaymentProps {
    return {
      id: input.id,
      orderId: input.orderId,
      customerId: input.customerId,
      amount: input.amount,
      method,
      status: 'PENDING',
      cardLast4: null,
      providerReference: null,
      approvalUrl: null,
      providerTransactionId: null,
      failureReason: null,
      refundedAmount: Money.zero(input.amount.currency),
      createdAt: input.now,
      updatedAt: input.now,
    };
  }

  succeed(providerTransactionId: string, now: Date): void {
    this.assertPending();
    this.props = { ...this.props, status: 'SUCCEEDED', providerTransactionId, updatedAt: now };
  }

  decline(reason: string, now: Date): void {
    this.assertPending();
    this.props = { ...this.props, status: 'DECLINED', failureReason: reason, updatedAt: now };
  }

  cancel(reason: string, now: Date): void {
    this.assertPending();
    this.props = { ...this.props, status: 'CANCELLED', failureReason: reason, updatedAt: now };
  }

  /**
   * Возврат части или всей суммы успешно списанного платежа. Возвратов может быть
   * несколько, но в сумме не больше списанного. Когда возвращено всё — статус REFUNDED;
   * частично возвращённый платёж остаётся SUCCEEDED.
   */
  refund(amount: Money, now: Date): void {
    if (this.props.status !== 'SUCCEEDED') {
      throw new ConflictError('Вернуть можно только успешный платёж', 'PAYMENT_NOT_REFUNDABLE');
    }
    if (amount.currency !== this.props.amount.currency || amount.amountMinor <= 0) {
      throw new ValidationError('Сумма возврата должна быть больше нуля и в валюте платежа', 'INVALID_REFUND_AMOUNT');
    }
    const remaining = this.refundableAmount;
    if (remaining.isLessThan(amount)) {
      throw new ConflictError('Сумма возврата больше невозвращённого остатка платежа', 'REFUND_EXCEEDS_PAYMENT');
    }
    const refundedAmount = this.props.refundedAmount.add(amount);
    const fully = refundedAmount.equals(this.props.amount);
    this.props = { ...this.props, refundedAmount, status: fully ? 'REFUNDED' : 'SUCCEEDED', updatedAt: now };
  }

  /** Сколько ещё можно вернуть по платежу. */
  get refundableAmount(): Money {
    if (this.props.status !== 'SUCCEEDED') return Money.zero(this.props.amount.currency);
    return this.props.amount.subtract(this.props.refundedAmount);
  }

  get refundedAmount(): Money {
    return this.props.refundedAmount;
  }

  isOwnedBy(customerId: string): boolean {
    return this.props.customerId === customerId;
  }

  private assertPending(): void {
    if (this.props.status !== 'PENDING') {
      throw new ConflictError('Платёж уже завершён', 'PAYMENT_ALREADY_FINISHED');
    }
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
  get method(): PaymentMethod {
    return this.props.method;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string | null {
    return this.props.cardLast4;
  }
  get providerReference(): string | null {
    return this.props.providerReference;
  }
  get approvalUrl(): string | null {
    return this.props.approvalUrl;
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
  get updatedAt(): Date {
    return this.props.updatedAt;
  }
  get isSuccessful(): boolean {
    return this.props.status === 'SUCCEEDED';
  }
}
