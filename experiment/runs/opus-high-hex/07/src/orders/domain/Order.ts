import type { Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInteger, requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import {
  EmptyOrderError,
  MixedCurrencyOrderError,
  OrderAlreadyDeliveredError,
  OrderAlreadyPaidError,
  OrderAssemblyStartedError,
  OrderBelowMinimumPaymentError,
  OrderNotAssemblableError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  OrderNotPayableError,
  PaymentAmountMismatchError,
} from './errors';
import { chooseDiscount, MAX_DISCOUNT_PERCENT, maxDiscountFor, type AppliedDiscount, type DiscountKind } from './Discount';
import { minimumPaymentFor } from './MinimumPayment';
import type { PromoCode } from './PromoCode';

/**
 * Жизненный цикл заказа:
 *   pending_payment --оплата----> paid --доставка--> delivered
 *   pending_payment --отмена----> cancelled
 *   paid            --отмена----> cancelled   (с возвратом денег)
 * Доставленный и отменённый заказы — конечные состояния.
 *
 * Сборка — отдельный признак (assemblyStartedAt), а не статус: её можно начать для заказа,
 * который ждёт оплаты или уже оплачен. После начала сборки заказ отменить нельзя —
 * ни оплаченный, ни неоплаченный. Доставить можно только оплаченный заказ, сборка которого начата.
 * Отмена всегда сопровождается причиной, которую указывает отменяющий.
 *
 * Валюта заказа — валюта его позиций; смешивать валюты в одном заказе нельзя.
 *
 * Стоимость: subtotal — сумма «цена × количество» по позициям; из неё вычитается скидка
 * (см. Discount: 10% за заказ больше 5000 ₽, 20% по промокоду SALE20, большая из них, не больше 50%).
 * total — сумма после скидки: именно её оплачивают, возвращают и сравнивают с минимальной суммой.
 * Скидка фиксируется при оформлении и потом не пересчитывается.
 *
 * Оплата и возврат проходят строго в валюте заказа.
 * Оплатить можно только заказ на сумму (после скидки) не меньше минимальной (100 ₽ / 2 $ / 2 €, см. MinimumPayment).
 */
export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export const MAX_CANCELLATION_REASON_LENGTH = 500;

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
  /** Сумма позиций до скидки. */
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  /** Применённый процент скидки; null — скидки нет. */
  readonly discountPercent: number | null;
  readonly discountKind: DiscountKind | null;
  /** Промокод, введённый покупателем при оформлении (даже если выгоднее оказалась другая скидка). */
  readonly promoCode: string | null;
  /** Сумма к оплате: subtotal − discount. */
  readonly totalMinor: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly paidAt: Date | null;
  readonly assemblyStartedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancellationReason: string | null;
}

/** Изменяемая часть заказа: статус и отметки этапов. */
interface OrderProgress {
  status: OrderStatus;
  updatedAt: Date;
  paidAt: Date | null;
  assemblyStartedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
}

/** Стоимость заказа, зафиксированная при оформлении. */
interface OrderPricing {
  readonly subtotal: Money;
  readonly discount: AppliedDiscount | null;
  readonly promoCode: string | null;
  readonly total: Money;
}

export class Order {
  private constructor(
    readonly id: string,
    readonly customerId: string,
    readonly items: readonly OrderItem[],
    private readonly pricing: OrderPricing,
    readonly createdAt: Date,
    private progress: OrderProgress,
  ) {}

  /**
   * Новый заказ из позиций с зафиксированными ценами; ожидает оплаты.
   * Скидка выбирается здесь же по сумме позиций и промокоду и больше не меняется.
   */
  static place(params: {
    id: string;
    customerId: string;
    items: readonly OrderItemData[];
    promoCode?: PromoCode | null;
    now: Date;
  }): Order {
    if (params.items.length === 0) throw new EmptyOrderError();
    const items = params.items.map((data) => OrderItem.create(data));
    const productIds = new Set(items.map((item) => item.productId));
    if (productIds.size !== items.length) {
      throw new ValidationError('Order contains duplicate products');
    }
    const subtotal = Order.sum(items);
    const promoCode = params.promoCode ?? null;
    const discount = chooseDiscount(subtotal, promoCode);
    const pricing: OrderPricing = {
      subtotal,
      discount,
      promoCode: promoCode?.code ?? null,
      total: discount ? subtotal.subtract(discount.amount) : subtotal,
    };
    return new Order(params.id, params.customerId, Object.freeze(items), pricing, params.now, {
      status: 'pending_payment',
      updatedAt: params.now,
      paidAt: null,
      assemblyStartedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      cancellationReason: null,
    });
  }

