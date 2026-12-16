import type { Region } from '../../shared/domain/region';
import type { Actor } from '../../shared/domain/Actor';
import { PaymentAccessPolicy } from './accessPolicy';
import { assertKopecks, type Currency, type Kopecks, assertPositiveInt } from '../../shared/domain/money';
import type { Card, CardBrand } from './Card';
import { ValidationError } from '../../shared/domain/errors';
import {
  OrderAmountBelowMinimumError,
  OrderNotPayableError,
  PaymentExceedsBalanceError,
  PaymentNotPendingError,
  PaymentNotRefundableError,
  RefundExceedsPaymentError,
} from './errors';

/** Способ оплаты выбирает покупатель. */
export type PaymentMethod = 'card' | 'paypal';
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'paypal'];

/**
 * pending — платёж начат, но деньги ещё не списаны (PayPal ждёт подтверждения покупателя);
 * succeeded — деньги списаны, заказ оплачен; declined — платёж отклонён или прерван;
 * refunded — деньги возвращены покупателю полностью (частично возвращённый платёж остаётся succeeded,
 *            возвращённая сумма — в refundedKopecks).
 */
export type PaymentStatus = 'pending' | 'succeeded' | 'declined' | 'refunded';
export const PAYMENT_STATUSES: readonly PaymentStatus[] = ['pending', 'succeeded', 'declined', 'refunded'];

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  readonly payerId: string;
  /** Регион заказа (регион доставки) на момент оплаты; по нему персонал получает доступ к платежу. */
  readonly orderRegion: Region | null;
  readonly amountKopecks: Kopecks;
  /** Валюта платежа — всегда валюта заказа. */
  readonly currency: Currency;
  readonly method: PaymentMethod;
  status: PaymentStatus;
  readonly cardLast4: string | null;
  readonly cardBrand: CardBrand | null;
  /** Идентификатор платежа на стороне провайдера (например, PayPal order id). */
  readonly providerReference: string | null;
  /** Куда отправить покупателя для подтверждения платежа у провайдера. */
  readonly approvalUrl: string | null;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  /** Сколько уже возвращено (возвратов по платежу может быть несколько, в сумме не больше платежа). */
  refundedKopecks: Kopecks;
  /** Когда платёж возвращён полностью. */
  refundedAt: Date | null;
  readonly createdAt: Date;
  updatedAt: Date;
}

/** Заказ, который собираются оплатить, — как его видит контекст payments. */
export interface PayableOrder {
  readonly orderId: string;
  /** Сумма заказа к оплате. */
  readonly amountKopecks: Kopecks;
  /** Уже оплачено успешными платежами (заказ оплачивается частями). */
  readonly paidKopecks: Kopecks;
  readonly currency: Currency;
  readonly status: 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
  /** Регион заказа (из адреса доставки); null — у заказов без адреса. */
  readonly region: Region | null;
}

/**
 * Минимальная сумма оплаты заказа в минимальных единицах валюты: 100 ₽, 2 $, 2 €.
 * Заказ на меньшую сумму оформить можно, а оплатить — нет (его можно дополнить или отменить).
 */
export const MINIMUM_PAYMENT_KOPECKS: Readonly<Record<Currency, Kopecks>> = { RUB: 10_000, USD: 200, EUR: 200 };

/** Оплатить можно только заказ, ожидающий оплаты, с корректной суммой не ниже минимальной для его валюты. */
export function assertOrderPayable(order: PayableOrder): void {
  if (order.status !== 'pending_payment') {
    throw new OrderNotPayableError(order.orderId, order.status);
  }
  assertKopecks(order.amountKopecks, 'amountKopecks');
  const minimum = MINIMUM_PAYMENT_KOPECKS[order.currency];
  if (order.amountKopecks < minimum) {
    throw new OrderAmountBelowMinimumError(order.orderId, order.amountKopecks, order.currency, minimum);
  }
}

/** Сколько ещё можно заплатить по заказу. */
export function remainingToPay(order: PayableOrder): Kopecks {
  return Math.max(order.amountKopecks - order.paidKopecks, 0);
}

/**
 * Сумма очередного платежа: по умолчанию — весь остаток. Платёж должен быть положительным целым
 * и не больше остатка — переплата запрещена.
 */
export function resolvePaymentAmount(order: PayableOrder, requested?: number): Kopecks {
  assertOrderPayable(order);
  const remaining = remainingToPay(order);
  const amount = requested ?? remaining;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ValidationError('invalid_amount', 'amountKopecks must be a positive integer', { field: 'amountKopecks' });
  }
  assertWithinBalance(order, amount);
  return amount;
}

export function assertWithinBalance(order: PayableOrder, amountKopecks: Kopecks): void {
  const remaining = remainingToPay(order);
  if (amountKopecks > remaining) {
    throw new PaymentExceedsBalanceError(order.orderId, amountKopecks, remaining);
  }
}

