import { DomainError } from '../../../shared/errors';
import { assertKopecks, sumKopecks, formatKopecks } from '../../../shared/money';
import { Currency, assertCurrency } from '../../../shared/currency';

/**
 * bounded context: orders — доменная модель заказа.
 * Позиции хранят снимок товара (название и цену на момент оформления).
 */

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
export type OrderId = string;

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
  totalKopecks: number;
  /** Признак «сборка начата»: после этого заказ отмене не подлежит. */
  assemblyStarted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private readonly props: OrderSnapshot) {}

  static create(userId: string, items: OrderItemSnapshot[], currency: Currency): Order {
    if (!items || items.length === 0) {
      throw new DomainError('Нельзя оформить пустой заказ');
    }
    const orderCurrency = assertCurrency(currency);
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
    const total = sumKopecks(normalized.map((i) => i.priceKopecks * i.quantity));
    const now = new Date();
    return new Order({
      id: '', // проставляется use case'ом до сохранения
      userId,
      items: normalized,
      status: 'pending_payment',
      currency: orderCurrency,
      totalKopecks: total,
      assemblyStarted: false,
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