  /**
   * Восстановление из хранилища. Скидка не пересчитывается по текущим правилам
   * (они могли измениться после оформления), но проверяется согласованность сумм.
   */
  static restore(s: OrderSnapshot): Order {
    const items = s.items.map((data) => OrderItem.create(data));
    const pricing = Order.restorePricing(s, Order.sum(items));
    return new Order(s.id, s.customerId, Object.freeze(items), pricing, s.createdAt, {
      status: s.status,
      updatedAt: s.updatedAt,
      paidAt: s.paidAt,
      assemblyStartedAt: s.assemblyStartedAt,
      deliveredAt: s.deliveredAt,
      cancelledAt: s.cancelledAt,
      cancellationReason: s.cancellationReason,
    });
  }

  get currency(): Currency {
    return this.pricing.total.currency;
  }

  /** Сумма «цена × количество» по всем позициям, до скидки. */
  get subtotal(): Money {
    return this.pricing.subtotal;
  }

  /** Применённая скидка; null — скидки нет. */
  get discount(): AppliedDiscount | null {
    return this.pricing.discount;
  }

  get promoCode(): string | null {
    return this.pricing.promoCode;
  }

  /** Сумма заказа после скидки: её оплачивают и возвращают, с ней сравнивают минимальную сумму. */
  get total(): Money {
    return this.pricing.total;
  }

  get status(): OrderStatus {
    return this.progress.status;
  }

  get updatedAt(): Date {
    return this.progress.updatedAt;
  }

  get paidAt(): Date | null {
    return this.progress.paidAt;
  }

  get assemblyStartedAt(): Date | null {
    return this.progress.assemblyStartedAt;
  }

  /** Признак «сборка начата». */
  get isAssemblyStarted(): boolean {
    return this.progress.assemblyStartedAt !== null;
  }

  get deliveredAt(): Date | null {
    return this.progress.deliveredAt;
  }

  get cancelledAt(): Date | null {
    return this.progress.cancelledAt;
  }

  get cancellationReason(): string | null {
    return this.progress.cancellationReason;
  }

  /** Заказ был оплачен (в том числе если потом отменён — тогда деньги подлежат возврату). */
  get wasPaid(): boolean {
    return this.progress.paidAt !== null;
  }

  isOwnedBy(customerId: string): boolean {
    return this.customerId === customerId;
  }

  /**
   * Начало сборки: заказ ждёт оплаты или оплачен и ещё не собирается.
   * С этого момента заказ нельзя отменить.
   */
  startAssembly(now: Date): void {
    const { status } = this.progress;
    if (status !== 'pending_payment' && status !== 'paid') {
      throw new OrderNotAssemblableError(this.id, `order is ${status}`);
    }
    if (this.isAssemblyStarted) throw new OrderNotAssemblableError(this.id, 'assembly has already started');
    this.progress = { ...this.progress, assemblyStartedAt: now, updatedAt: now };
  }

  /**
   * Отменить можно заказ, который ждёт оплаты или оплачен, пока его сборка не началась.
   * Причину указывает отменяющий. Возврат остатков и денег — забота use case;
   * сумма к возврату — refundDue().
   */
  cancel(reason: string, now: Date): void {
    const { status } = this.progress;
    if (status === 'delivered') throw new OrderAlreadyDeliveredError(this.id);
    if (status !== 'pending_payment' && status !== 'paid') {
      throw new OrderNotCancellableError(this.id, status);
    }
    if (this.isAssemblyStarted) throw new OrderAssemblyStartedError(this.id);
    this.progress = {
      ...this.progress,
      status: 'cancelled',
      cancelledAt: now,
      cancellationReason: requireNonBlank(reason, 'reason', MAX_CANCELLATION_REASON_LENGTH),
      updatedAt: now,
    };
  }

