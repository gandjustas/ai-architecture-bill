import { ValidationError } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, parseCurrency, type Currency, type Kopecks } from '../../shared/domain/money';
import { InsufficientStockError } from './errors';

export interface ProductProps {
  readonly id: string;
  name: string;
  description: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  priceKopecks: Kopecks;
  currency: Currency;
  stock: number;
  readonly createdAt: Date;
  updatedAt: Date;
}

export interface ProductChanges {
  name?: string;
  description?: string;
  priceKopecks?: Kopecks;
  currency?: string;
  stock?: number;
}

export class Product {
  private constructor(private readonly props: ProductProps) {}

  static create(input: {
    id: string;
    name: string;
    description?: string;
    priceKopecks: Kopecks;
    currency: string;
    stock: number;
    now: Date;
  }): Product {
    const product = new Product({
      id: input.id,
      name: validName(input.name),
      description: validDescription(input.description ?? ''),
      priceKopecks: validPrice(input.priceKopecks),
      currency: parseCurrency(input.currency),
      stock: validStock(input.stock),
      createdAt: input.now,
      updatedAt: input.now,
    });
    return product;
  }

  static restore(props: ProductProps): Product {
    return new Product({ ...props });
  }

  get id(): string { return this.props.id; }
  get name(): string { return this.props.name; }
  get description(): string { return this.props.description; }
  get priceKopecks(): Kopecks { return this.props.priceKopecks; }
  get currency(): Currency { return this.props.currency; }
  get stock(): number { return this.props.stock; }
  get createdAt(): Date { return this.props.createdAt; }
  get updatedAt(): Date { return this.props.updatedAt; }

  update(changes: ProductChanges, now: Date): void {
    if (changes.name !== undefined) this.props.name = validName(changes.name);
    if (changes.description !== undefined) this.props.description = validDescription(changes.description);
    if (changes.priceKopecks !== undefined) this.props.priceKopecks = validPrice(changes.priceKopecks);
    if (changes.currency !== undefined) this.props.currency = parseCurrency(changes.currency);
    if (changes.stock !== undefined) this.props.stock = validStock(changes.stock);
    this.props.updatedAt = now;
  }

  /** Списывает остаток под заказ. */
  reserve(quantity: number, now: Date): void {
    assertPositiveInt(quantity, 'quantity');
    if (quantity > this.props.stock) {
      throw new InsufficientStockError(this.id, quantity, this.props.stock);
    }
    this.props.stock -= quantity;
    this.props.updatedAt = now;
  }

  /** Возвращает остаток на склад (например, при отмене заказа). */
  release(quantity: number, now: Date): void {
    assertPositiveInt(quantity, 'quantity');
    this.props.stock += quantity;
    this.props.updatedAt = now;
  }
}

function validName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    throw new ValidationError('invalid_product_name', 'Product name must be 1..200 characters long');
  }
  return trimmed;
}

function validDescription(description: string): string {
  if (description.length > 5000) {
    throw new ValidationError('invalid_description', 'Description is too long');
  }
  return description;
}

function validPrice(price: number): Kopecks {
  assertKopecks(price, 'priceKopecks');
  return price;
}

function validStock(stock: number): number {
  if (!Number.isSafeInteger(stock) || stock < 0 || stock > 2_147_483_647) {
    throw new ValidationError('invalid_stock', 'stock must be a non-negative integer');
  }
  return stock;
}
