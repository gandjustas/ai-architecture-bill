import type { Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInteger, requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import {
  EmptyOrderError,
  MixedCurrencyOrderError,
  OrderAlreadyDeliveredError,
  OrderBelowMinimumPaymentError,
  OrderAlreadyPaidError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  OrderNotPayableError,
  PaymentAmountMismatchError,
} from './errors';
import { minimumPaymentFor } from './MinimumPayment';

/**
 * Жизненный цикл заказа:
 *   pending_payment --оплата----> paid --доставка--> delivered
 *   pending_payment --отмена----> cancelled
 *   paid            --отмена----> cancelled   (с возвратом денег)
 * Доставленный и отменённый заказы — конечные состояния: доставленный отменить нельзя.
 *
 * Валюта заказа — валюта его позиций; смешивать валюты в одном заказе нельзя.
 * Оплата и возврат проходят строго в валюте заказа.
 * Оплатить можно только заказ на сумму не меньше минимальной (100 ₽ / 2 $ / 2 €, см. MinimumPayment).
 */
export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItemData {
  readonly productId: string;
  readonly productName: string;
  /** Цена за единицу в минимальных единицах валюты. */
  readonly unitPriceMinor: number;
  readonly currency: Currency;
  readonly quantity: number;
}

export class OrderItem {
  private constructor(
    readonly productId: string,
    readonly productName: string,
    readonly unitPrice: Money,
    readonly quantity: number,
  ) {}

  static create(data: OrderItemData): OrderItem {
    assertPositiveInteger(data.quantity, 'quantity');
    return new OrderItem(
      requireNonBlank(data.productId, 'productId', 64),
      requireNonBlank(data.productName, 'productName', 200),
      Money.of(data.unitPriceMinor, data.currency, 'unitPrice'),
      data.quantity,
    );
  }

  get currency(): Currency {
    return this.unitPrice.currency;
  }

  get lineTotal(): Money {
    return this.unitPrice.multiply(this.quantity);
  }

  toData(): OrderItemData {
    return {
      productId: this.productId,
      productName: this.productName,
      unitPriceMinor: this.unitPrice.amountMinor,
      currency: this.unitPrice.currency,
      quantity: this.quantity,
    };
  }
}

export interface OrderSnapshot {
  readonly id: string;
  readonly customerId: string;
  readonly status: OrderStatus;
  readonly currency: Currency;
  readonly items: readonly OrderItemData[];
  readonly totalMinor: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly paidAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly cancelledAt: Date | null;
}

export class Order {
  private constructor(
    readonly id: string,
    readonly customerId: string,
    private status_: OrderStatus,
    readonly items: readonly OrderItem[],
    readonly total: Money,
    readonly createdAt: Date,
    private updatedAt_: Date,
    private paidAt_: Date | null,
    private deliveredAt_: Date | null,
    private cancelledAt_: Date | null,
  ) {}

  /** Новый заказ из позиций с зафиксированными ценами; ожидает оплаты. */
  static place(params: { id: string; customerId: string; items: readonly OrderItemData[]; now: Date }): Order {
    if (params.items.length === 0) throw new EmptyOrderError();
    const items = params.items.map((data) => OrderItem.create(data));
    const productIds = new Set(items.map((item) => item.productId));
    if (productIds.size !== items.length) {
      throw new ValidationError('Order contains duplicate products');
    }
    return new Order(
      params.id,
      params.customerId,
      'pending_payment',
      Object.freeze(items),
      Order.sum(items),
      params.now,
      params.now,
      null,
      null,
      null,
    );
  }

  static restore(s: OrderSnapshot): Order {
    const items = s.items.map((data) => OrderItem.create(data));
    const total = Order.sum(items);
    if (!total.equals(Money.of(s.totalMinor, s.currency))) {
      throw new Error(`Order ${s.id} is inconsistent: stored total differs from the sum of its items`);
    }
    return new Order(
      s.id,
      s.customerId,
      s.status,
      Object.freeze(items),
      total,
      s.createdAt,
      s.updatedAt,
      s.paidAt,
      s.deliveredAt,
      s.cancelledAt,
    );
  }

  get currency(): Currency {
    return this.total.currency;
  }

  get status(): OrderStatus {
    return this.status_;
  }

  get updatedAt(): Date {
    return this.updatedAt_;
  }

  get paidAt(): Date | null {
    return this.paidAt_;
  }

  get deliveredAt(): Date | null {
    return this.deliveredAt_;
  }

  get cancelledAt(): Date | null {
    return this.cancelledAt_;
  }

  /** Заказ был оплачен (в том числе если потом отменён — тогда деньги подлежат возврату). */
  get wasPaid(): boolean {
    return this.paidAt_ !== null;
  }

  isOwnedBy(customerId: string): boolean {
    return this.customerId === customerId;
  }

  /**
   * Отменить можно неоплаченный или оплаченный, но ещё не доставленный заказ.
   * Возврат остатков и денег — забота use case; сумма к возврату — refundDue().
   */
  cancel(now: Date): void {
    if (this.status_ === 'delivered') throw new OrderAlreadyDeliveredError(this.id);
    if (this.status_ !== 'pending_payment' && this.status_ !== 'paid') {
      throw new OrderNotCancellableError(this.id, this.status_);
    }
    this.status_ = 'cancelled';
    this.cancelledAt_ = now;
    this.updatedAt_ = now;
  }

  /** Сумма, которую нужно вернуть покупателю после отмены: весь заказ в его валюте, если он был оплачен. */
  refundDue(): Money | null {
    return this.status_ === 'cancelled' && this.wasPaid ? this.total : null;
  }

  /** Минимальная сумма заказа, при которой его можно оплатить (в валюте заказа). */
  get minimumPayment(): Money {
    return minimumPaymentFor(this.currency);
  }

  /** Бизнес-правило: заказ на сумму меньше минимальной оплатить нельзя. */
  meetsMinimumPayment(): boolean {
    return !this.total.isLessThan(this.minimumPayment);
  }

  /**
   * Можно ли сейчас оплачивать заказ: он ждёт оплаты и его сумма не меньше минимальной.
   * Контекст payments спрашивает об этом до обращения к провайдеру (через OrdersApi).
   */
  assertPayable(): void {
    if (this.status_ === 'paid' || this.status_ === 'delivered') throw new OrderAlreadyPaidError(this.id);
    if (this.status_ !== 'pending_payment') throw new OrderNotPayableError(this.id, this.status_);
    if (!this.meetsMinimumPayment()) {
      throw new OrderBelowMinimumPaymentError(this.id, this.minimumPayment.amountMinor, this.currency);
    }
  }

  /** Оплата засчитывается, только если заказ можно оплатить и совпадают сумма и валюта. */
  markPaid(amount: Money, now: Date): void {
    this.assertPayable();
    if (!amount.equals(this.total)) throw new PaymentAmountMismatchError(this.id);
    this.status_ = 'paid';
    this.paidAt_ = now;
    this.updatedAt_ = now;
  }

  /** Доставить можно только оплаченный заказ. */
  markDelivered(now: Date): void {
    if (this.status_ !== 'paid') throw new OrderNotDeliverableError(this.id, this.status_);
    this.status_ = 'delivered';
    this.deliveredAt_ = now;
    this.updatedAt_ = now;
  }

  toSnapshot(): OrderSnapshot {
    return {
      id: this.id,
      customerId: this.customerId,
      status: this.status_,
      currency: this.currency,
      items: this.items.map((item) => item.toData()),
      totalMinor: this.total.amountMinor,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt_,
      paidAt: this.paidAt_,
      deliveredAt: this.deliveredAt_,
      cancelledAt: this.cancelledAt_,
    };
  }

  /** Сумма позиций; заодно проверяет инвариант «одна валюта на заказ». */
  private static sum(items: readonly OrderItem[]): Money {
    const currencies = items.map((item) => item.currency);
    const currency = currencies[0]!;
    if (currencies.some((c) => c !== currency)) throw new MixedCurrencyOrderError(currencies);
    return items.reduce((total, item) => total.add(item.lineTotal), Money.zero(currency));
  }
}