  /** Сумма, которую нужно вернуть покупателю после отмены: весь заказ в его валюте, если он был оплачен. */
  refundDue(): Money | null {
    return this.progress.status === 'cancelled' && this.wasPaid ? this.total : null;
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
    const { status } = this.progress;
    if (status === 'paid' || status === 'delivered') throw new OrderAlreadyPaidError(this.id);
    if (status !== 'pending_payment') throw new OrderNotPayableError(this.id, status);
    if (!this.meetsMinimumPayment()) {
      throw new OrderBelowMinimumPaymentError(this.id, this.minimumPayment.amountMinor, this.currency);
    }
  }

  /** Оплата засчитывается, только если заказ можно оплатить и совпадают сумма и валюта. */
  markPaid(amount: Money, now: Date): void {
    this.assertPayable();
    if (!amount.equals(this.total)) throw new PaymentAmountMismatchError(this.id);
    this.progress = { ...this.progress, status: 'paid', paidAt: now, updatedAt: now };
  }

  /** Доставить можно только оплаченный заказ, сборка которого начата. */
  markDelivered(now: Date): void {
    if (this.progress.status !== 'paid') throw new OrderNotDeliverableError(this.id, this.progress.status);
    if (!this.isAssemblyStarted) throw new OrderNotDeliverableError(this.id, 'paid, assembly not started');
    this.progress = { ...this.progress, status: 'delivered', deliveredAt: now, updatedAt: now };
  }

  toSnapshot(): OrderSnapshot {
    return {
      id: this.id,
      customerId: this.customerId,
      status: this.progress.status,
      currency: this.currency,
      items: this.items.map((item) => item.toData()),
      subtotalMinor: this.pricing.subtotal.amountMinor,
      discountMinor: this.pricing.discount?.amount.amountMinor ?? 0,
      discountPercent: this.pricing.discount?.percent ?? null,
      discountKind: this.pricing.discount?.kind ?? null,
      promoCode: this.pricing.promoCode,
      totalMinor: this.pricing.total.amountMinor,
      createdAt: this.createdAt,
      updatedAt: this.progress.updatedAt,
      paidAt: this.progress.paidAt,
      assemblyStartedAt: this.progress.assemblyStartedAt,
      deliveredAt: this.progress.deliveredAt,
      cancelledAt: this.progress.cancelledAt,
      cancellationReason: this.progress.cancellationReason,
    };
  }

  private static restorePricing(s: OrderSnapshot, subtotal: Money): OrderPricing {
    const inconsistent = (what: string) => new Error(`Order ${s.id} is inconsistent: ${what}`);
    if (!subtotal.equals(Money.of(s.subtotalMinor, s.currency))) {
      throw inconsistent('stored subtotal differs from the sum of its items');
    }
    const discountAmount = Money.of(s.discountMinor, s.currency);
    let discount: AppliedDiscount | null = null;
    if (s.discountKind === null) {
      if (!discountAmount.isZero() || s.discountPercent !== null) throw inconsistent('discount without a kind');
    } else {
      const percent = s.discountPercent;
      if (percent === null || !Number.isSafeInteger(percent) || percent <= 0 || percent > MAX_DISCOUNT_PERCENT) {
        throw inconsistent('discount percent is out of range');
      }
      if (discountAmount.isGreaterThan(maxDiscountFor(subtotal))) {
        throw inconsistent('discount exceeds the maximum share of the order');
      }
      if (s.discountKind === 'promo_code' && s.promoCode === null) throw inconsistent('promo discount without a code');
      discount = { kind: s.discountKind, percent, amount: discountAmount };
    }
    const total = subtotal.subtract(discountAmount);
    if (!total.equals(Money.of(s.totalMinor, s.currency))) {
      throw inconsistent('stored total differs from subtotal minus discount');
    }
    return { subtotal, discount, promoCode: s.promoCode, total };
  }

  /** Сумма позиций; заодно проверяет инвариант «одна валюта на заказ». */
  private static sum(items: readonly OrderItem[]): Money {
    const currencies = items.map((item) => item.currency);
    const currency = currencies[0]!;
    if (currencies.some((c) => c !== currency)) throw new MixedCurrencyOrderError(currencies);
    return items.reduce((total, item) => total.add(item.lineTotal), Money.zero(currency));
  }
}
