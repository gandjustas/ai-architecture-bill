import { ConflictError, ValidationError } from '../../shared/kernel/errors';
import { assertKopecks, assertNonBlank, assertPositiveInt } from '../../shared/kernel/guards';
import { Currency, formatMoney } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { DeliveryAddress, DeliveryAddressInput, createDeliveryAddress } from './DeliveryAddress';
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
  /**
   * Адрес доставки, указанный при оформлении. Его регион - регион заказа: заказ видят и им управляют
   * (отмена, сборка, доставка) только сотрудники этого региона, а также сам покупатель.
   */
  deliveryAddress: DeliveryAddress;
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
  /** Сумма успешных платежей по заказу (деньги, которые сейчас у нас). */
  paidKopecks: number;
  /** Сумма платежей, которые проводятся прямо сейчас (зарезервирована под оплату). */
  pendingKopecks: number;
  status: OrderStatus;
  createdAt: Date;
  /** Когда заказ оплачен полностью (сумма успешных платежей достигла суммы заказа). */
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

/** Платёж превышает неоплаченный остаток заказа: переплата запрещена. */
export class OrderOverpaymentError extends ConflictError {
  constructor(requested: number, remaining: number, currency: Currency) {
    super(
      `Payment of ${formatMoney(requested, currency)} exceeds the amount left to pay ${formatMoney(remaining, currency)}: overpayment is not allowed`,
      'ORDER_OVERPAYMENT',
    );
  }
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
 * Оплата по частям: заказ можно оплатить несколькими платежами (в том числе разными способами).
 * Заказ хранит сумму успешных платежей (paidKopecks) и сумму платежей «в пути» (pendingKopecks).
 * Платёж на сумму больше остатка (итог - оплачено - в пути) запрещён: переплаты быть не может.
 * Пока оплачена только часть, заказ в статусе PENDING_PAYMENT (или PAYMENT_IN_PROGRESS, пока идёт очередной платёж);
 * PAID он становится, когда paidKopecks достигает суммы заказа. Отмена заказа с успешными платежами - только через
 * возврат всех этих платежей (requestRefund); если после неудачного возврата часть денег уже вернулась, paidKopecks
 * уменьшается, а повторная отмена вернёт оставшиеся платежи.
 *
 * Отмена (с обязательной причиной) возможна, только пока сборка не началась (startAssembly):
 * как для неоплаченного заказа (cancel), так и для оплаченного полностью или частично (requestRefund).
 * После доставки отмена невозможна.
 */
export class Order {
  private constructor(private props: OrderProps) {}

