import { ConflictError } from '../../shared/kernel/errors';
import { assertKopecks, assertNonBlank, assertNonNegativeInt, assertPositiveInt } from '../../shared/kernel/guards';
import { Currency, parseCurrency } from '../../shared/kernel/money';

export interface ProductProps {
  id: string;
  name: string;
  description: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  priceKopecks: number;
  /** Валюта цены. Задаётся при создании товара и не меняется. */
  currency: Currency;
  stock: number;
  createdAt: Date;
  updatedAt: Date;
}

export class InsufficientStockError extends ConflictError {
  constructor(productName: string, requested: number, available: number) {
    super(`Not enough stock for "${productName}": requested ${requested}, available ${available}`, 'INSUFFICIENT_STOCK');
  }
}

export interface ProductPatch {
  name?: string;
  description?: string;
  priceKopecks?: number;
  stock?: number;
}

export class Product {
  private constructor(private props: ProductProps) {}

  static create(input: Omit<ProductProps, 'updatedAt'>): Product {
    assertKopecks(input.priceKopecks, 'priceKopecks');
    assertNonNegativeInt(input.stock, 'stock');
    return new Product({
      ...input,
      currency: parseCurrency(input.currency),
      name: assertNonBlank(input.name, 'name', 200),
      description: input.description.trim().slice(0, 5000),
      updatedAt: input.createdAt,
    });
  }

  static restore(props: ProductProps): Product {
    return new Product(props);
  }

  get id(): string {
    return this.props.id;
  }
  get name(): string {
    return this.props.name;
  }
  get description(): string {
    return this.props.description;
  }
  get priceKopecks(): number {
    return this.props.priceKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get stock(): number {
    return this.props.stock;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  update(patch: ProductPatch, now: Date): void {
    const next = { ...this.props };
    if (patch.name !== undefined) next.name = assertNonBlank(patch.name, 'name', 200);
    if (patch.description !== undefined) next.description = patch.description.trim().slice(0, 5000);
    if (patch.priceKopecks !== undefined) {
      assertKopecks(patch.priceKopecks, 'priceKopecks');
      next.priceKopecks = patch.priceKopecks;
    }
    if (patch.stock !== undefined) {
      assertNonNegativeInt(patch.stock, 'stock');
      next.stock = patch.stock;
    }
    next.updatedAt = now;
    this.props = next;
  }

  /** Списывает остаток. Бросает InsufficientStockError, если товара не хватает. */
  reserve(quantity: number, now: Date): void {
    assertPositiveInt(quantity, 'quantity');
    if (quantity > this.props.stock) throw new InsufficientStockError(this.props.name, quantity, this.props.stock);
    this.props = { ...this.props, stock: this.props.stock - quantity, updatedAt: now };
  }

  /** Возвращает остаток на склад (например, при отмене заказа). */
  release(quantity: number, now: Date): void {
    assertPositiveInt(quantity, 'quantity');
    this.props = { ...this.props, stock: this.props.stock + quantity, updatedAt: now };
  }
}
