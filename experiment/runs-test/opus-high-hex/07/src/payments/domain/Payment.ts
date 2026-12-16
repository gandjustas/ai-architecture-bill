import type { Actor } from '../../shared/domain/Actor';
import { PaymentAccessPolicy } from './accessPolicy';
import { assertKopecks, type Currency, type Kopecks } from '../../shared/domain/money';
import type { Card, CardBrand } from './Card';
import { ValidationError } from '../../shared/domain/errors';
import { OrderAmountBelowMinimumError, OrderNotPayableError, PaymentNotPendingError, PaymentNotRefundableError } from './errors';

/** Способ оплаты выбирает покупатель. */
export type PaymentMethod = 'card' | 'paypal';
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'paypal'];

/**
 * pending — платёж начат, но деньги ещё не списаны (PayPal ждёт подтверждения покупателя);
 * succeeded — деньги списаны, заказ оплачен; declined — платёж отклонён или прерван;
 * refunded — деньги возвращены покупателю.
 */
export type PaymentStatus = 'pending' | 'succeeded' | 'declined' | 'refunded';
export const PAYMENT_STATUSES: readonly PaymentStatus[] = ['pending', 'succeeded', 'declined', 'refunded'];

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  readonly payerId: string;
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
  refundedAt: Date | null;
  readonly createdAt: Date;
  updatedAt: Date;
}

/** Заказ, который собираются оплатить, — как его видит контекст payments. */
export interface PayableOrder {
  readonly orderId: string;
  readonly amountKopecks: Kopecks;
  readonly currency: Currency;
  readonly status: 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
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

export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  /** Оплата картой проходит синхронно: результат шлюза известен сразу. */
  static byCard(input: {
    id: string;
    order: PayableOrder;
    payerId: string;
    card: Card;
    result: { approved: true; transactionId: string } | { approved: false; reason: string };
    now: Date;
  }): Payment {
    assertOrderPayable(input.order);
    return new Payment({
      id: input.id,
      orderId: input.order.orderId,
      payerId: input.payerId,
      amountKopecks: input.order.amountKopecks,
      currency: input.order.currency,
      method: 'card',
      status: input.result.approved ? 'succeeded' : 'declined',
      cardLast4: input.card.last4,
      cardBrand: input.card.brand,
      providerReference: null,
      approvalUrl: null,
      gatewayTransactionId: input.result.approved ? input.result.transactionId : null,
      failureReason: input.result.approved ? null : input.result.reason,
      refundedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  /** PayPal: платёж создаётся в статусе pending и ждёт подтверждения покупателем. */
  static startPaypal(input: {
    id: string;
    order: PayableOrder;
    payerId: string;
    providerReference: string;
    approvalUrl: string;
    now: Date;
  }): Payment {
    assertOrderPayable(input.order);
    return new Payment({
      id: input.id,
      orderId: input.order.orderId,
      payerId: input.payerId,
      amountKopecks: input.order.amountKopecks,
      currency: input.order.currency,
      method: 'paypal',
      status: 'pending',
      cardLast4: null,
      cardBrand: null,
      providerReference: input.providerReference,
      approvalUrl: input.approvalUrl,
      gatewayTransactionId: null,
      failureReason: null,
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
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }

  /** Плательщик видит свой платёж; поддержка и администратор — все. */
  isVisibleTo(actor: Actor): boolean {
    return this.props.payerId === actor.userId || PaymentAccessPolicy.canViewAllPayments(actor);
  }

  /** Возврат запрашивает плательщик (отмена своего заказа) или администратор. Поддержка — нет. */
  canBeRefundedBy(actor: Actor): boolean {
    return this.props.payerId === actor.userId || PaymentAccessPolicy.canRefundAnyPayment(actor);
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

  /** Вернуть можно только успешно проведённый платёж, только целиком и только в валюте платежа. */
  assertRefundable(amountKopecks: number, currency: Currency): void {
    if (this.props.status !== 'succeeded' || !this.props.gatewayTransactionId) {
      throw new PaymentNotRefundableError(this.props.id, this.props.status);
    }
    if (amountKopecks !== this.props.amountKopecks) {
      throw new ValidationError('partial_refund_not_supported', 'Only full refunds are supported', {
        requested: amountKopecks,
        paid: this.props.amountKopecks,
      });
    }
    if (currency !== this.props.currency) {
      throw new ValidationError('refund_currency_mismatch', 'Refund must be made in the payment currency', {
        requested: currency,
        paid: this.props.currency,
      });
    }
  }

  markRefunded(now: Date): void {
    this.assertRefundable(this.props.amountKopecks, this.props.currency);
    this.props.status = 'refunded';
    this.props.refundedAt = now;
    this.props.updatedAt = now;
  }

  private assertPending(): void {
    if (this.props.status !== 'pending') {
      throw new PaymentNotPendingError(this.props.id, this.props.status);
    }
  }
}
