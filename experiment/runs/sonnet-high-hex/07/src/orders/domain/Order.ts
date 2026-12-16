import { ConflictError, ValidationError } from '../../shared/kernel/errors';
import { assertKopecks, assertNonBlank, assertPositiveInt } from '../../shared/kernel/guards';
import { Currency, formatMoney } from '../../shared/kernel/money';
import { minimumPayableAmount } from './paymentRules';
import { DiscountRule, calculatePrice } from './pricing';

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAYMENT_IN_PROGRESS'
  | 'PAID'
  | 'REFUND_IN_PROGRESS'
  | 'DELIVERED'
  | 'CANCELLED';

export interface OrderItem {
  readonly productId: string;
  readonly productName: string;
  /** Цена за единицу в копейках на момент оформления заказа. */
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

/** Позиция при оформлении: валюта берётся из каталога и проверяется на единство. */
export interface NewOrderItem extends OrderItem {
  readonly currency: Currency;
}

export interface OrderProps {
  id: string;
  customerId: string;
  /** Валюта заказа: в ней выражены цены позиций, сумма, платёж и возврат. */
  currency: Currency;
  items: readonly OrderItem[];
  /**
   * Скидка, зафиксированная при оформлении (снимок: пересчёту не подлежит, чтобы платёж и возврат
   * всегда шли на одну и ту же сумму). Итог к оплате = сумма позиций - discountKopecks.
   */
  discountKopecks: number;
  discountPercent: number;
  promoCode: string | null;
  discountRule: DiscountRule | null;
  status: OrderStatus;
  createdAt: Date;
  paidAt: Date | null;
  /** Признак «сборка начата»: после него заказ отменить нельзя. */
  assemblyStartedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  /** Причина отмены, которую указал отменяющий. */
  cancellationReason: string | null;
}

export class InvalidOrderStateError extends ConflictError {
  constructor(message: string) {
    super(message, 'INVALID_ORDER_STATE');
  }
}

/** Сборка заказа уже началась - отмена невозможна. */
export class OrderAssemblyStartedError extends ConflictError {
  constructor() {
    super('Assembly of the order has already started, it can no longer be cancelled', 'ORDER_ASSEMBLY_STARTED');
  }
}

export const MAX_REASON_LENGTH = 500;

/** Причина отмены обязательна. */
export function normalizeReason(reason: string): string {
  return assertNonBlank(reason, 'reason', MAX_REASON_LENGTH);
}

/** Сумма заказа меньше минимальной суммы, которую можно оплатить (см. paymentRules.ts). */
export class OrderBelowMinimumAmountError extends ConflictError {
  constructor(total: number, minimum: number, currency: Currency) {
    super(
      `The order total ${formatMoney(total, currency)} is below the minimum payable amount ${formatMoney(minimum, currency)}`,
      'ORDER_BELOW_MINIMUM_AMOUNT',
    );
  }
}

/**
 * Жизненный цикл:
 *
 *   PENDING_PAYMENT --startPayment--> PAYMENT_IN_PROGRESS --completePayment--> PAID --markDelivered--> DELIVERED
 *        |    ^                              |                                   |
 *        |    +-------- failPayment ---------+                                   +--requestRefund--> REFUND_IN_PROGRESS
 *        |                                                                      ^                         |
 *      cancel                                                                   +------ rejectRefund -----+
 *        v                                                                                                |
 *    CANCELLED <------------------------------- completeRefundCancellation -------------------------------+
 *
 * Отмена (с обязательной причиной) возможна, только пока сборка не началась (startAssembly):
 * как для неоплаченного заказа (cancel), так и для оплаченного (requestRefund). После доставки отмена невозможна.
 */
export class Order {
  private constructor(private props: OrderProps) {}

