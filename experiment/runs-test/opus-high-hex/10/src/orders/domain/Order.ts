import type { Actor } from '../../shared/domain/Actor';
import { OrderAccessPolicy } from './accessPolicy';
import { ValidationError } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, type Currency, type Kopecks } from '../../shared/domain/money';
import type { Region } from '../../shared/domain/region';
import { parseDeliveryAddress, type DeliveryAddress, type DeliveryAddressInput } from './DeliveryAddress';
import {
  allocateRefund,
  discountedValue,
  parseReturnItems,
  parseReturnReason,
  type RefundAllocation,
  type ReturnItem,
} from './returns';
import { commonCurrency } from './currency';
import { OrderOverpaymentError, OrderReturnQuantityError, OrderStatusConflictError } from './errors';
import { calculateDiscount, parsePromoCode, type Discount } from './pricing';

/**
 * Заказ оплачивается частями — несколькими платежами, в том числе разными способами. Пока сумма успешных
 * платежей меньше суммы заказа, он остаётся pending_payment (частично оплачен); когда сумма достигнута —
 * paid. Переплата запрещена. При отмене возвращаются все успешные платежи.
 *
 * pending_payment → paid → delivered
 *        ↓            ↓
 *    cancelled    cancelled (с возвратом денег)
 *
 * Оплаченный (или доставленный) заказ можно вернуть частично, не отменяя: менеджер или администратор возвращает
 * деньги за часть позиций (см. returns.ts). Возвратов может быть несколько, в сумме не больше оплаченного.
 *
 * Независимо от статуса у заказа есть этап сборки: признак «сборка начата» (assemblyStartedAt).
 * Сборку можно начать у неоплаченного или оплаченного заказа. После её начала заказ отменить нельзя —
 * ни оплаченный, ни неоплаченный.
 */
export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

/** Строка заказа — снимок товара и цены на момент оформления. */
export interface OrderLine {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: Kopecks;
  readonly quantity: number;
}

/** Строка на входе в оформление: цена товара вместе с её валютой. */
export interface PricedLine extends OrderLine {
  readonly currency: Currency;
}

/** Успешный платёж, зачтённый в оплату заказа. */
export interface OrderPayment {
  readonly paymentId: string;
  readonly amountKopecks: Kopecks;
  readonly paidAt: Date;
}

/** Возврат денег по одному платежу — при отмене заказа (returnId = null) или при возврате позиций. */
export interface OrderRefund {
  readonly refundId: string;
  readonly paymentId: string;
  readonly amountKopecks: Kopecks;
  readonly returnId: string | null;
}

/** Проведённый провайдером возврат, который предъявляют заказу при отмене или возврате позиций. */
export interface RefundReceipt {
  readonly refundId: string;
  readonly paymentId: string;
  readonly amountKopecks: Kopecks;
  readonly currency: Currency;
}

/** Возврат части позиций заказа без отмены. */
export interface OrderReturn {
  readonly returnId: string;
  readonly items: readonly ReturnItem[];
  /** Сумма к возврату — по позициям с учётом скидки заказа. */
  readonly amountKopecks: Kopecks;
  readonly reason: string;
  readonly createdAt: Date;
}

/** Рассчитанный, но ещё не проведённый возврат позиций. */
export interface ReturnPlan {
  readonly items: readonly ReturnItem[];
  readonly amountKopecks: Kopecks;
  /** Как сумма распределяется по платежам заказа. */
  readonly allocations: readonly RefundAllocation[];
}

export const MAX_CANCELLATION_REASON_LENGTH = 255;

/** Причину отмены указывает тот, кто отменяет; она уходит в возврат и в уведомление покупателю. */
export function parseCancellationReason(raw: string): string {
  const reason = raw.trim().replace(/\s+/g, ' ');
  if (reason.length === 0 || reason.length > MAX_CANCELLATION_REASON_LENGTH) {
    throw new ValidationError(
      'invalid_cancellation_reason',
      `Cancellation reason must be 1..${MAX_CANCELLATION_REASON_LENGTH} characters long`,
      { field: 'reason' },
    );
  }
  return reason;
}

