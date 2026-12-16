import { Actor, canInRegion, Permission } from '../../shared/domain/actor';
import { Region } from '../../shared/domain/region';
import { DeliveryAddress } from './deliveryAddress';
import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { singleCurrencyOf } from './currencyPolicy';
import { calculateDiscount, Discount } from './discountPolicy';

/**
 * PENDING_PAYMENT → PAID → DELIVERED
 *        ↓            ↓
 *    CANCELLED    CANCELLED (с возвратом денег)
 *
 * Оплата частями: заказ принимает несколько успешных платежей (любыми способами);
 * PAID — когда их сумма достигла суммы заказа. Переплата запрещена. Частично
 * оплаченный заказ остаётся PENDING_PAYMENT; при его отмене возвращаются все платежи.
 *
 * Сборка — отдельный признак (assemblyStartedAt), а не статус: её можно начать
 * и до оплаты. После начала сборки заказ отменить нельзя — ни оплаченный, ни нет;
 * доставить можно только оплаченный заказ, сборка которого начата.
 */
export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'DELIVERED' | 'CANCELLED';

export const CANCELLATION_REASON_MAX_LENGTH = 500;

/** Причина отмены: обязательна, её указывает тот, кто отменяет заказ. */
export function normalizeCancellationReason(reason: unknown): string {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length === 0) {
    throw new ValidationError('Укажите причину отмены заказа', 'CANCELLATION_REASON_REQUIRED');
  }
  if (text.length > CANCELLATION_REASON_MAX_LENGTH) {
    throw new ValidationError(
      `Причина отмены не длиннее ${CANCELLATION_REASON_MAX_LENGTH} символов`,
      'CANCELLATION_REASON_TOO_LONG',
    );
  }
  return text;
}

export interface CancellationOutcome {
  /** Какие платежи вернуть покупателю — все успешные; пусто — заказ не оплачивался. */
  refunds: { paymentId: string; amount: Money }[];
}

/** Успешный платёж, засчитанный в оплату заказа. */
export interface ReceivedPayment {
  readonly paymentId: string;
  readonly amount: Money;
  readonly receivedAt: Date;
}

export class OverpaymentError extends ConflictError {
  constructor(outstanding: Money) {
    super(
      `Сумма платежа больше остатка к оплате (${outstanding.amountMinor} ${outstanding.currency} в минимальных единицах)`,
      'ORDER_OVERPAYMENT',
    );
  }
}

export interface OrderLine {
  readonly productId: string;
  readonly productName: string;
  readonly unitPrice: Money;
  readonly quantity: number;
}

export interface OrderProps {
  id: string;
  customerId: string;
  currency: Currency;
  lines: readonly OrderLine[];
  /** Скидка, зафиксированная при оформлении; null — без скидки. */
  discount: Discount | null;
  /** Адрес доставки, указанный покупателем при оформлении. */
  deliveryAddress: DeliveryAddress;
  status: OrderStatus;
  /** Засчитанные успешные платежи в порядке поступления. */
  payments: readonly ReceivedPayment[];
  createdAt: Date;
  paidAt: Date | null;
  /** Когда началась сборка; null — сборка не начата. */
  assemblyStartedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
}

export function lineTotal(line: OrderLine): Money {
  return line.unitPrice.multiply(line.quantity);
}

function subtotalOf(lines: readonly OrderLine[], currency: Currency): Money {
  return lines.reduce((sum, line) => sum.add(lineTotal(line)), Money.zero(currency));
}

/** Агрегат «Заказ». Цены позиций фиксируются в момент оформления. */
export class Order {
  private constructor(private props: OrderProps) {}