  static place(input: {
    id: string;
    customerId: string;
    items: NewOrderItem[];
    /** Промокод, который ввёл покупатель при оформлении (необязательно). */
    promoCode?: string | null;
    createdAt: Date;
  }): Order {
    const first = input.items[0];
    if (!first) throw new ValidationError('Order must contain at least one item');

    const currency = first.currency;
    for (const item of input.items) {
      assertPositiveInt(item.quantity, 'quantity');
      assertKopecks(item.unitPriceKopecks, 'unitPriceKopecks');
      if (item.currency !== currency) {
        throw new ConflictError(
          `An order cannot mix currencies: "${first.productName}" is priced in ${currency}, "${item.productName}" in ${item.currency}`,
          'CURRENCY_MISMATCH',
        );
      }
    }
    const items = input.items.map(({ productId, productName, unitPriceKopecks, quantity }) => ({
      productId,
      productName,
      unitPriceKopecks,
      quantity,
    }));
    const subtotal = items.reduce((sum, i) => sum + i.unitPriceKopecks * i.quantity, 0);
    assertKopecks(subtotal, 'order subtotal');
    const price = calculatePrice({ subtotalKopecks: subtotal, currency, promoCode: input.promoCode });

    const order = new Order({
      id: input.id,
      customerId: input.customerId,
      currency,
      items,
      discountKopecks: price.discountKopecks,
      discountPercent: price.discountPercent,
      promoCode: price.promoCode,
      discountRule: price.discountRule,
      status: 'PENDING_PAYMENT',
      createdAt: input.createdAt,
      paidAt: null,
      assemblyStartedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      cancellationReason: null,
    });
    assertKopecks(order.totalKopecks, 'order total');
    return order;
  }

