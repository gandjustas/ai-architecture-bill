import type { Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import { parseRegion } from '../../shared/domain/Region';
import type { CardBrand } from './CardDetails';
import { PaymentNotPendingError, PaymentNotRefundableError, RefundExceedsPaymentError } from './errors';

/** Способ оплаты, выбранный покупателем. */
export type PaymentMethod = 'card' | 'paypal';

export type PaymentStatus = 'pending' | 'succeeded' | 'declined' | 'refunded';

/** Что известно о карте после платежа: только бренд и последние 4 цифры. */
export interface CardInstrument {
  readonly method: 'card';
  readonly brand: CardBrand;
  readonly last4: string;
}

/** Платёж через PayPal: идентификатор checkout в PayPal и ссылка, по которой покупатель подтверждает оплату. */
export interface PayPalInstrument {
  readonly method: 'paypal';
  readonly checkoutId: string;
  readonly approvalUrl: string;
  readonly payerEmail: string | null;
}

export type PaymentInstrument = CardInstrument | PayPalInstrument;

export interface PaymentSnapshot {
  readonly id: string;
  readonly orderId: string;
  readonly customerId: string;
  /**
   * Регион доставки заказа на момент платежа (регион заказа после оформления не меняется).
   * Поддержка и администратор видят только платежи по заказам своего региона; null — заказ без адреса.
   */
  readonly orderRegion: string | null;
  /** Сумма в минимальных единицах валюты платежа. */
  readonly amountMinor: number;
  /** Валюта платежа = валюта заказа; в ней же проходит возврат. */
  readonly currency: Currency;
  readonly status: PaymentStatus;
  readonly instrument: PaymentInstrument;
  readonly providerTransactionId: string | null;
  readonly declineReason: string | null;
  /** Возвраты по платежу (полные или частичные) в порядке выполнения; их сумма не больше суммы платежа. */
  readonly refunds: readonly PaymentRefundData[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Возврат части или всей суммы платежа через того же провайдера, что принял платёж. */
export interface PaymentRefundData {
  /**
   * Операция, ради которой вернули деньги: возврат позиций заказа (его returnId) или отмена заказа.
   * По одной операции с платежа возвращают не больше одного раза — это ключ идемпотентности.
   */
  readonly operationId: string;
  /** Идентификатор возврата у провайдера. */
  readonly refundId: string;
  readonly amountMinor: number;
  /** Причина: причина отмены заказа или возврата позиций. */
  readonly reason: string;
  readonly refundedAt: Date;
}

function validInstrument(instrument: PaymentInstrument): PaymentInstrument {
  if (instrument.method === 'card') {
    if (!/^\d{4}$/.test(instrument.last4)) throw new ValidationError('Card last 4 digits are invalid');
    return instrument;
  }
  return {
    ...instrument,
    checkoutId: requireNonBlank(instrument.checkoutId, 'checkoutId', 100),
    approvalUrl: requireNonBlank(instrument.approvalUrl, 'approvalUrl', 2000),
  };
}

/**
 * Платёж по заказу. Жизненный цикл одинаков для всех способов оплаты:
 *   pending --complete--> succeeded --refund--> refunded
 *   pending --decline---> declined
 * Карта проходит pending сразу (синхронное списание в шлюзе),
 * PayPal остаётся в pending, пока покупатель не подтвердит оплату на стороне PayPal.
 * Возврат — в валюте платежа и через того же провайдера, что принял платёж; может быть частичным
 * и многократным. Пока что-то осталось, платёж succeeded (refundedMinor > 0 — частично возвращён);
 * когда возвращена вся сумма, платёж становится refunded.
 */
export class Payment {
  private constructor(private state: PaymentSnapshot) {}

  static initiate(p: {
    id: string;
    orderId: string;
    customerId: string;
    orderRegion: string | null;
    amount: Money;
    instrument: PaymentInstrument;
    now: Date;
  }): Payment {
    if (p.amount.isZero()) throw new ValidationError('Payment amount must be greater than zero');
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      customerId: p.customerId,
      orderRegion: p.orderRegion === null ? null : parseRegion(p.orderRegion, 'orderRegion'),
      amountMinor: p.amount.amountMinor,
      currency: p.amount.currency,
      status: 'pending',
      instrument: validInstrument(p.instrument),
      providerTransactionId: null,
      declineReason: null,
      refunds: [],
      createdAt: p.now,
      updatedAt: p.now,
    });
  }

  static restore(snapshot: PaymentSnapshot): Payment {
    const refunds = snapshot.refunds.map((r) => ({ ...r }));
    const refunded = refunds.reduce((sum, r) => sum + r.amountMinor, 0);
    const inconsistent = (what: string) => new Error(`Payment ${snapshot.id} is inconsistent: ${what}`);
    if (refunds.some((r) => r.amountMinor <= 0) || refunded > snapshot.amountMinor) {
      throw inconsistent('refunds exceed the payment amount');
    }
    if ((snapshot.status === 'refunded') !== (refunded === snapshot.amountMinor && refunded > 0)) {
      throw inconsistent(`status ${snapshot.status} does not match refunded amount ${refunded}`);
    }
    if (refunded > 0 && snapshot.status !== 'succeeded' && snapshot.status !== 'refunded') {
      throw inconsistent(`refunds on a ${snapshot.status} payment`);
    }
    return new Payment({ ...snapshot, refunds });
  }

  get id(): string {
    return this.state.id;
  }

  get orderId(): string {
    return this.state.orderId;
  }

  get customerId(): string {
    return this.state.customerId;
  }

  /** Регион доставки заказа, по которому ограничивается доступ сотрудников к платежу. */
  get orderRegion(): string | null {
    return this.state.orderRegion;
  }

  get amount(): Money {
    return Money.of(this.state.amountMinor, this.state.currency);
  }

  get currency(): Currency {
    return this.state.currency;
  }

  get status(): PaymentStatus {
    return this.state.status;
  }

  get method(): PaymentMethod {
    return this.state.instrument.method;
  }

  get instrument(): PaymentInstrument {
    return this.state.instrument;
  }

  isPending(): boolean {
    return this.state.status === 'pending';
  }

  isSucceeded(): boolean {
    return this.state.status === 'succeeded';
  }

  isPaidBy(customerId: string): boolean {
    return this.state.customerId === customerId;
  }

  /** Деньги получены. Для PayPal заодно запоминается email плательщика. */
  complete(providerTransactionId: string, now: Date, payerEmail: string | null = null): void {
    this.assertPending();
    let instrument = this.state.instrument;
    if (instrument.method === 'paypal' && payerEmail) {
      instrument = { ...instrument, payerEmail };
    }
    this.state = {
      ...this.state,
      status: 'succeeded',
      instrument,
      providerTransactionId: requireNonBlank(providerTransactionId, 'providerTransactionId', 200),
      updatedAt: now,
    };
  }

  decline(reason: string, now: Date): void {
    this.assertPending();
    this.state = {
      ...this.state,
      status: 'declined',
      declineReason: requireNonBlank(reason, 'reason', 200),
      updatedAt: now,
    };
  }

  /** Идентификатор операции у провайдера (списание по карте или capture в PayPal). */
  get providerTransactionId(): string | null {
    return this.state.providerTransactionId;
  }

  get refunds(): readonly PaymentRefundData[] {
    return this.state.refunds;
  }

  /** Сколько уже возвращено покупателю. */
  get refundedAmount(): Money {
    return Money.of(
      this.state.refunds.reduce((sum, r) => sum + r.amountMinor, 0),
      this.state.currency,
    );
  }

  /** Сколько ещё можно вернуть: остаток успешного платежа; у прочих — 0. */
  get refundableAmount(): Money {
    if (this.state.status !== 'succeeded') return Money.zero(this.state.currency);
    return this.amount.subtract(this.refundedAmount);
  }

  /** Сколько вернули с этого платежа в рамках операции (0 — ещё не возвращали). */
  refundedFor(operationId: string): number {
    return this.state.refunds.filter((r) => r.operationId === operationId).reduce((sum, r) => sum + r.amountMinor, 0);
  }

  /**
   * Провайдер вернул покупателю часть или всю оставшуюся сумму. Возможно только для успешного платежа,
   * не больше остатка и в валюте платежа; одна операция — не больше одного возврата с платежа.
   * Когда возвращено всё, платёж становится refunded.
   */
  recordRefund(
    refund: { operationId: string; refundId: string; amount: Money; reason: string },
    now: Date,
  ): void {
    if (this.state.status !== 'succeeded') {
      throw new PaymentNotRefundableError(this.state.id, this.state.status);
    }
    if (refund.amount.currency !== this.state.currency) {
      throw new ValidationError('Refund currency must match the payment currency', 'REFUND_CURRENCY_MISMATCH');
    }
    if (refund.amount.isZero()) throw new ValidationError('Refund amount must be greater than zero');
    if (refund.amount.isGreaterThan(this.refundableAmount)) {
      throw new RefundExceedsPaymentError(this.state.id, refund.amount.amountMinor, this.refundableAmount.amountMinor);
    }
    const operationId = requireNonBlank(refund.operationId, 'operationId', 100);
    if (this.refundedFor(operationId) > 0) {
      throw new Error(`Payment ${this.state.id} has already been refunded for operation ${operationId}`);
    }
    const refunds = [
      ...this.state.refunds,
      {
        operationId,
        refundId: requireNonBlank(refund.refundId, 'refundId', 200),
        amountMinor: refund.amount.amountMinor,
        reason: requireNonBlank(refund.reason, 'refundReason', 500),
        refundedAt: now,
      },
    ];
    this.state = { ...this.state, refunds, updatedAt: now };
    if (this.refundedAmount.equals(this.amount)) {
      this.state = { ...this.state, status: 'refunded' };
    }
  }

  toSnapshot(): PaymentSnapshot {
    return { ...this.state, refunds: this.state.refunds.map((r) => ({ ...r })) };
  }

  private assertPending(): void {
    if (this.state.status !== 'pending') {
      throw new PaymentNotPendingError(this.state.id, this.state.status);
    }
  }
}
