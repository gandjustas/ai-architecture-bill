import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInteger, requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import {
  EmptyOrderError,
  OrderAlreadyPaidError,
  OrderNotCancellableError,
  OrderNotPayableError,
  PaymentAmountMismatchError,
} from './errors';

/**
 * Жизненный цикл заказа:
 *   pending_payment --оплата--> paid
 *   pending_payment --отмена--> cancelled
 * Оплаченный и отменённый заказы — конечные состояния.
 */
export type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

export interface OrderItemData {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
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
      Money.ofKopecks(data.unitPriceKopecks, 'unitPrice'),
      data.quantity,
    );
  }

  get lineTotal(): Money {
    return this.unitPrice.multiply(this.quantity);
  }

  toData(): OrderItemData {
    return {
      productId: this.productId,
      productName: this.productName,
      unitPriceKopecks: this.unitPrice.kopecks,
      quantity: this.quantity,
    };
  }
}

export interface OrderSnapshot {
  readonly id: string;
  readonly customerId: string;
  readonly status: OrderStatus;
  readonly items: readonly OrderItemData[];
  readonly totalKopecks: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly paidAt: Date | null;
  readonly cancelledAt: Date | null;
}

export class Order {
  private constructor(
    readonly id: string,
    readonly customerId: string,
    private status_: OrderStatus,
    readonly items: readonly OrderItem[],
    readonly total: Money,
    readonly createdAt: Date,
    private updatedAt_: Date,
    private paidAt_: Date | null,
    private cancelledAt_: Date | null,
  ) {}

  /** Новый заказ из позиций с зафиксированными ценами; ожидает оплаты. */
  static place(params: { id: string; customerId: string; items: readonly OrderItemData[]; now: Date }): Order {
    if (params.items.length === 0) throw new EmptyOrderError();
    const items = params.items.map((data) => OrderItem.create(data));
    const productIds = new Set(items.map((item) => item.productId));
    if (productIds.size !== items.length) {
      throw new ValidationError('Order contains duplicate products');
    }
    return new Order(
      params.id,
      params.customerId,
      'pending_payment',
      Object.freeze(items),
      Order.sum(items),
      params.now,
      params.now,
      null,
      null,
    );
  }

  static restore(s: OrderSnapshot): Order {
    const items = s.items.map((data) => OrderItem.create(data));
    const total = Order.sum(items);
    if (total.kopecks !== s.totalKopecks) {
      throw new Error(`Order ${s.id} is inconsistent: stored total differs from the sum of its items`);
    }
    return new Order(
      s.id,
      s.customerId,
      s.status,
      Object.freeze(items),
      total,
      s.createdAt,
      s.updatedAt,
      s.paidAt,
      s.cancelledAt,
    );
  }

  get status(): OrderStatus {
    return this.status_;
  }

  get updatedAt(): Date {
    return this.updatedAt_;
  }

  get paidAt(): Date | null {
    return this.paidAt_;
  }

  get cancelledAt(): Date | null {
    return this.cancelledAt_;
  }

  isOwnedBy(customerId: string): boolean {
    return this.customerId === customerId;
  }

  /** Отменить можно только неоплаченный заказ. Возврат остатков — забота use case. */
  cancel(now: Date): void {
    if (this.status_ !== 'pending_payment') {
      throw new OrderNotCancellableError(this.id, this.status_);
    }
    this.status_ = 'cancelled';
    this.cancelledAt_ = now;
    this.updatedAt_ = now;
  }

  markPaid(amount: Money, now: Date): void {
    if (this.status_ === 'paid') throw new OrderAlreadyPaidError(this.id);
    if (this.status_ !== 'pending_payment') throw new OrderNotPayableError(this.id, this.status_);
    if (!amount.equals(this.total)) throw new PaymentAmountMismatchError(this.id);
    this.status_ = 'paid';
    this.paidAt_ = now;
    this.updatedAt_ = now;
  }

  toSnapshot(): OrderSnapshot {
    return {
      id: this.id,
      customerId: this.customerId,
      status: this.status_,
      items: this.items.map((item) => item.toData()),
      totalKopecks: this.total.kopecks,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt_,
      paidAt: this.paidAt_,
      cancelledAt: this.cancelledAt_,
    };
  }

  private static sum(items: readonly OrderItem[]): Money {
    return items.reduce((total, item) => total.add(item.lineTotal), Money.zero());
  }
}
