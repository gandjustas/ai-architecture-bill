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

/** Позиция, возвращаемая покупателем: товар и сколько штук. */
export interface ReturnedItem {
  readonly productId: string;
  readonly quantity: number;
}

export type ItemRefundStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

/**
 * Возврат денег за часть позиций заказа без его отмены. По одному заказу их может быть несколько.
 * Возврат создаётся в PENDING (деньги возвращает контекст payments), затем становится SUCCEEDED
 * (позиции считаются возвращёнными, остатки вернулись на склад) или FAILED (позиции остались за покупателем).
 */
export interface ItemRefund {
  readonly id: string;
  readonly items: readonly ReturnedItem[];
  /** Стоимость возвращаемых позиций с учётом скидки заказа. */
  readonly amountKopecks: number;
  /** Часть суммы, которая уже была возвращена покупателю прежними неудачными попытками и зачтена здесь. */
  readonly creditKopecks: number;
  readonly reason: string;
  readonly status: ItemRefundStatus;
  /** Сколько денег реально возвращено по этому возврату (заполняется при завершении). */
  readonly refundedKopecks: number;
  readonly failureReason: string | null;
  /** Кто оформил возврат (менеджер / администратор). */
  readonly requestedBy: string;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
}

/** Сколько нужно перечислить покупателю по возврату (с учётом зачтённого ранее). */
export function payoutOf(refund: ItemRefund): number {
  return refund.amountKopecks - refund.creditKopecks;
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
  /**
   * Сколько денег всего возвращено покупателю (возвраты за позиции и возвраты при отмене). paidKopecks не уменьшается:
   * деньги, которые сейчас у нас, - это paidKopecks - refundedKopecks.
   */
  refundedKopecks: number;
  /**
   * Деньги, возвращённые неудавшимися возвратами за позиции (часть платежей успела вернуться): они зачитываются
   * в следующий возврат, чтобы покупатель не получил лишнего.
   */
  itemRefundCreditKopecks: number;
  /** История возвратов за позиции (по одному заказу их может быть несколько). */
  itemRefunds: readonly ItemRefund[];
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

/** Возврат превышает деньги, которые у нас есть по заказу (оплачено минус уже возвращено). */
export class OrderRefundExceedsPaidError extends ConflictError {
  constructor(requested: number, held: number, currency: Currency) {
    super(
      `Refund of ${formatMoney(requested, currency)} exceeds the money held for the order ${formatMoney(held, currency)}: refunds cannot exceed the amount paid`,
      'REFUND_EXCEEDS_PAID',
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
 * Возврат за часть позиций (requestItemRefund) статус заказа не меняет: заказ остаётся PAID/DELIVERED, возвраты копятся
 * в itemRefunds, а деньги у нас = paidKopecks - refundedKopecks. Сумма всех возвратов не может превысить оплаченное.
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
      refundedKopecks: 0,
      itemRefundCreditKopecks: 0,
      itemRefunds: [],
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
  /** Сколько денег возвращено покупателю (возвраты за позиции и при отмене). */
  get refundedKopecks(): number {
    return this.props.refundedKopecks;
  }
  /** Зачёт за деньги, уже возвращённые неудавшимися возвратами за позиции (вычитается из следующего возврата). */
  get itemRefundCreditKopecks(): number {
    return this.props.itemRefundCreditKopecks;
  }
  /** Деньги покупателя, которые сейчас у нас: оплачено минус возвращено. Больше этой суммы вернуть нельзя. */
  get heldKopecks(): number {
    return this.props.paidKopecks - this.props.refundedKopecks;
  }
  /** У нас есть деньги по заказу: отменить его можно только возвратом. */
  get hasPaidMoney(): boolean {
    return this.heldKopecks > 0;
  }
  /** Нужен ли возврат при отмене: у нас есть деньги по заказу, оплаченного полностью или частично. */
  get requiresRefundOnCancel(): boolean {
    return this.hasPaidMoney && (this.props.status === 'PAID' || this.props.status === 'PENDING_PAYMENT');
  }

  /** История возвратов за позиции. */
  get itemRefunds(): readonly ItemRefund[] {
    return this.props.itemRefunds;
  }
  /** Идёт возврат за позиции (деньги возвращает payments): параллельно ничего возвращать и отменять нельзя. */
  get hasItemRefundInProgress(): boolean {
    return this.props.itemRefunds.some((r) => r.status === 'PENDING');
  }
  /** Сколько штук товара уже возвращено (успешными возвратами за позиции). */
  returnedQuantity(productId: string): number {
    return this.props.itemRefunds
      .filter((r) => r.status === 'SUCCEEDED')
      .flatMap((r) => r.items)
      .filter((i) => i.productId === productId)
      .reduce((sum, i) => sum + i.quantity, 0);
  }
  /** Позиции, которые остались у покупателя (не возвращены): их нужно вернуть на склад при отмене заказа. */
  unreturnedItems(): ReturnedItem[] {
    return this.props.items
      .map((i) => ({ productId: i.productId, quantity: i.quantity - this.returnedQuantity(i.productId) }))
      .filter((i) => i.quantity > 0);
  }

  /**
   * Стоимость возвращённых позиций с учётом скидки заказа: доля скидки распределяется пропорционально.
   * Считается нарастающим итогом: D(g) = floor(g x итог / сумма позиций), где g - стоимость возвращённых позиций
   * до скидки. Возврат за новую порцию позиций = D(после) - D(до), поэтому сумма всех возвратов никогда не превысит
   * итог заказа, а при возврате всех позиций совпадёт с ним копейка в копейку - независимо от порядка возвратов.
   */
  private discountedValue(grossKopecks: number): number {
    const subtotal = this.subtotalKopecks;
    if (subtotal === 0) return 0;
    return Number((BigInt(grossKopecks) * BigInt(this.totalKopecks)) / BigInt(subtotal));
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
        // Оплаченный заказ отменяется возвратом. Исключение: деньги уже целиком возвращены возвратами за позиции
        if (this.hasPaidMoney) throw new InvalidOrderStateError('A paid order must be cancelled with a refund');
        if (this.hasItemRefundInProgress) throw new InvalidOrderStateError('A refund for items is in progress');
        this.assertAssemblyNotStarted();
        this.props = { ...this.props, status: 'CANCELLED', cancelledAt: at, cancellationReason: normalizeReason(reason) };
        return;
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
    if (this.hasItemRefundInProgress) throw new InvalidOrderStateError('A refund for items is in progress');
    this.assertAssemblyNotStarted();
    this.props = { ...this.props, status: 'REFUND_IN_PROGRESS', cancellationReason: normalizeReason(reason) };
  }

  /** Все платежи возвращены (refundedKopecks - сколько вернули при отмене): заказ отменён, денег по нему больше нет. */
  completeRefundCancellation(at: Date, refundedKopecks = 0): void {
    this.require('REFUND_IN_PROGRESS', 'complete the refund');
    this.props = {
      ...this.props,
      status: 'CANCELLED',
      refundedKopecks: this.addRefunded(refundedKopecks),
      cancelledAt: at,
    };
  }

  private addRefunded(amountKopecks: number): number {
    const refunded = this.props.refundedKopecks + amountKopecks;
    if (refunded > this.props.paidKopecks) throw new InvalidOrderStateError('Refunds cannot exceed the amount paid');
    return refunded;
  }

  /**
   * Возврат при отмене не удался (хотя бы один платёж не возвращён): заказ не отменяется. refundedKopecks - сколько
   * денег при этом уже успели вернуть: они учитываются в refundedKopecks заказа (деньги у нас = оплачено - возвращено).
   * Заказ возвращается в PAID (оплачен полностью) или в PENDING_PAYMENT (оплачен частично). Повторная отмена вернёт остальное.
   */
  rejectRefund(refundedKopecks = 0): void {
    this.require('REFUND_IN_PROGRESS', 'reject the refund');
    this.props = {
      ...this.props,
      status: this.props.paidKopecks >= this.totalKopecks ? 'PAID' : 'PENDING_PAYMENT',
      refundedKopecks: this.addRefunded(refundedKopecks),
      cancellationReason: null,
    };
  }

  // ----- возврат денег за часть позиций (заказ не отменяется) -----

  /**
   * Начало возврата за часть позиций. Нужно: заказ оплачен полностью (PAID) или доставлен (DELIVERED), другого возврата
   * за позиции сейчас нет, позиции есть в заказе и не возвращены ранее. Сумма считается по возвращаемым позициям с учётом
   * скидки заказа (см. discountedValue); за уже возвращённое по неудачным попыткам она уменьшается (creditKopecks).
   * Деньги, которые мы вернём, в сумме с прежними возвратами не могут превысить оплаченное.
   * Заказ не меняет статус; пока возврат идёт, отмена и другой возврат невозможны. Возвращает созданный возврат (PENDING).
   */
  requestItemRefund(input: {
    id: string;
    items: readonly ReturnedItem[];
    reason: string;
    requestedBy: string;
    at: Date;
  }): ItemRefund {
    if (this.props.status !== 'PAID' && this.props.status !== 'DELIVERED') {
      throw new InvalidOrderStateError(
        `A refund for items is possible only for a fully paid or delivered order (current status ${this.props.status})`,
      );
    }
    if (this.hasItemRefundInProgress) throw new InvalidOrderStateError('Another refund for items is already in progress');
    const reason = normalizeReason(input.reason);
    if (input.items.length === 0) throw new ValidationError('items must contain at least one item');

    // Одинаковые товары в запросе складываются; проверяем, что столько штук ещё не возвращено
    const requested = new Map<string, number>();
    for (const item of input.items) {
      assertPositiveInt(item.quantity, 'quantity');
      requested.set(item.productId, (requested.get(item.productId) ?? 0) + item.quantity);
    }
    const mergedItems: ReturnedItem[] = [...requested].map(([productId, quantity]) => ({ productId, quantity }));
    let grossBefore = 0;
    let grossRequested = 0;
    for (const line of this.props.items) {
      const returned = this.returnedQuantity(line.productId);
      grossBefore += line.unitPriceKopecks * returned;
      const quantity = requested.get(line.productId) ?? 0;
      if (quantity > line.quantity - returned) {
        throw new ConflictError(
          `Cannot refund ${quantity} x "${line.productName}": only ${line.quantity - returned} left that were not returned`,
          'REFUND_ITEMS_EXCEEDED',
        );
      }
      grossRequested += line.unitPriceKopecks * quantity;
      requested.delete(line.productId);
    }
    if (requested.size > 0) throw new ValidationError('The order does not contain the requested items');

    const amount = this.discountedValue(grossBefore + grossRequested) - this.discountedValue(grossBefore);
    const credit = Math.min(this.props.itemRefundCreditKopecks, amount);
    const payout = amount - credit;
    if (payout > this.heldKopecks) throw new OrderRefundExceedsPaidError(payout, this.heldKopecks, this.props.currency);

    const refund: ItemRefund = {
      id: input.id,
      items: mergedItems,
      amountKopecks: amount,
      creditKopecks: credit,
      reason,
      status: 'PENDING',
      refundedKopecks: 0,
      failureReason: null,
      requestedBy: input.requestedBy,
      createdAt: input.at,
      completedAt: null,
    };
    this.props = {
      ...this.props,
      itemRefunds: [...this.props.itemRefunds, refund],
      itemRefundCreditKopecks: this.props.itemRefundCreditKopecks - credit,
    };
    return refund;
  }

  /** Возврат за позиции завершён: refundedKopecks - сколько денег реально вернули. Позиции считаются возвращёнными. */
  completeItemRefund(id: string, refundedKopecks: number, at: Date): ItemRefund {
    const refund = this.pendingItemRefund(id);
    const done: ItemRefund = { ...refund, status: 'SUCCEEDED', refundedKopecks, completedAt: at };
    this.props = {
      ...this.props,
      refundedKopecks: this.addRefunded(refundedKopecks),
      itemRefunds: this.replaceItemRefund(done),
    };
    return done;
  }

  /**
   * Возврат за позиции не удался: позиции остаются за покупателем. refundedKopecks - сколько денег всё же успели вернуть
   * (часть платежей): они копятся как зачёт и вычтутся из следующего возврата, чтобы покупатель не получил лишнего.
   */
  failItemRefund(id: string, reason: string, refundedKopecks: number, at: Date): ItemRefund {
    const refund = this.pendingItemRefund(id);
    const failed: ItemRefund = { ...refund, status: 'FAILED', refundedKopecks, failureReason: reason, completedAt: at };
    this.props = {
      ...this.props,
      refundedKopecks: this.addRefunded(refundedKopecks),
      itemRefundCreditKopecks: this.props.itemRefundCreditKopecks + refund.creditKopecks + refundedKopecks,
      itemRefunds: this.replaceItemRefund(failed),
    };
    return failed;
  }

  private pendingItemRefund(id: string): ItemRefund {
    const refund = this.props.itemRefunds.find((r) => r.id === id);
    if (!refund) throw new InvalidOrderStateError('Refund for items not found');
    if (refund.status !== 'PENDING') throw new InvalidOrderStateError(`Refund for items is already ${refund.status}`);
    return refund;
  }

  private replaceItemRefund(updated: ItemRefund): ItemRefund[] {
    return this.props.itemRefunds.map((r) => (r.id === updated.id ? updated : r));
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
