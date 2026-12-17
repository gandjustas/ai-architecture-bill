import { DomainError } from '../../../shared/errors';

/**
 * bounded context: orders — корзина покупателя.
 * Хранится в репозитории (реализация — infrastructure).
 */

export type ProductId = string;

export interface CartItem {
  productId: ProductId;
  quantity: number;
}

export class Cart {
  private items: Map<ProductId, number>;

  constructor(readonly userId: string, items: CartItem[] = []) {
    this.items = new Map();
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new DomainError('Количество товара в корзине должно быть положительным целым числом');
      }
      this.items.set(item.productId, (this.items.get(item.productId) ?? 0) + item.quantity);
    }
  }

  static empty(userId: string): Cart {
    return new Cart(userId);
  }

  add(productId: string, quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new DomainError('Количество должно быть положительным целым числом');
    }
    this.items.set(productId, (this.items.get(productId) ?? 0) + quantity);
  }

  remove(productId: string): void {
    if (!this.items.has(productId)) {
      throw new DomainError('Товара нет в корзине');
    }
    this.items.delete(productId);
  }

  clear(): void {
    this.items.clear();
  }

  get isEmpty(): boolean {
    return this.items.size === 0;
  }

  toItems(): CartItem[] {
    return Array.from(this.items.entries()).map(([productId, quantity]) => ({ productId, quantity }));
  }
}
