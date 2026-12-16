import { NotFoundError, ValidationError } from '../../shared/domain/errors';

export const MAX_ITEM_QUANTITY = 1000;
export const MAX_CART_POSITIONS = 100;

export interface CartItem {
  productId: string;
  quantity: number;
}

function validQuantity(quantity: number): number {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_ITEM_QUANTITY) {
    throw new ValidationError(`Количество должно быть целым числом от 1 до ${MAX_ITEM_QUANTITY}`);
  }
  return quantity;
}

/** Агрегат «Корзина» покупателя. Хранит только ссылки на товары и количества. */
export class Cart {
  private constructor(
    public readonly customerId: string,
    private readonly items: Map<string, number>,
  ) {}

  static empty(customerId: string): Cart {
    return new Cart(customerId, new Map());
  }

  static restore(customerId: string, items: readonly CartItem[]): Cart {
    return new Cart(customerId, new Map(items.map((i) => [i.productId, i.quantity])));
  }

  add(productId: string, quantity: number): void {
    validQuantity(quantity);
    if (!this.items.has(productId) && this.items.size >= MAX_CART_POSITIONS) {
      throw new ValidationError(`В корзине не может быть больше ${MAX_CART_POSITIONS} позиций`);
    }
    this.items.set(productId, validQuantity((this.items.get(productId) ?? 0) + quantity));
  }

  changeQuantity(productId: string, quantity: number): void {
    if (!this.items.has(productId)) {
      throw new NotFoundError('Товара нет в корзине', 'CART_ITEM_NOT_FOUND');
    }
    this.items.set(productId, validQuantity(quantity));
  }

  remove(productId: string): void {
    if (!this.items.delete(productId)) {
      throw new NotFoundError('Товара нет в корзине', 'CART_ITEM_NOT_FOUND');
    }
  }

  clear(): void {
    this.items.clear();
  }

  quantityOf(productId: string): number {
    return this.items.get(productId) ?? 0;
  }

  get isEmpty(): boolean {
    return this.items.size === 0;
  }

  get lines(): CartItem[] {
    return [...this.items].map(([productId, quantity]) => ({ productId, quantity }));
  }
}