  static place(input: {
    id: string;
    customerId: string;
    lines: readonly OrderLine[];
    deliveryAddress: DeliveryAddress;
    promoCode?: string | null;
    now: Date;
  }): Order {
    if (input.lines.length === 0) {
      throw new ValidationError('Заказ должен содержать хотя бы одну позицию', 'EMPTY_ORDER');
    }
    const seen = new Set<string>();
    for (const line of input.lines) {
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
        throw new ValidationError('Количество в позиции заказа должно быть положительным');
      }
      if (seen.has(line.productId)) {
        throw new ValidationError('Позиции заказа не должны повторяться');
      }
      seen.add(line.productId);
    }
    // Все позиции заказа — в одной валюте; она и становится валютой заказа.
    const currency = singleCurrencyOf(input.lines.map((line) => line.unitPrice.currency))!;
    const lines = [...input.lines];
    const discount = calculateDiscount(subtotalOf(lines, currency), input.promoCode);
    return new Order({
      id: input.id,
      customerId: input.customerId,
      currency,
      lines,
      discount,
      deliveryAddress: input.deliveryAddress,
      status: 'PENDING_PAYMENT',
      payments: [],
      createdAt: input.now,
      paidAt: null,
      assemblyStartedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      cancellationReason: null,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({ ...props, lines: [...props.lines], payments: [...props.payments] });
  }

  /** Валюта заказа: в ней считается сумма, проходит оплата и возврат. */
  get currency(): Currency {
    return this.props.currency;
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get lines(): readonly OrderLine[] {
    return this.props.lines;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get payments(): readonly ReceivedPayment[] {
    return this.props.payments;
  }
  get deliveryAddress(): DeliveryAddress {
    return this.props.deliveryAddress;
  }
  /** Регион доставки — из адреса доставки. По нему ограничивается доступ персонала. */
  get deliveryRegion(): Region {
    return this.props.deliveryAddress.region;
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
  get cancellationReason(): string | null {
    return this.props.cancellationReason;
  }
  get assemblyStartedAt(): Date | null {
    return this.props.assemblyStartedAt;
  }
  get isAssemblyStarted(): boolean {
    return this.props.assemblyStartedAt !== null;
  }

  /** Сумма «цена × количество» по всем позициям — до скидки. */
  get subtotal(): Money {
    return subtotalOf(this.props.lines, this.props.currency);
  }

  get discount(): Discount | null {
    return this.props.discount;
  }

  /**
   * Сумма заказа к оплате — после скидки. Именно она уходит в payments
   * (оплата, минимальная сумма) и в возврат при отмене.
   */
  get total(): Money {
    return this.props.discount ? this.subtotal.subtract(this.props.discount.amount) : this.subtotal;
  }

  /** Сумма засчитанных успешных платежей. */
  get paidAmount(): Money {
    return this.props.payments.reduce((sum, p) => sum.add(p.amount), Money.zero(this.props.currency));
  }

  /** Сколько ещё осталось заплатить (0 — оплачен полностью). */
  get outstanding(): Money {
    const paid = this.paidAmount;
    return paid.isLessThan(this.total) ? this.total.subtract(paid) : Money.zero(this.props.currency);
  }

  get isAwaitingPayment(): boolean {
    return this.props.status === 'PENDING_PAYMENT';
  }

  isOwnedBy(actor: Actor): boolean {
    return actor.userId === this.props.customerId;
  }

  /** Покупатель видит свои заказы; менеджер и администратор — заказы своего региона доставки. */
  canBeViewedBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.view_any', this.deliveryRegion);
  }

  /** Покупатель отменяет свои заказы; чужие — администратор своего региона доставки. */
  canBeCancelledBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.cancel_any', this.deliveryRegion);
  }

  /** Служебные действия персонала (сборка, доставка) — только в своём регионе. */
  isInRegionOf(actor: Actor, permission: Permission): boolean {
    return canInRegion(actor, permission, this.deliveryRegion);
  }

  /**
   * Отмена разрешена, только пока сборка не началась (и тем более до доставки) —
   * одинаково для оплаченного, частично оплаченного и неоплаченного заказа.
   * Возвращает все засчитанные платежи — их нужно вернуть покупателю.
   */
  cancel(reason: string, now: Date): CancellationOutcome {
    const normalizedReason = normalizeCancellationReason(reason);
    if (this.props.status === 'DELIVERED') {
      throw new ConflictError('Доставленный заказ нельзя отменить', 'ORDER_ALREADY_DELIVERED');
    }
    if (this.props.status === 'CANCELLED') {
      throw new ConflictError('Заказ уже отменён', 'ORDER_ALREADY_CANCELLED');
    }
    if (this.isAssemblyStarted) {
      throw new ConflictError('Сборка заказа уже началась — отменить его нельзя', 'ORDER_ASSEMBLY_STARTED');
    }
    const refunds = this.props.payments.map((p) => ({ paymentId: p.paymentId, amount: p.amount }));
    this.props = { ...this.props, status: 'CANCELLED', cancelledAt: now, cancellationReason: normalizedReason };
    return { refunds };
  }

  /** Начать сборку можно у действующего (неотменённого и недоставленного) заказа, один раз. */
  startAssembly(now: Date): void {
    if (this.props.status === 'CANCELLED' || this.props.status === 'DELIVERED') {
      throw new ConflictError('Сборку можно начать только у действующего заказа', 'ORDER_NOT_ASSEMBLABLE');
    }
    if (this.isAssemblyStarted) {
      throw new ConflictError('Сборка заказа уже начата', 'ORDER_ASSEMBLY_ALREADY_STARTED');
    }
    this.props = { ...this.props, assemblyStartedAt: now };
  }

  /** Доставить можно только оплаченный заказ, сборка которого начата. */
  markDelivered(now: Date): void {
    if (this.props.status !== 'PAID') {
      throw new ConflictError('Доставленным можно отметить только оплаченный заказ', 'ORDER_NOT_DELIVERABLE');
    }
    if (!this.isAssemblyStarted) {
      throw new ConflictError('Заказ ещё не собирали', 'ORDER_NOT_ASSEMBLED');
    }
    this.props = { ...this.props, status: 'DELIVERED', deliveredAt: now };
  }

  /**
   * Засчитывает успешный платёж (часть оплаты). Переплата запрещена: платёж не может
   * быть больше остатка. Когда сумма платежей достигает суммы заказа — статус PAID.
   * Повторный вызов с тем же paymentId ничего не меняет (идемпотентность).
   * Возвращает true, если именно этот платёж завершил оплату заказа.
   */
  recordPayment(paymentId: string, amount: Money, now: Date): { completedPayment: boolean } {
    if (this.props.payments.some((p) => p.paymentId === paymentId)) {
      return { completedPayment: false };
    }
    if (this.props.status !== 'PENDING_PAYMENT') {
      throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
    }
    assertPositivePart(amount, this.props.currency);
    const outstanding = this.outstanding;
    if (outstanding.isLessThan(amount)) {
      throw new OverpaymentError(outstanding);
    }
    const payments = [...this.props.payments, { paymentId, amount, receivedAt: now }];
    const fullyPaid = amount.equals(outstanding);
    this.props = fullyPaid
      ? { ...this.props, payments, status: 'PAID', paidAt: now }
      : { ...this.props, payments };
    return { completedPayment: fullyPaid };
  }
}

/** Часть оплаты — в валюте заказа и строго больше нуля. */
export function assertPositivePart(amount: Money, currency: Currency): void {
  if (amount.currency !== currency) {
    throw new ValidationError(`Платёж должен быть в валюте заказа (${currency})`, 'PAYMENT_CURRENCY_MISMATCH');
  }
  if (amount.amountMinor <= 0) {
    throw new ValidationError('Сумма платежа должна быть больше нуля', 'INVALID_PAYMENT_AMOUNT');
  }
}