  static place(input: {
    id: string;
    customerId: string;
    items: NewOrderItem[];
    /** Адрес доставки, который покупатель указал при оформлении (обязателен; из него берётся регион заказа). */
    deliveryAddress: DeliveryAddressInput;
    /** Промокод, который ввёл покупатель при оформлении (необязательно). */
    promoCode?: string | null;
    createdAt: Date;
  }): Order {
    const first = input.items[0];
    if (!first) throw new ValidationError('Order must contain at least one item');
    const deliveryAddress = createDeliveryAddress(input.deliveryAddress);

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
      deliveryAddress,
      currency,
      items,
      discountKopecks: price.discountKopecks,
      discountPercent: price.discountPercent,
      promoCode: price.promoCode,
      discountRule: price.discountRule,
      paidKopecks: 0,
      pendingKopecks: 0,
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
  get deliveryAddress(): DeliveryAddress {
    return this.props.deliveryAddress;
  }
  /** Регион заказа = регион адреса доставки. */
  get region(): Region {
    return this.props.deliveryAddress.region;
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

  /** Сумма успешных платежей. */
  get paidKopecks(): number {
    return this.props.paidKopecks;
  }
  /** Сумма платежей, которые проводятся прямо сейчас. */
  get pendingKopecks(): number {
    return this.props.pendingKopecks;
  }
  /** Сколько ещё осталось оплатить: итог - успешные платежи (без учёта платежей «в пути»). */
  get remainingKopecks(): number {
    return Math.max(0, this.totalKopecks - this.props.paidKopecks);
  }
  /** Сколько ещё можно взять новым платежом: итог - успешные платежи - платежи «в пути». */
  get payableKopecks(): number {
    return Math.max(0, this.totalKopecks - this.props.paidKopecks - this.props.pendingKopecks);
  }
  /** По заказу есть успешные платежи: отменить его можно только возвратом денег. */
  get hasPaidMoney(): boolean {
    return this.props.paidKopecks > 0;
  }
  /** Нужен ли возврат при отмене: заказ оплачен полностью или частично и ни один платёж не «в пути». */
  get requiresRefundOnCancel(): boolean {
    return this.props.status === 'PAID' || (this.props.status === 'PENDING_PAYMENT' && this.hasPaidMoney);
  }

  /**
   * Начало очередного платежа (части заказа): резервирует сумму под платёж и блокирует отмену, пока провайдер
   * не ответил. amountKopecks не задана - платится весь остаток. Возвращает сумму платежа.
   * Нельзя: заказ уже оплачен/отменён/доставлен; сумма <= 0; сумма больше остатка (переплата);
   * итог заказа (после скидки) меньше минимальной суммы. При отказе состояние не меняется, платёж не создаётся.
   */
  startPayment(amountKopecks?: number): number {
    if (this.props.status !== 'PENDING_PAYMENT' && this.props.status !== 'PAYMENT_IN_PROGRESS') {
      throw new InvalidOrderStateError(`Order cannot be paid in status ${this.props.status}`);
    }
    if (this.totalKopecks < this.minimumPayableKopecks) {
      throw new OrderBelowMinimumAmountError(this.totalKopecks, this.minimumPayableKopecks, this.props.currency);
    }
    const amount = amountKopecks ?? this.payableKopecks;
    if (amountKopecks !== undefined) assertPositiveInt(amount, 'amountKopecks');
    if (amount > this.payableKopecks || amount <= 0) {
      throw new OrderOverpaymentError(amount, this.payableKopecks, this.props.currency);
    }
    this.props = {
      ...this.props,
      status: 'PAYMENT_IN_PROGRESS',
      pendingKopecks: this.props.pendingKopecks + amount,
    };
    return amount;
  }

  /**
   * Платёж на amountKopecks прошёл. Заказ считается оплаченным, когда сумма успешных платежей
   * не меньше суммы заказа; иначе он ждёт следующего платежа.
   */
  completePayment(amountKopecks: number, at: Date): void {
    this.require('PAYMENT_IN_PROGRESS', 'complete payment');
    const pending = this.releasePending(amountKopecks);
    const paid = this.props.paidKopecks + amountKopecks;
    if (paid >= this.totalKopecks) {
      this.props = { ...this.props, status: 'PAID', paidKopecks: paid, pendingKopecks: pending, paidAt: at };
    } else {
      this.props = {
        ...this.props,
        status: pending > 0 ? 'PAYMENT_IN_PROGRESS' : 'PENDING_PAYMENT',
        paidKopecks: paid,
        pendingKopecks: pending,
      };
    }
  }

  /** Платёж на amountKopecks отклонён: резерв снимается, заказ ждёт оплаты остатка. */
  failPayment(amountKopecks: number): void {
    this.require('PAYMENT_IN_PROGRESS', 'fail payment');
    const pending = this.releasePending(amountKopecks);
    this.props = { ...this.props, status: pending > 0 ? 'PAYMENT_IN_PROGRESS' : 'PENDING_PAYMENT', pendingKopecks: pending };
  }

  private releasePending(amountKopecks: number): number {
    const pending = this.props.pendingKopecks - amountKopecks;
    if (pending < 0) throw new InvalidOrderStateError('The payment amount exceeds the amount reserved for payments in progress');
    return pending;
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
        if (this.hasPaidMoney) throw new InvalidOrderStateError('A partially paid order must be cancelled with a refund');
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
   * Начало отмены оплаченного (полностью или частично) заказа: все успешные платежи должны быть возвращены,
   * только потом заказ считается отменённым. Нельзя, если сборка уже началась или платёж ещё проводится.
   * Причина запоминается и уходит в возврат и уведомление.
   */
  requestRefund(reason: string): void {
    if (!this.requiresRefundOnCancel) {
      throw new InvalidOrderStateError(`Cannot request a refund: order is in status ${this.props.status} with nothing paid`);
    }
    this.assertAssemblyNotStarted();
    this.props = { ...this.props, status: 'REFUND_IN_PROGRESS', cancellationReason: normalizeReason(reason) };
  }

  /** Все платежи возвращены: заказ отменён, денег по нему больше нет. */
  completeRefundCancellation(at: Date): void {
    this.require('REFUND_IN_PROGRESS', 'complete the refund');
    this.props = { ...this.props, status: 'CANCELLED', paidKopecks: 0, cancelledAt: at };
  }

  /**
   * Возврат не удался (хотя бы один платёж не возвращён): заказ не отменяется. refundedKopecks - сколько денег
   * при этом уже успели вернуть; они вычитаются из оплаченной суммы, поэтому заказ возвращается в PAID
   * (если оплачен полностью) или в PENDING_PAYMENT (если оплачен частично). Повторная отмена вернёт остальное.
   */
  rejectRefund(refundedKopecks = 0): void {
    this.require('REFUND_IN_PROGRESS', 'reject the refund');
    const paid = this.props.paidKopecks - refundedKopecks;
    if (paid < 0) throw new InvalidOrderStateError('Refunded amount exceeds the paid amount');
    this.props = {
      ...this.props,
      status: paid >= this.totalKopecks ? 'PAID' : 'PENDING_PAYMENT',
      paidKopecks: paid,
      paidAt: paid >= this.totalKopecks ? this.props.paidAt : null,
      cancellationReason: null,
    };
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