export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  /** Оплата картой проходит синхронно: результат шлюза известен сразу. */
  static byCard(input: {
    id: string;
    order: PayableOrder;
    /** Сумма этого платежа (часть оплаты заказа). */
    amountKopecks: Kopecks;
    payerId: string;
    card: Card;
    result: { approved: true; transactionId: string } | { approved: false; reason: string };
    now: Date;
  }): Payment {
    resolvePaymentAmount(input.order, input.amountKopecks);
    return new Payment({
      id: input.id,
      orderId: input.order.orderId,
      payerId: input.payerId,
      orderRegion: input.order.region,
      amountKopecks: input.amountKopecks,
      currency: input.order.currency,
      method: 'card',
      status: input.result.approved ? 'succeeded' : 'declined',
      cardLast4: input.card.last4,
      cardBrand: input.card.brand,
      providerReference: null,
      approvalUrl: null,
      gatewayTransactionId: input.result.approved ? input.result.transactionId : null,
      failureReason: input.result.approved ? null : input.result.reason,
      refundedKopecks: 0,
      refundedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  /** PayPal: платёж создаётся в статусе pending и ждёт подтверждения покупателем. */
  static startPaypal(input: {
    id: string;
    order: PayableOrder;
    /** Сумма этого платежа (часть оплаты заказа). */
    amountKopecks: Kopecks;
    payerId: string;
    providerReference: string;
    approvalUrl: string;
    now: Date;
  }): Payment {
    resolvePaymentAmount(input.order, input.amountKopecks);
    return new Payment({
      id: input.id,
      orderId: input.order.orderId,
      payerId: input.payerId,
      orderRegion: input.order.region,
      amountKopecks: input.amountKopecks,
      currency: input.order.currency,
      method: 'paypal',
      status: 'pending',
      cardLast4: null,
      cardBrand: null,
      providerReference: input.providerReference,
      approvalUrl: input.approvalUrl,
      gatewayTransactionId: null,
      failureReason: null,
      refundedKopecks: 0,
      refundedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment({ ...props });
  }

  get id(): string { return this.props.id; }
  get orderId(): string { return this.props.orderId; }
  get payerId(): string { return this.props.payerId; }
  get orderRegion(): Region | null { return this.props.orderRegion; }
  get amountKopecks(): Kopecks { return this.props.amountKopecks; }
  get currency(): Currency { return this.props.currency; }
  get method(): PaymentMethod { return this.props.method; }
  get status(): PaymentStatus { return this.props.status; }
  get succeeded(): boolean { return this.props.status === 'succeeded'; }
  get isPending(): boolean { return this.props.status === 'pending'; }
  get cardLast4(): string | null { return this.props.cardLast4; }
  get cardBrand(): CardBrand | null { return this.props.cardBrand; }
  get providerReference(): string | null { return this.props.providerReference; }
  get approvalUrl(): string | null { return this.props.approvalUrl; }
  get gatewayTransactionId(): string | null { return this.props.gatewayTransactionId; }
  get failureReason(): string | null { return this.props.failureReason; }
  get refundedAt(): Date | null { return this.props.refundedAt; }
  get refundedKopecks(): Kopecks { return this.props.refundedKopecks; }
  /** Сколько ещё можно вернуть по платежу. */
  get refundableKopecks(): Kopecks {
    return this.props.status === 'succeeded' ? this.props.amountKopecks - this.props.refundedKopecks : 0;
  }
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }

  /** Плательщик видит свой платёж; поддержка и администратор — платежи по заказам своего региона. */
  isVisibleTo(actor: Actor): boolean {
    return this.props.payerId === actor.userId || PaymentAccessPolicy.canViewRegionPayment(actor, this.props.orderRegion);
  }

  /**
   * Возврат запрашивает плательщик (отмена своего заказа) или менеджер / администратор региона заказа
   * (отмена заказа своего региона). Поддержка — нет.
   */
  canBeRefundedBy(actor: Actor): boolean {
    return this.props.payerId === actor.userId || PaymentAccessPolicy.canRefundRegionPayment(actor, this.props.orderRegion);
  }

  /** Деньги списаны провайдером. */
  complete(transactionId: string, now: Date): void {
    this.assertPending();
    this.props.status = 'succeeded';
    this.props.gatewayTransactionId = transactionId;
    this.props.updatedAt = now;
  }

  decline(reason: string, now: Date): void {
    this.assertPending();
    this.props.status = 'declined';
    this.props.failureReason = reason;
    this.props.updatedAt = now;
  }

  /**
   * Вернуть можно только успешно проведённый платёж, в валюте платежа, целиком или частями:
   * сумма всех возвратов не больше суммы платежа.
   */
  assertRefundable(amountKopecks: number, currency: Currency): void {
    if (this.props.status !== 'succeeded' || !this.props.gatewayTransactionId) {
      throw new PaymentNotRefundableError(this.props.id, this.props.status);
    }
    assertPositiveInt(amountKopecks, 'amountKopecks');
    if (amountKopecks > this.refundableKopecks) {
      throw new RefundExceedsPaymentError(this.props.id, amountKopecks, this.refundableKopecks);
    }
    if (currency !== this.props.currency) {
      throw new ValidationError('refund_currency_mismatch', 'Refund must be made in the payment currency', {
        requested: currency,
        paid: this.props.currency,
      });
    }
  }

  /** Учитывает проведённый возврат; вернув всю сумму, платёж становится refunded. */
  recordRefund(amountKopecks: Kopecks, now: Date): void {
    this.assertRefundable(amountKopecks, this.props.currency);
    this.props.refundedKopecks += amountKopecks;
    if (this.props.refundedKopecks === this.props.amountKopecks) {
      this.props.status = 'refunded';
      this.props.refundedAt = now;
    }
    this.props.updatedAt = now;
  }

  private assertPending(): void {
    if (this.props.status !== 'pending') {
      throw new PaymentNotPendingError(this.props.id, this.props.status);
    }
  }
}
