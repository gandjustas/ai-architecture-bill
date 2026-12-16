import type { Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import { parseRegion } from '../../shared/domain/Region';
import type { CardBrand } from './CardDetails';
import { PaymentNotPendingError, PaymentNotRefundableError } from './errors';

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
  /** Идентификатор возврата у провайдера (тот же провайдер, что принял платёж). */
  readonly refundId: string | null;
  readonly refundedAt: Date | null;
  /** Причина возврата — причина отмены заказа, указанная отменяющим. */
  readonly refundReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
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
 * Возврат — всегда полный, в валюте платежа и через того же провайдера, что принял платёж.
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
      refundId: null,
      refundedAt: null,
      refundReason: null,
      createdAt: p.now,
      updatedAt: p.now,
    });
  }

  static restore(snapshot: PaymentSnapshot): Payment {
    return new Payment({ ...snapshot });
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

  /** Деньги возвращены покупателю провайдером. Возможно только для успешного платежа. */
  markRefunded(refundId: string, reason: string, now: Date): void {
    if (this.state.status !== 'succeeded') {
      throw new PaymentNotRefundableError(this.state.id, this.state.status);
    }
    this.state = {
      ...this.state,
      status: 'refunded',
      refundId: requireNonBlank(refundId, 'refundId', 200),
      refundedAt: now,
      refundReason: requireNonBlank(reason, 'refundReason', 500),
      updatedAt: now,
    };
  }

  toSnapshot(): PaymentSnapshot {
    return { ...this.state };
  }

  private assertPending(): void {
    if (this.state.status !== 'pending') {
      throw new PaymentNotPendingError(this.state.id, this.state.status);
    }
  }
}
