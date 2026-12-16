import type { Actor } from '../../shared/domain/Actor';
import { OrderAccessPolicy } from './accessPolicy';
import { ValidationError } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, type Currency, type Kopecks } from '../../shared/domain/money';
import { commonCurrency } from './currency';
import { OrderStatusConflictError } from './errors';
import { calculateDiscount, parsePromoCode, type Discount } from './pricing';

/**
 * pending_payment → paid → delivered
 *        ↓            ↓
 *    cancelled    cancelled (с возвратом денег)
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
  paymentId: string | null;
  refundId: string | null;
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
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(input: {
    id: string;
    customerId: string;
    lines: readonly PricedLine[];
    /** Промокод, который покупатель ввёл при оформлении. */
    promoCode?: string | null;
    now: Date;
  }): Order {
    const promoCode = parsePromoCode(input.promoCode);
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
      paymentId: null,
      refundId: null,
      createdAt: input.now,
      updatedAt: input.now,
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
      assemblyStartedAt: null,
      cancellationReason: null,
      discount: calculateDiscount(subtotalKopecks, currency, promoCode),
    });
    assertKopecks(order.totalKopecks, 'totalKopecks');
    return order;
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: props.lines.map((l) => ({ ...l })) });
  }

  get id(): string { return this.props.id; }
  get customerId(): string { return this.props.customerId; }
  get currency(): Currency { return this.props.currency; }
  get lines(): readonly OrderLine[] { return this.props.lines; }
  get status(): OrderStatus { return this.props.status; }
  get paymentId(): string | null { return this.props.paymentId; }
  get refundId(): string | null { return this.props.refundId; }
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }
  get paidAt(): Date | null { return this.props.paidAt; }
  get deliveredAt(): Date | null { return this.props.deliveredAt; }
  get cancelledAt(): Date | null { return this.props.cancelledAt; }
  get assemblyStartedAt(): Date | null { return this.props.assemblyStartedAt; }
  get isAssemblyStarted(): boolean { return this.props.assemblyStartedAt !== null; }
  get cancellationReason(): string | null { return this.props.cancellationReason; }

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

  isOwnedBy(actor: Actor): boolean {
    return this.props.customerId === actor.userId;
  }

  /** Покупатель видит только свои заказы; менеджер и администратор — все. */
  isVisibleTo(actor: Actor): boolean {
    return this.isOwnedBy(actor) || OrderAccessPolicy.canViewAllOrders(actor);
  }

  /** Свой заказ отменяет владелец, любой — администратор. */
  canBeCancelledBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || OrderAccessPolicy.canCancelAnyOrder(actor);
  }

  /** При отмене оплаченного заказа покупателю нужно вернуть деньги. */
  get requiresRefundOnCancel(): boolean {
    return this.props.status === 'paid';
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
   * Для оплаченного заказа обязателен проведённый возврат денег.
   */
  cancel(input: { now: Date; reason: string; refund?: { refundId: string; amountKopecks: Kopecks; currency: Currency } }): void {
    const { now, refund } = input;
    const reason = parseCancellationReason(input.reason);
    this.assertCancellable();
    if (this.requiresRefundOnCancel) {
      if (!refund) {
        throw new OrderStatusConflictError('refund_required', 'Paid order can be cancelled only with a refund', this.props.status);
      }
      // Возврат должен покрыть заказ полностью и в валюте заказа.
      if (refund.currency !== this.props.currency || refund.amountKopecks !== this.totalKopecks) {
        throw new OrderStatusConflictError(
          'refund_mismatch',
          `Refund ${refund.amountKopecks} ${refund.currency} does not match order total ${this.totalKopecks} ${this.props.currency}`,
          this.props.status,
        );
      }
      this.props.refundId = refund.refundId;
    }
    this.props.status = 'cancelled';
    this.props.cancellationReason = reason;
    this.props.cancelledAt = now;
    this.props.updatedAt = now;
  }

  markPaid(paymentId: string, now: Date): void {
    if (this.props.status !== 'pending_payment') {
      throw new OrderStatusConflictError('order_not_payable', `Order in status "${this.props.status}" cannot be paid`, this.props.status);
    }
    this.props.status = 'paid';
    this.props.paymentId = paymentId;
    this.props.paidAt = now;
    this.props.updatedAt = now;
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
