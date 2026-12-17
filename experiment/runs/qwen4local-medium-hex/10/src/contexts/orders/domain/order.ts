import { DomainError } from '../../../shared/errors';
import { assertKopecks, sumKopecks, formatKopecks } from '../../../shared/money';
import { Currency, assertCurrency } from '../../../shared/currency';
import { Region, normalizeRegion } from '../../../shared/region';

/**
 * bounded context: orders — доменная модель заказа.
 * Позиции хранят снимок товара (название и цену на момент оформления).
 */

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
export type OrderId = string;

/** Промокод, дающий скидку 20%. */
export const PROMO_CODE_SALE20 = 'SALE20';

/**
 * Порог «сумма заказа больше 5000» в копейках.
 * Взаимные курсы валют сервис не ведёт, поэтому порог трактуется
 * в валюте самого заказа (5000.00 RUB / 5000.00 USD / 5000.00 EUR).
 */
const DISCOUNT_THRESHOLD_KOPECKS = 5000 * 100;

/** Скидка 10% при сумме больше порога. */
const PERCENT_BASE_DISCOUNT = 10;
/** Скидка 20% по промокоду SALE20. */
const PERCENT_PROMO_DISCOUNT = 20;
/** Скидка не может превышать 50% суммы заказа. */
const MAX_DISCOUNT_PERCENT = 50;

/**
 * Расчёт скидки (доменное правило):
 *  - сумма больше 5000 → 10%;
 *  - промокод SALE20 → 20%;
 *  - скидки не складываются, применяется большая;
 *  - скидка не может превышать 50% суммы.
 */
function computeDiscountKopecks(subtotal: number, promoCode: string | null): number {
  let percent = 0;
  if (subtotal > DISCOUNT_THRESHOLD_KOPECKS) {
    percent = Math.max(percent, PERCENT_BASE_DISCOUNT);
  }
  if (promoCode === PROMO_CODE_SALE20) {
    percent = Math.max(percent, PERCENT_PROMO_DISCOUNT);
  }
  if (percent === 0) return 0;

  const discount = Math.floor((subtotal * percent) / 100);
  const cap = Math.floor((subtotal * MAX_DISCOUNT_PERCENT) / 100);
  return Math.min(discount, cap);
}

/**
 * Бизнес-правило: минимальная сумма заказа для оплаты, в копейках валюта-в-копейках.
 * Заказ дешевле минимума оплатить нельзя.
 */
const MIN_PAYMENT_KOPECKS: Record<Currency, number> = {
  RUB: 100 * 100, // 100 рублей
  USD: 2 * 100, // 2 доллара
  EUR: 2 * 100, // 2 евро
};

export interface OrderItemSnapshot {
  productId: string;
  name: string;
  priceKopecks: number;
  quantity: number;
}

