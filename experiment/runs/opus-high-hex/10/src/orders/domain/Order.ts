import type { Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInteger, requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import {
  EmptyOrderError,
  ItemNotInOrderError,
  MixedCurrencyOrderError,
  OrderAlreadyDeliveredError,
  OrderAlreadyPaidError,
  OrderAssemblyStartedError,
  OrderBelowMinimumPaymentError,
  OrderNotAssemblableError,
  OrderNotCancellableError,
  OrderNotDeliverableError,
  OrderNotPayableError,
  OrderNotReturnableError,
  OrderOverpaymentError,
  PaymentAmountMismatchError,
  RefundExceedsPaidError,
  ReturnQuantityExceededError,
} from './errors';
import type { Region } from '../../shared/domain/Region';
import { DeliveryAddress, type DeliveryAddressData } from './DeliveryAddress';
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
 *
 * Оплата частями: заказ принимает несколько успешных платежей (в том числе разными способами),
 * каждый учитывается один раз (по paymentId). Пока сумма платежей меньше суммы заказа, он ждёт оплаты
 * (pending_payment, остаток — outstanding); когда она сравнялась с суммой заказа, заказ оплачен.
 * Переплата запрещена: платёж больше остатка не принимается. При отмене возвращаются все полученные платежи.
 *
 * Адрес доставки покупатель указывает при оформлении; регион доставки (deliveryRegion) берётся из него
 * и определяет, сотрудники какого региона видят и обрабатывают заказ. У заказов, оформленных до
 * появления адресов, адреса нет (null): их видит только покупатель.
 *
 * Возврат позиций (returnItems): у полностью оплаченного заказа (paid или delivered) можно вернуть часть
 * позиций с возвратом денег, не отменяя заказ. Возвратов может быть несколько; каждая единица товара
 * возвращается не больше одного раза. Сумма возврата — доля суммы заказа после скидки, приходящаяся на
 * возвращаемые позиции (скидка распределяется пропорционально цене). Чтобы округления не накапливались,
 * считается нарастающим итогом: возврат = доля(всё возвращённое после) − доля(всё возвращённое до),
 * доля(x) = ⌊x × total / subtotal⌋. Поэтому сумма всех возвратов никогда не превышает оплаченного,
 * а при возврате всех позиций в точности равна ему. Если заказ потом отменяют, возвращается
 * только ещё не возвращённое (refundDue), а на склад — только невозвращённые позиции (remainingLines).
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

/** Успешный платёж, засчитанный в оплату заказа. */
export interface OrderPaymentData {
  readonly paymentId: string;
  /** В минимальных единицах валюты заказа. */
  readonly amountMinor: number;
  readonly paidAt: Date;
}

/** Позиция возврата: сколько единиц товара возвращено. */
export interface OrderReturnLine {
  readonly productId: string;
  readonly quantity: number;
}

/** Возврат части позиций заказа с возвратом денег (заказ при этом не отменяется). */
export interface OrderReturnData {
  readonly returnId: string;
  readonly items: readonly OrderReturnLine[];
  /** Сумма к возврату покупателю с учётом скидки заказа, в минимальных единицах валюты заказа. */
  readonly amountMinor: number;
  readonly reason: string;
  readonly returnedAt: Date;
}

export const MAX_RETURN_REASON_LENGTH = 500;

/** Доля суммы после скидки, приходящаяся на позиции с суммой returnedSubtotal: ⌊returned × total / subtotal⌋. */
function discountedShare(returnedSubtotalMinor: number, subtotal: Money, total: Money): number {
  if (returnedSubtotalMinor >= subtotal.amountMinor) return total.amountMinor;
  return Number((BigInt(returnedSubtotalMinor) * BigInt(total.amountMinor)) / BigInt(subtotal.amountMinor));
}

export interface OrderSnapshot {
  readonly id: string;
  readonly customerId: string;
  /** Адрес доставки; null — заказ оформлен до появления адресов. */
  readonly deliveryAddress: DeliveryAddressData | null;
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
  /** Засчитанные платежи в порядке поступления; их сумма не больше totalMinor. */
  readonly payments: readonly OrderPaymentData[];
  /** Момент полной оплаты (сумма платежей сравнялась с суммой заказа). */
  readonly paidAt: Date | null;
  readonly assemblyStartedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancellationReason: string | null;
  /** Возвраты части позиций в порядке оформления. */
  readonly returns: readonly OrderReturnData[];
}

/** Изменяемая часть заказа: статус, платежи, возвраты и отметки этапов. */
interface OrderProgress {
  status: OrderStatus;
  updatedAt: Date;
  payments: readonly OrderPaymentData[];
  returns: readonly OrderReturnData[];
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
    readonly deliveryAddress: DeliveryAddress | null,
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
    deliveryAddress: DeliveryAddress;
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
    return new Order(params.id, params.customerId, params.deliveryAddress, Object.freeze(items), pricing, params.now, {
      status: 'pending_payment',
      updatedAt: params.now,
      payments: [],
      returns: [],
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
    const payments = Order.restorePayments(s, pricing.total);
    const returns = Order.restoreReturns(s, items, pricing, payments);
    const address = s.deliveryAddress ? DeliveryAddress.create(s.deliveryAddress) : null;
    return new Order(s.id, s.customerId, address, Object.freeze(items), pricing, s.createdAt, {
      status: s.status,
      updatedAt: s.updatedAt,
      payments,
      returns,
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

  /** Засчитанные платежи в порядке поступления. */
  get payments(): readonly OrderPaymentData[] {
    return this.progress.payments;
  }

  /** Сколько уже оплачено (сумма успешных платежей). */
  get paidAmount(): Money {
    return this.progress.payments.reduce(
      (sum, p) => sum.add(Money.of(p.amountMinor, this.currency)),
      Money.zero(this.currency),
    );
  }

  /** Сколько осталось оплатить; 0 — заказ оплачен полностью. */
  get outstanding(): Money {
    return this.total.subtract(this.paidAmount);
  }

  /** Деньги по заказу поступали (в том числе если он потом отменён — тогда их нужно вернуть). */
  get hasReceivedPayments(): boolean {
    return this.progress.payments.length > 0;
  }

  isOwnedBy(customerId: string): boolean {
    return this.customerId === customerId;
  }

  /** Регион доставки (из адреса); null — у заказа нет адреса, сотрудники регионов его не видят. */
  get deliveryRegion(): Region | null {
    return this.deliveryAddress?.region ?? null;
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
   * Отменить можно заказ, который ждёт оплаты (в том числе частично оплачен) или оплачен,
   * пока его сборка не началась. Причину указывает отменяющий. Возврат остатков и денег — забота use case;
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

  /**
   * Сумма, которую нужно вернуть покупателю после отмены: всё полученное (полная или частичная оплата)
   * за вычетом уже возвращённого по возвратам позиций, в валюте заказа; null — возвращать нечего.
   */
  refundDue(): Money | null {
    if (this.progress.status !== 'cancelled') return null;
    const due = this.paidAmount.subtract(this.refundedAmount);
    return due.isZero() ? null : due;
  }

  /** Возвраты части позиций в порядке оформления. */
  get returns(): readonly OrderReturnData[] {
    return this.progress.returns;
  }

  /** Сколько уже возвращено покупателю по возвратам позиций. */
  get refundedAmount(): Money {
    return this.progress.returns.reduce(
      (sum, r) => sum.add(Money.of(r.amountMinor, this.currency)),
      Money.zero(this.currency),
    );
  }

  /** Сколько единиц товара уже возвращено. */
  returnedQuantityOf(productId: string): number {
    return this.progress.returns
      .flatMap((r) => r.items)
      .filter((line) => line.productId === productId)
      .reduce((sum, line) => sum + line.quantity, 0);
  }

  /** Позиции, которые ещё не возвращены (их возвращают на склад при отмене). */
  remainingLines(): OrderReturnLine[] {
    return this.items
      .map((item) => ({ productId: item.productId, quantity: item.quantity - this.returnedQuantityOf(item.productId) }))
      .filter((line) => line.quantity > 0);
  }

  /**
   * Возврат части позиций с возвратом денег, без отмены заказа. Возможен у полностью оплаченного заказа
   * (paid или delivered). Сумма — доля суммы после скидки, приходящаяся на возвращаемые позиции
   * (нарастающим итогом, см. описание класса). Возвращает запись о возврате: её позиции нужно вернуть
   * на склад, а сумму — покупателю (может быть 0, если позиции стоят меньше минимальной единицы после скидки).
   */
  returnItems(returnId: string, lines: readonly OrderReturnLine[], reason: string, now: Date): OrderReturnData {
    const { status } = this.progress;
    if (status !== 'paid' && status !== 'delivered') throw new OrderNotReturnableError(this.id, status);
    if (lines.length === 0) throw new ValidationError('At least one item must be returned', 'RETURN_EMPTY');
    if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
      throw new ValidationError('Each product may appear in a return only once', 'RETURN_DUPLICATE_ITEMS');
    }

    let addedSubtotal = Money.zero(this.currency);
    for (const line of lines) {
      assertPositiveInteger(line.quantity, 'quantity');
      const item = this.items.find((i) => i.productId === line.productId);
      if (!item) throw new ItemNotInOrderError(this.id, line.productId);
      const returnable = item.quantity - this.returnedQuantityOf(item.productId);
      if (line.quantity > returnable) {
        throw new ReturnQuantityExceededError(this.id, item.productId, line.quantity, returnable);
      }
      addedSubtotal = addedSubtotal.add(item.unitPrice.multiply(line.quantity));
    }

    const before = this.returnedSubtotal(this.progress.returns).amountMinor;
    const after = before + addedSubtotal.amountMinor;
    const amount = Money.of(
      discountedShare(after, this.subtotal, this.total) - discountedShare(before, this.subtotal, this.total),
      this.currency,
    );
    const available = this.paidAmount.subtract(this.refundedAmount);
    if (amount.isGreaterThan(available)) {
      throw new RefundExceedsPaidError(this.id, amount.amountMinor, available.amountMinor, this.currency);
    }

    const record: OrderReturnData = {
      returnId: requireNonBlank(returnId, 'returnId', 64),
      items: lines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
      amountMinor: amount.amountMinor,
      reason: requireNonBlank(reason, 'reason', MAX_RETURN_REASON_LENGTH),
      returnedAt: now,
    };
    this.progress = { ...this.progress, returns: [...this.progress.returns, record], updatedAt: now };
    return record;
  }

  /** Сумма «цена × количество» по возвращённым позициям (до скидки). */
  private returnedSubtotal(returns: readonly OrderReturnData[]): Money {
    return Order.subtotalOfLines(this.items, returns, this.currency);
  }

  private static subtotalOfLines(items: readonly OrderItem[], returns: readonly OrderReturnData[], currency: Currency): Money {
    let sum = Money.zero(currency);
    for (const line of returns.flatMap((r) => r.items)) {
      const item = items.find((i) => i.productId === line.productId);
      if (!item) throw new Error(`Returned product ${line.productId} is not part of the order`);
      sum = sum.add(item.unitPrice.multiply(line.quantity));
    }
    return sum;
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
   * Можно ли сейчас оплачивать заказ: он ждёт оплаты (остаток больше нуля) и его сумма не меньше минимальной.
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

  /** Можно ли принять платёж на эту сумму: заказ можно оплачивать, валюта — заказа, сумма от 1 до остатка. */
  assertAcceptablePayment(amount: Money): void {
    this.assertPayable();
    if (amount.currency !== this.currency) throw new PaymentAmountMismatchError(this.id);
    if (amount.isZero()) throw new ValidationError('Payment amount must be greater than zero');
    if (amount.isGreaterThan(this.outstanding)) {
      throw new OrderOverpaymentError(this.id, amount.amountMinor, this.outstanding.amountMinor, this.currency);
    }
  }

  /**
   * Засчитывает успешный платёж (полный или частичный). Платёж с уже учтённым paymentId
   * повторно не засчитывается (возвращает false). Переплата запрещена. Когда сумма платежей
   * сравнялась с суммой заказа, заказ становится оплаченным.
   */
  recordPayment(paymentId: string, amount: Money, now: Date): boolean {
    const id = requireNonBlank(paymentId, 'paymentId', 64);
    if (this.progress.payments.some((p) => p.paymentId === id)) return false;
    this.assertAcceptablePayment(amount);

    const payments = [...this.progress.payments, { paymentId: id, amountMinor: amount.amountMinor, paidAt: now }];
    this.progress = { ...this.progress, payments, updatedAt: now };
    if (this.outstanding.isZero()) {
      this.progress = { ...this.progress, status: 'paid', paidAt: now };
    }
    return true;
  }

  /** Заказ оплачен полностью. */
  get isFullyPaid(): boolean {
    return this.outstanding.isZero();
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
      deliveryAddress: this.deliveryAddress?.toData() ?? null,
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
      payments: this.progress.payments.map((p) => ({ ...p })),
      paidAt: this.progress.paidAt,
      assemblyStartedAt: this.progress.assemblyStartedAt,
      deliveredAt: this.progress.deliveredAt,
      cancelledAt: this.progress.cancelledAt,
      cancellationReason: this.progress.cancellationReason,
      returns: this.progress.returns.map((r) => ({ ...r, items: r.items.map((line) => ({ ...line })) })),
    };
  }

  /**
   * Возвраты: только у оплачивавшегося заказа, каждая единица возвращена не больше одного раза,
   * сумма всех возвратов равна доле суммы после скидки на все возвращённые позиции и не больше оплаченного.
   */
  private static restoreReturns(
    s: OrderSnapshot,
    items: readonly OrderItem[],
    pricing: OrderPricing,
    payments: readonly OrderPaymentData[],
  ): readonly OrderReturnData[] {
    const returns = s.returns.map((r) => ({ ...r, items: r.items.map((line) => ({ ...line })) }));
    if (returns.length === 0) return returns;
    const inconsistent = (what: string) => new Error(`Order ${s.id} is inconsistent: ${what}`);
    if (new Set(returns.map((r) => r.returnId)).size !== returns.length) throw inconsistent('duplicate returns');
    for (const item of items) {
      const returned = returns
        .flatMap((r) => r.items)
        .filter((line) => line.productId === item.productId)
        .reduce((sum, line) => sum + line.quantity, 0);
      if (returned > item.quantity) throw inconsistent(`more items of ${item.productId} returned than ordered`);
    }
    const returnedSubtotal = Order.subtotalOfLines(items, returns, s.currency);
    const refunded = returns.reduce((sum, r) => sum + Money.of(r.amountMinor, s.currency).amountMinor, 0);
    if (refunded !== discountedShare(returnedSubtotal.amountMinor, pricing.subtotal, pricing.total)) {
      throw inconsistent('refunds do not match the discounted price of returned items');
    }
    const paid = payments.reduce((sum, p) => sum + p.amountMinor, 0);
    if (refunded > paid) throw inconsistent('refunds exceed the paid amount');
    return returns;
  }

  /** Платежи не превышают сумму заказа; оплаченный и доставленный заказы оплачены полностью. */
  private static restorePayments(s: OrderSnapshot, total: Money): readonly OrderPaymentData[] {
    const payments = s.payments.map((p) => ({ ...p }));
    const ids = new Set(payments.map((p) => p.paymentId));
    if (ids.size !== payments.length) throw new Error(`Order ${s.id} is inconsistent: duplicate payments`);
    const paid = payments.reduce((sum, p) => sum + Money.of(p.amountMinor, s.currency).amountMinor, 0);
    if (payments.some((p) => p.amountMinor <= 0) || paid > total.amountMinor) {
      throw new Error(`Order ${s.id} is inconsistent: payments exceed the order total`);
    }
    const fullyPaid = paid === total.amountMinor;
    if ((s.status === 'paid' || s.status === 'delivered') && !fullyPaid) {
      throw new Error(`Order ${s.id} is inconsistent: ${s.status} but not fully paid`);
    }
    if (s.status === 'pending_payment' && fullyPaid && !total.isZero()) {
      throw new Error(`Order ${s.id} is inconsistent: fully paid but still pending payment`);
    }
    return payments;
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
