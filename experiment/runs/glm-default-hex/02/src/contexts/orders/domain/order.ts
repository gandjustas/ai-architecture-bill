import { ValidationError } from '../../../shared/domain/errors';
import { Kopecks, assertKopecks } from '../../../shared/domain/money';
import { EmptyOrderError, InvalidOrderTransitionError } from './errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'canceled';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'pending_payment',
  'paid',
  'delivered',
  'canceled',
];

export class OrderItem {
  constructor(
    public readonly productId: string,
    public readonly title: string,
    public readonly unitPriceKopecks: Kopecks,
    public readonly quantity: number,
  ) {}

  get subtotalKopecks(): Kopecks {
    return this.unitPriceKopecks * this.quantity;
  }
}

export interface OrderItemInput {
  productId: string;
  title: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
}

export interface OrderState {
  id: string;
  userId: string;
  status: OrderStatus;
  items: readonly OrderItem[];
  totalKopecks: Kopecks;
  createdAt: Date;
}

/** Aggregate root. Owns status transitions and total calculation. */
export class Order {
  private constructor(
    public readonly id: string,
    public readonly userId: string,
    public readonly items: readonly OrderItem[],
    public readonly totalKopecks: Kopecks,
    private statusValue: OrderStatus,
    public readonly createdAt: Date,
  ) {}

  get status(): OrderStatus {
    return this.statusValue;
  }

  static place(input: {
    id: string;
    userId: string;
    items: readonly OrderItemInput[];
    createdAt: Date;
  }): Order {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new EmptyOrderError('An order must contain at least one item');
    }
    const items = input.items.map((item) => {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError('Order item quantity must be a positive integer');
      }
      assertKopecks(item.unitPriceKopecks, 'unitPriceKopecks');
      if (!Number.isSafeInteger(item.unitPriceKopecks * item.quantity)) {
        throw new ValidationError('Order item subtotal exceeds the allowed maximum');
      }
      const title = item.title.trim();
      if (title.length === 0) {
        throw new ValidationError('Order item title is required');
      }
      return new OrderItem(item.productId, title, item.unitPriceKopecks, item.quantity);
    });
    const total = items.reduce((sum, item) => sum + item.subtotalKopecks, 0);
    if (!Number.isSafeInteger(total)) {
      throw new ValidationError('Order total exceeds the allowed maximum');
    }
    return new Order(input.id, input.userId, items, total, 'pending_payment', input.createdAt);
  }

  static rehydrate(state: OrderState): Order {
    if (!ORDER_STATUSES.includes(state.status)) {
      throw new ValidationError(`Unknown order status: ${String(state.status)}`);
    }
    return new Order(
      state.id,
      state.userId,
      state.items,
      state.totalKopecks,
      state.status,
      state.createdAt,
    );
  }

  markPaid(): void {
    if (this.statusValue !== 'pending_payment') {
      throw new InvalidOrderTransitionError(
        `Order ${this.id} cannot be marked as paid from status "${this.statusValue}"`,
      );
    }
    this.statusValue = 'paid';
  }

  cancel(): void {
    if (this.statusValue !== 'pending_payment' && this.statusValue !== 'paid') {
      throw new InvalidOrderTransitionError(
        `Only orders awaiting payment or paid (and not yet delivered) can be canceled ` +
          `(order ${this.id} is "${this.statusValue}")`,
      );
    }
    this.statusValue = 'canceled';
  }

  markDelivered(): void {
    if (this.statusValue !== 'paid') {
      throw new InvalidOrderTransitionError(
        `Only paid orders can be marked as delivered (order ${this.id} is "${this.statusValue}")`,
      );
    }
    this.statusValue = 'delivered';
  }
}
