import { DomainError } from '../../../shared/errors';
import { assertKopecks, sumKopecks } from '../../../shared/money';
import { Currency, assertCurrency } from '../../../shared/currency';

/**
 * bounded context: orders — доменная модель заказа.
 * Позиции хранят снимок товара (название и цену на момент оформления).
 */

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
export type OrderId = string;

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

  /** Отмена возможна до оплаты и после оплаты, но НЕ после доставки. */
  cancel(): void {
    if (this.props.status === 'delivered') {
      throw new DomainError('Доставленный заказ отмене не подлежит');
    }
    if (this.props.status !== 'pending_payment' && this.props.status !== 'paid') {
      throw new DomainError(`Заказ в статусе «${this.props.status}» нельзя отменить`);
    }
    this.props.status = 'cancelled';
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

  get canBeCancelled(): boolean {
    return this.props.status === 'pending_payment' || this.props.status === 'paid';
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