export interface OrderSnapshot {
  id: OrderId;
  userId: string;
  items: OrderItemSnapshot[];
  status: OrderStatus;
  /** Валюта заказа: все позиции и платёж выполняются только в ней. */
  currency: Currency;
  /** Регион доставки (берётся из адреса доставки покупателя при оформлении). */
  deliveryRegion: Region;
  /** Сумма до скидки (цена × количество по всем позициям). */
  subtotalKopecks: number;
  /** Скидка в копейках (не более 50% от subtotal). */
  discountKopecks: number;
  /** Промокод, применённый при оформлении (если был). */
  promoCode: string | null;
  /** Итоговая сумма к оплате: subtotal - discount. */
  totalKopecks: number;
  /** Признак «сборка начата»: после этого заказ отмене не подлежит. */
  assemblyStarted: boolean;
  /** Уже возвращённые количества по позициям: productId -> количество. */
  refundedQuantities: Record<string, number>;
  /** Суммарно уже возвращённых денег (в копейках валюты заказа). */
  refundedKopecks: number;
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private readonly props: OrderSnapshot) {}

  static create(
    userId: string,
    items: OrderItemSnapshot[],
    currency: Currency,
    deliveryRegion: string,
    promoCode?: string | null
  ): Order {
    if (!items || items.length === 0) {
      throw new DomainError('Нельзя оформить пустой заказ');
    }
    const orderCurrency = assertCurrency(currency);
    const region = normalizeRegion(deliveryRegion);
    if (!region) {
      throw new DomainError('Не указан корректный регион адреса доставки');
    }
    const normalized: OrderItemSnapshot[] = items.map((item) => {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new DomainError('Количество позиции должно быть положительным целым числом');
      }
      assertKopecks(item.priceKopecks);
      return {
        productId: item.productId,
        name: item.name.trim(),
        priceKopecks: item.priceKopecks,
        quantity: item.quantity,
      };
    });

    const subtotal = sumKopecks(normalized.map((i) => i.priceKopecks * i.quantity));
    const discount = computeDiscountKopecks(subtotal, promoCode ?? null);
    const total = subtotal - discount; // скидка ограничена 50%, поэтому total >= 0

    const now = new Date();
    return new Order({
      id: '', // проставляется use case'ом до сохранения
      userId,
      items: normalized,
      status: 'pending_payment',
      currency: orderCurrency,
      deliveryRegion: region,
      subtotalKopecks: subtotal,
      discountKopecks: discount,
      promoCode: promoCode ?? null,
      totalKopecks: total,
      assemblyStarted: false,
      refundedQuantities: {},
      refundedKopecks: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  static restore(snapshot: OrderSnapshot): Order {
    return new Order(snapshot);
  }

  /** Перевод в «оплачен». Вызывается после успешного платежа. */
  confirmPayment(): void {
    if (this.props.status !== 'pending_payment') {
      throw new DomainError('Оплатить можно только заказ в статусе «ожидает оплаты»');
    }
    this.props.status = 'paid';
    this.props.updatedAt = new Date();
  }

  /** Отмена возможна только пока сборка не началась (и до оплаты/после — до сборки). */
  cancel(): void {
    if (this.props.assemblyStarted) {
      throw new DomainError('Заказ нельзя отменить: сборка уже начата');
    }
    if (this.props.status === 'delivered') {
      throw new DomainError('Доставленный заказ отмене не подлежит');
    }
    if (this.props.status !== 'pending_payment' && this.props.status !== 'paid') {
      throw new DomainError(`Заказ в статусе «${this.props.status}» нельзя отменить`);
    }
    this.props.status = 'cancelled';
    this.props.updatedAt = new Date();
  }

  /**
   * Отметка «сборка начата» (выставляется сотрудником). После этого заказ
   * отмене не подлежит — ни оплаченный, ни неоплаченный.
   */
  startAssembly(): void {
    if (this.props.assemblyStarted) {
      throw new DomainError('Сборка заказа уже начата');
    }
    if (this.props.status === 'delivered' || this.props.status === 'cancelled') {
      throw new DomainError(`Заказ в статусе «${this.props.status}» нельзя собрать`);
    }
    this.props.assemblyStarted = true;
    this.props.updatedAt = new Date();
  }

  /** Отметка о доставке: возможна только для оплаченного заказа. */
  deliver(): void {
    if (this.props.status !== 'paid') {
      throw new DomainError('Доставить можно только оплаченный заказ');
    }
    this.props.status = 'delivered';
    this.props.updatedAt = new Date();
  }

  get isPaid(): boolean {
    return this.props.status === 'paid';
  }

  /** Минимально допустимая сумма оплаты для валюты заказа (в копейках). */
  get minimumPaymentKopecks(): number {
    return MIN_PAYMENT_KOPECKS[this.props.currency];
  }

  /**
   * Бизнес-правило: заказ нельзя оплатить, если его сумма меньше минимальной
   * для валюты заказа (100 RUB / 2 USD / 2 EUR). Бросает DomainError.
   */
  assertMeetsMinimumPayment(): void {
    const min = MIN_PAYMENT_KOPECKS[this.props.currency];
    if (this.props.totalKopecks < min) {
      throw new DomainError(
        `Заказ нельзя оплатить: сумма ${formatKopecks(this.props.totalKopecks)} ${this.props.currency} ` +
          `меньше минимальной ${formatKopecks(min)} ${this.props.currency}`
      );
    }
  }

  get canBeCancelled(): boolean {
    return (
      (this.props.status === 'pending_payment' || this.props.status === 'paid') &&
      !this.props.assemblyStarted
    );
  }

  get assemblyStarted(): boolean {
    return this.props.assemblyStarted;
  }

  /** Количество позиции, доступное к возврату (не возвращённое ранее). */
  availableRefundQuantity(productId: string): number {
    const item = this.props.items.find((i) => i.productId === productId);
    if (!item) return 0;
    return item.quantity - (this.props.refundedQuantities[productId] ?? 0);
  }

  /**
   * Фиксирует частичный возврат: возвращённые количества по позициям
   * и сумму возврата. Повторный возврат тех же единиц невозможен.
   */
  refundItems(entries: { productId: string; quantity: number }[], refundKopecks: number): void {
    for (const entry of entries) {
      const item = this.props.items.find((i) => i.productId === entry.productId);
      if (!item) {
        throw new DomainError(`Позиция ${entry.productId} не найдена в заказе`);
      }
      if (!Number.isInteger(entry.quantity) || entry.quantity <= 0) {
        throw new DomainError('Количество возвращаемой позиции должно быть положительным целым числом');
      }
      const already = this.props.refundedQuantities[entry.productId] ?? 0;
      if (already + entry.quantity > item.quantity) {
        throw new DomainError(
          `Нельзя вернуть больше купленного: по позиции ${entry.productId} доступно ${item.quantity - already}`
        );
      }
      this.props.refundedQuantities[entry.productId] = already + entry.quantity;
    }
    assertKopecks(refundKopecks);
    this.props.refundedKopecks += refundKopecks;
    this.props.updatedAt = new Date();
  }

  get refundedQuantities(): Record<string, number> {
    return { ...this.props.refundedQuantities };
  }

  get totalRefundedKopecks(): number {
    return this.props.refundedKopecks;
  }

  get id(): OrderId {
    return this.props.id;
  }
  get userId(): string {
    return this.props.userId;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get deliveryRegion(): Region {
    return this.props.deliveryRegion;
  }
  get subtotalKopecks(): number {
    return this.props.subtotalKopecks;
  }
  get discountKopecks(): number {
    return this.props.discountKopecks;
  }
  get promoCode(): string | null {
    return this.props.promoCode;
  }
  get totalKopecks(): number {
    return this.props.totalKopecks;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }
  get items(): readonly OrderItemSnapshot[] {
    return this.props.items;
  }

  /** Проставляет идентификатор перед сохранением (инвариант: id задан один раз). */
  assignId(id: OrderId): void {
    if (this.props.id) return;
    this.props.id = id;
  }
}