export interface OrderProps {
  readonly id: string;
  readonly customerId: string;
  /** Валюта заказа: все строки в ней; в ней же проходят оплата и возврат. */
  readonly currency: Currency;
  readonly lines: readonly OrderLine[];
  status: OrderStatus;
  /** Успешные платежи; их сумма не превышает сумму заказа. */
  readonly payments: OrderPayment[];
  /** Возвраты денег: при отмене и при возврате позиций. */
  readonly refunds: OrderRefund[];
  /** Возвраты части позиций. */
  readonly returns: OrderReturn[];
  readonly createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  /** Сборка начата: с этого момента заказ отменить нельзя. */
  assemblyStartedAt: Date | null;
  cancellationReason: string | null;
  /** Скидка, рассчитанная при оформлении; дальше сумма заказа не пересчитывается. */
  readonly discount: Discount | null;
  /**
   * Адрес доставки, указанный при оформлении; его регион — регион заказа (по нему персонал получает доступ).
   * null — у заказов, оформленных до появления адресов: они не относятся ни к одному региону.
   */
  readonly deliveryAddress: DeliveryAddress | null;
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(input: {
    id: string;
    customerId: string;
    lines: readonly PricedLine[];
    /** Промокод, который покупатель ввёл при оформлении. */
    promoCode?: string | null;
    /** Адрес доставки — обязателен; из него берётся регион заказа. */
    deliveryAddress: DeliveryAddressInput;
    now: Date;
  }): Order {
    const promoCode = parsePromoCode(input.promoCode);
    const deliveryAddress = parseDeliveryAddress(input.deliveryAddress);
    const currency = commonCurrency(input.lines.map((l) => l.currency));
    if (input.lines.length === 0 || !currency) {
      throw new ValidationError('empty_order', 'Order must contain at least one line');
    }
    const seen = new Set<string>();
    for (const line of input.lines) {
      if (seen.has(line.productId)) {
        throw new ValidationError('duplicate_order_line', `Product ${line.productId} appears twice in the order`);
      }
      seen.add(line.productId);
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
      assertPositiveInt(line.quantity, 'quantity');
    }
    const subtotalKopecks = input.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
    assertKopecks(subtotalKopecks, 'subtotalKopecks');
    const order = new Order({
      id: input.id,
      customerId: input.customerId,
      currency,
      lines: input.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        unitPriceKopecks: l.unitPriceKopecks,
        quantity: l.quantity,
      })),
      status: 'pending_payment',
      payments: [],
      refunds: [],
      returns: [],
      createdAt: input.now,
      updatedAt: input.now,
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
      assemblyStartedAt: null,
      cancellationReason: null,
      discount: calculateDiscount(subtotalKopecks, currency, promoCode),
      deliveryAddress,
    });
    assertKopecks(order.totalKopecks, 'totalKopecks');
    return order;
  }

  static restore(props: OrderProps): Order {
    return new Order({
      ...props,
      lines: props.lines.map((l) => ({ ...l })),
      payments: props.payments.map((p) => ({ ...p })),
      refunds: props.refunds.map((r) => ({ ...r })),
      returns: props.returns.map((r) => ({ ...r, items: r.items.map((i) => ({ ...i })) })),
      deliveryAddress: props.deliveryAddress ? { ...props.deliveryAddress } : null,
    });
  }

  get id(): string { return this.props.id; }
  get customerId(): string { return this.props.customerId; }
  get currency(): Currency { return this.props.currency; }
  get lines(): readonly OrderLine[] { return this.props.lines; }
  get status(): OrderStatus { return this.props.status; }
  get payments(): readonly OrderPayment[] { return this.props.payments; }
  get refunds(): readonly OrderRefund[] { return this.props.refunds; }
  get returns(): readonly OrderReturn[] { return this.props.returns; }
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }
  get paidAt(): Date | null { return this.props.paidAt; }
  get deliveredAt(): Date | null { return this.props.deliveredAt; }
  get cancelledAt(): Date | null { return this.props.cancelledAt; }
  get assemblyStartedAt(): Date | null { return this.props.assemblyStartedAt; }
  get isAssemblyStarted(): boolean { return this.props.assemblyStartedAt !== null; }
  get cancellationReason(): string | null { return this.props.cancellationReason; }
  get deliveryAddress(): DeliveryAddress | null { return this.props.deliveryAddress; }
  /** Регион заказа — регион адреса доставки. */
  get region(): Region | null { return this.props.deliveryAddress?.region ?? null; }

  /** Сумма позиций «цена × количество» до скидки. */
  get subtotalKopecks(): Kopecks {
    return this.props.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
  }

  get discount(): Discount | null { return this.props.discount; }
  get discountKopecks(): Kopecks { return this.props.discount?.amountKopecks ?? 0; }

  /** Сумма к оплате — после скидки. По ней проходят оплата, возврат и проверка минимальной суммы. */
  get totalKopecks(): Kopecks {
    return this.subtotalKopecks - this.discountKopecks;
  }

  /** Сумма успешных платежей. */
  get paidKopecks(): Kopecks {
    return this.props.payments.reduce((sum, p) => sum + p.amountKopecks, 0);
  }

  /** Сколько возвращено покупателю (при возвратах позиций и при отмене). */
  get refundedKopecks(): Kopecks {
    return this.props.refunds.reduce((sum, r) => sum + r.amountKopecks, 0);
  }

  /** Сколько возвращено по позициям (без отмены). */
  get returnedKopecks(): Kopecks {
    return this.props.returns.reduce((sum, r) => sum + r.amountKopecks, 0);
  }

  /** Сколько единиц товара уже возвращено. */
  returnedQuantity(productId: string): number {
    let quantity = 0;
    for (const ret of this.props.returns) {
      for (const item of ret.items) if (item.productId === productId) quantity += item.quantity;
    }
    return quantity;
  }

  /** Позиции, которые остались у покупателя (заказано минус возвращено). */
  get keptLines(): readonly { productId: string; quantity: number }[] {
    return this.props.lines
      .map((l) => ({ productId: l.productId, quantity: l.quantity - this.returnedQuantity(l.productId) }))
      .filter((l) => l.quantity > 0);
  }

  /** Сколько ещё можно вернуть по каждому платежу (в порядке оплаты). */
  get refundableBalances(): readonly { paymentId: string; refundableKopecks: Kopecks }[] {
    return this.props.payments.map((p) => ({
      paymentId: p.paymentId,
      refundableKopecks:
        p.amountKopecks - this.props.refunds.filter((r) => r.paymentId === p.paymentId).reduce((sum, r) => sum + r.amountKopecks, 0),
    }));
  }

  /** Сумма «цена × количество» возвращённых позиций — до скидки. */
  private returnedGrossKopecks(extra: readonly ReturnItem[] = []): Kopecks {
    return this.props.lines.reduce((sum, l) => {
      const added = extra.find((i) => i.productId === l.productId)?.quantity ?? 0;
      return sum + l.unitPriceKopecks * (this.returnedQuantity(l.productId) + added);
    }, 0);
  }

  /**
   * Рассчитывает возврат части позиций: проверяет позиции и количества, считает сумму с учётом скидки заказа
   * и распределяет её по платежам. Ничего не меняет.
   */
  planReturn(rawItems: readonly ReturnItem[]): ReturnPlan {
    if (this.props.status !== 'paid' && this.props.status !== 'delivered') {
      throw new OrderStatusConflictError(
        'order_not_returnable',
        `Items can be returned only from a paid or delivered order, not "${this.props.status}"`,
        this.props.status,
      );
    }
    const items = parseReturnItems(rawItems);
    for (const item of items) {
      const line = this.props.lines.find((l) => l.productId === item.productId);
      if (!line) {
        throw new ValidationError('return_item_not_in_order', `Product ${item.productId} is not in the order`, { productId: item.productId });
      }
      const returnable = line.quantity - this.returnedQuantity(item.productId);
      if (item.quantity > returnable) {
        throw new OrderReturnQuantityError(item.productId, item.quantity, returnable);
      }
    }
    const before = discountedValue(this.returnedGrossKopecks(), this.subtotalKopecks, this.discountKopecks);
    const after = discountedValue(this.returnedGrossKopecks(items), this.subtotalKopecks, this.discountKopecks);
    const amountKopecks = after - before;
    // Инвариант расчёта: все возвраты вместе не больше оплаченного.
    if (this.refundedKopecks + amountKopecks > this.paidKopecks) {
      throw new OrderStatusConflictError('return_exceeds_paid', 'Returns cannot exceed the paid amount', this.props.status);
    }
    return { items, amountKopecks, allocations: allocateRefund(amountKopecks, this.refundableBalances) };
  }

  /**
   * Фиксирует возврат позиций. Предъявленные возвраты денег должны в точности совпасть с распределением
   * суммы по платежам (planReturn).
   */
  recordReturn(input: { returnId: string; items: readonly ReturnItem[]; reason: string; refunds: readonly RefundReceipt[]; now: Date }): void {
    const reason = parseReturnReason(input.reason);
    const plan = this.planReturn(input.items);
    const expected = new Map(plan.allocations.map((a) => [a.paymentId, a.amountKopecks]));
    for (const refund of input.refunds) {
      if (expected.get(refund.paymentId) !== refund.amountKopecks || refund.currency !== this.props.currency) {
        throw new OrderStatusConflictError(
          'refund_mismatch',
          `Refund ${refund.amountKopecks} ${refund.currency} of payment ${refund.paymentId} does not match the return`,
          this.props.status,
        );
      }
      expected.delete(refund.paymentId);
    }
    if (expected.size > 0) {
      throw new OrderStatusConflictError('refund_required', 'Every part of the return must be refunded', this.props.status);
    }
    this.props.returns.push({ returnId: input.returnId, items: plan.items, amountKopecks: plan.amountKopecks, reason, createdAt: input.now });
    this.props.refunds.push(
      ...input.refunds.map((r) => ({ refundId: r.refundId, paymentId: r.paymentId, amountKopecks: r.amountKopecks, returnId: input.returnId })),
    );
    this.props.updatedAt = input.now;
  }

  /** Сколько ещё можно (и нужно) заплатить; больше — переплата. */
  get remainingKopecks(): Kopecks {
    return this.props.status === 'pending_payment' ? this.totalKopecks - this.paidKopecks : 0;
  }

  isOwnedBy(actor: Actor): boolean {
    return this.props.customerId === actor.userId;
  }

  /** Покупатель видит свои заказы; менеджер и администратор — заказы своего региона. */
  isVisibleTo(actor: Actor): boolean {
    return this.isOwnedBy(actor) || OrderAccessPolicy.canViewRegionOrder(actor, this.region);
  }

  /** Свой заказ отменяет владелец; заказ своего региона — менеджер и администратор. */
  canBeCancelledBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || OrderAccessPolicy.canCancelRegionOrder(actor, this.region);
  }

  /**
   * При отмене заказа покупателю возвращаются все успешные платежи — и для оплаченного, и для частично оплаченного;
   * то, что уже вернули при возврате позиций, повторно не возвращается.
   */
  get requiresRefundOnCancel(): boolean {
    return this.refundableBalances.some((b) => b.refundableKopecks > 0);
  }

  /** Отменить можно неоплаченный или оплаченный заказ, пока его сборка не началась. */
  assertCancellable(): void {
    if (this.props.status !== 'pending_payment' && this.props.status !== 'paid') {
      throw new OrderStatusConflictError('order_not_cancellable', `Order in status "${this.props.status}" cannot be cancelled`, this.props.status);
    }
    if (this.isAssemblyStarted) {
      throw new OrderStatusConflictError(
        'order_assembly_started',
        'Order cannot be cancelled after its assembly has started',
        this.props.status,
      );
    }
  }

  /**
   * Отмена заказа с причиной, которую указал отменяющий.
   * Каждый успешный платёж должен быть возвращён полностью (за вычетом уже возвращённого при возврате позиций)
   * и в валюте заказа — ровно одним возвратом.
   */
  cancel(input: { now: Date; reason: string; refunds?: readonly RefundReceipt[] }): void {
    const { now } = input;
    const refunds = input.refunds ?? [];
    const reason = parseCancellationReason(input.reason);
    this.assertCancellable();
    if (this.requiresRefundOnCancel && refunds.length === 0) {
      throw new OrderStatusConflictError('refund_required', 'Paid order can be cancelled only with a refund', this.props.status);
    }
    const unmatched = new Map(
      this.refundableBalances.filter((b) => b.refundableKopecks > 0).map((b) => [b.paymentId, b.refundableKopecks]),
    );
    for (const refund of refunds) {
      const refundable = unmatched.get(refund.paymentId);
      if (refundable === undefined || refund.currency !== this.props.currency || refund.amountKopecks !== refundable) {
        throw new OrderStatusConflictError(
          'refund_mismatch',
          `Refund ${refund.amountKopecks} ${refund.currency} of payment ${refund.paymentId} does not match the order payments`,
          this.props.status,
        );
      }
      unmatched.delete(refund.paymentId);
    }
    if (unmatched.size > 0) {
      throw new OrderStatusConflictError(
        'refund_required',
        `Payments ${[...unmatched.keys()].join(', ')} must be refunded before cancellation`,
        this.props.status,
      );
    }
    this.props.refunds.push(
      ...refunds.map((r) => ({ refundId: r.refundId, paymentId: r.paymentId, amountKopecks: r.amountKopecks, returnId: null })),
    );
    this.props.status = 'cancelled';
    this.props.cancellationReason = reason;
    this.props.cancelledAt = now;
    this.props.updatedAt = now;
  }

  /**
   * Зачитывает успешный платёж (часть оплаты). Переплата запрещена. Когда сумма платежей достигает
   * суммы заказа, заказ становится оплаченным.
   */
  recordPayment(paymentId: string, amountKopecks: Kopecks, now: Date): void {
    if (this.props.status !== 'pending_payment') {
      throw new OrderStatusConflictError('order_not_payable', `Order in status "${this.props.status}" cannot be paid`, this.props.status);
    }
    assertPositiveInt(amountKopecks, 'amountKopecks');
    if (this.props.payments.some((p) => p.paymentId === paymentId)) {
      throw new OrderStatusConflictError('payment_already_recorded', `Payment ${paymentId} is already recorded`, this.props.status);
    }
    if (amountKopecks > this.remainingKopecks) {
      throw new OrderOverpaymentError(this.props.id, amountKopecks, this.remainingKopecks);
    }
    this.props.payments.push({ paymentId, amountKopecks, paidAt: now });
    this.props.updatedAt = now;
    if (this.paidKopecks === this.totalKopecks) {
      this.props.status = 'paid';
      this.props.paidAt = now;
    }
  }

  /** Начинает сборку заказа — после этого его нельзя отменить. Можно для неоплаченного и оплаченного заказа. */
  startAssembly(now: Date): void {
    if (this.props.status !== 'pending_payment' && this.props.status !== 'paid') {
      throw new OrderStatusConflictError(
        'order_not_assemblable',
        `Order in status "${this.props.status}" cannot be assembled`,
        this.props.status,
      );
    }
    if (this.isAssemblyStarted) {
      throw new OrderStatusConflictError('assembly_already_started', 'Order assembly has already started', this.props.status);
    }
    this.props.assemblyStartedAt = now;
    this.props.updatedAt = now;
  }

  /** Доставить можно только оплаченный заказ; доставленный заказ, очевидно, собран. */
  markDelivered(now: Date): void {
    if (this.props.status !== 'paid') {
      throw new OrderStatusConflictError('order_not_deliverable', `Order in status "${this.props.status}" cannot be delivered`, this.props.status);
    }
    this.props.assemblyStartedAt ??= now;
    this.props.status = 'delivered';
    this.props.deliveredAt = now;
    this.props.updatedAt = now;
  }
}