  static restore(props: OrderProps): Order {
    return new Order(props);
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get items(): readonly OrderItem[] {
    return this.props.items;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get paidAt(): Date | null {
    return this.props.paidAt;
  }
  get deliveredAt(): Date | null {
    return this.props.deliveredAt;
  }
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
  }
  /** Когда началась сборка; null - сборка не начиналась. */
  get assemblyStartedAt(): Date | null {
    return this.props.assemblyStartedAt;
  }
  /** Причина отмены (есть у отменённого заказа и пока идёт возврат). */
  get cancellationReason(): string | null {
    return this.props.cancellationReason;
  }

  /** Сумма позиций (цена x количество) до скидки. */
  get subtotalKopecks(): number {
    return this.props.items.reduce((sum, i) => sum + i.unitPriceKopecks * i.quantity, 0);
  }
  get discountKopecks(): number {
    return this.props.discountKopecks;
  }
  get discountPercent(): number {
    return this.props.discountPercent;
  }
  get promoCode(): string | null {
    return this.props.promoCode;
  }
  get discountRule(): DiscountRule | null {
    return this.props.discountRule;
  }

  /**
   * Итог к оплате: сумма после скидки. Именно эту сумму используют оплата, возврат
   * и правило минимальной суммы.
   */
  get totalKopecks(): number {
    return this.subtotalKopecks - this.props.discountKopecks;
  }

  /** Минимальная сумма, начиная с которой заказ можно оплатить (в валюте заказа). */
  get minimumPayableKopecks(): number {
    return minimumPayableAmount(this.props.currency);
  }

  /**
   * Начало оплаты: блокирует отмену, пока платёжный провайдер не ответил.
   * Заказ, итог которого (после скидки) меньше минимальной суммы, оплатить нельзя:
   * состояние не меняется, платёж не создаётся.
   */
  startPayment(): void {
    if (this.props.status !== 'PENDING_PAYMENT') {
      throw new InvalidOrderStateError(`Order cannot be paid in status ${this.props.status}`);
    }
    if (this.totalKopecks < this.minimumPayableKopecks) {
      throw new OrderBelowMinimumAmountError(this.totalKopecks, this.minimumPayableKopecks, this.props.currency);
    }
    this.props = { ...this.props, status: 'PAYMENT_IN_PROGRESS' };
  }

  completePayment(at: Date): void {
    this.require('PAYMENT_IN_PROGRESS', 'complete payment');
    this.props = { ...this.props, status: 'PAID', paidAt: at };
  }

  /** Платёж отклонён: заказ снова ждёт оплаты. */
  failPayment(): void {
    this.require('PAYMENT_IN_PROGRESS', 'fail payment');
    this.props = { ...this.props, status: 'PENDING_PAYMENT' };
  }

  /** Отметка о доставке (выставляет администратор). Только для оплаченного заказа. */
  markDelivered(at: Date): void {
    if (this.props.status !== 'PAID') {
      throw new InvalidOrderStateError(`Only a paid order can be marked as delivered (current status ${this.props.status})`);
    }
    this.props = { ...this.props, status: 'DELIVERED', deliveredAt: at };
  }

  /**
   * Начало сборки (выставляет менеджер или администратор). С этого момента заказ отменить нельзя -
   * ни оплаченный, ни неоплаченный. Возможно для заказа, ожидающего оплаты, или оплаченного.
   */
  startAssembly(at: Date): void {
    if (this.props.assemblyStartedAt) throw new InvalidOrderStateError('Assembly has already started');
    if (this.props.status !== 'PENDING_PAYMENT' && this.props.status !== 'PAID') {
      throw new InvalidOrderStateError(`Assembly cannot be started in status ${this.props.status}`);
    }
    this.props = { ...this.props, assemblyStartedAt: at };
  }

  /**
   * Отмена ещё не оплаченного заказа (причину указывает тот, кто отменяет).
   * Оплаченный заказ отменяется через возврат: requestRefund().
   */
  cancel(at: Date, reason: string): void {
    switch (this.props.status) {
      case 'PENDING_PAYMENT':
        this.assertAssemblyNotStarted();
        this.props = { ...this.props, status: 'CANCELLED', cancelledAt: at, cancellationReason: normalizeReason(reason) };
        return;
      case 'PAYMENT_IN_PROGRESS':
        throw new InvalidOrderStateError('Payment is in progress, the order cannot be cancelled now');
      case 'REFUND_IN_PROGRESS':
        throw new InvalidOrderStateError('Refund is already in progress');
      case 'DELIVERED':
        throw new InvalidOrderStateError('A delivered order cannot be cancelled');
      case 'CANCELLED':
        throw new InvalidOrderStateError('Order is already cancelled');
      case 'PAID':
        throw new InvalidOrderStateError('A paid order must be cancelled with a refund');
    }
  }

  /**
   * Начало отмены оплаченного заказа: деньги должны быть возвращены, только потом заказ считается отменённым.
   * Нельзя, если сборка уже началась. Причина запоминается и уходит в возврат и уведомление.
   */
  requestRefund(reason: string): void {
    this.require('PAID', 'request a refund');
    this.assertAssemblyNotStarted();
    this.props = { ...this.props, status: 'REFUND_IN_PROGRESS', cancellationReason: normalizeReason(reason) };
  }

  /** Возврат выполнен: заказ отменён. */
  completeRefundCancellation(at: Date): void {
    this.require('REFUND_IN_PROGRESS', 'complete the refund');
    this.props = { ...this.props, status: 'CANCELLED', cancelledAt: at };
  }

  /** Возврат отклонён провайдером: заказ остаётся оплаченным. */
  rejectRefund(): void {
    this.require('REFUND_IN_PROGRESS', 'reject the refund');
    this.props = { ...this.props, status: 'PAID', cancellationReason: null };
  }

  private assertAssemblyNotStarted(): void {
    if (this.props.assemblyStartedAt) throw new OrderAssemblyStartedError();
  }

  private require(status: OrderStatus, action: string): void {
    if (this.props.status !== status) {
      throw new InvalidOrderStateError(`Cannot ${action}: order is in status ${this.props.status}`);
    }
  }
}
