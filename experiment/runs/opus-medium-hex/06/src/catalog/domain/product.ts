import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

export interface ProductProps {
  id: string;
  name: string;
  description: string;
  price: Money;
  stock: number;
  createdAt: Date;
  updatedAt: Date;
}

function validName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    throw new ValidationError('Название товара должно содержать от 1 до 200 символов');
  }
  return trimmed;
}

function validDescription(description: string): string {
  if (description.length > 5000) {
    throw new ValidationError('Описание товара не может быть длиннее 5000 символов');
  }
  return description;
}

function validStock(stock: number): number {
  if (!Number.isSafeInteger(stock) || stock < 0) {
    throw new ValidationError('Остаток должен быть неотрицательным целым числом');
  }
  return stock;
}

function validQuantity(quantity: number): number {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new ValidationError('Количество должно быть положительным целым числом');
  }
  return quantity;
}

/** Агрегат «Товар»: цена и остаток на складе. */
export class Product {
  private constructor(private props: ProductProps) {}

  static create(input: { id: string; name: string; description?: string; price: Money; stock: number; now: Date }): Product {
    return new Product({
      id: input.id,
      name: validName(input.name),
      description: validDescription(input.description ?? ''),
      price: input.price,
      stock: validStock(input.stock),
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: ProductProps): Product {
    return new Product({ ...props });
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
  get price(): Money {
    return this.props.price;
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

  rename(name: string, now: Date): void {
    this.props = { ...this.props, name: validName(name), updatedAt: now };
  }

  describe(description: string, now: Date): void {
    this.props = { ...this.props, description: validDescription(description), updatedAt: now };
  }

  changePrice(price: Money, now: Date): void {
    this.props = { ...this.props, price, updatedAt: now };
  }

  setStock(stock: number, now: Date): void {
    this.props = { ...this.props, stock: validStock(stock), updatedAt: now };
  }

  /** Списывает товар со склада под заказ. */
  reserve(quantity: number, now: Date): void {
    validQuantity(quantity);
    if (quantity > this.props.stock) {
      throw new ConflictError(
        `Недостаточно товара «${this.props.name}» на складе: доступно ${this.props.stock}, запрошено ${quantity}`,
        'INSUFFICIENT_STOCK',
      );
    }
    this.props = { ...this.props, stock: this.props.stock - quantity, updatedAt: now };
  }

  /** Возвращает товар на склад (например, при отмене заказа). */
  release(quantity: number, now: Date): void {
    validQuantity(quantity);
    this.props = { ...this.props, stock: validStock(this.props.stock + quantity), updatedAt: now };
  }
}
