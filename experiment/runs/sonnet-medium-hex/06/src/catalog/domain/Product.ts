import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Currency } from '../../shared/domain/currency';
import { assertKopecks } from '../../shared/domain/ports';

export interface ProductProps {
  id: string;
  name: string;
  description: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
  createdAt: Date;
}

export class Product {
  private constructor(private props: ProductProps) {}

  static create(props: ProductProps): Product {
    Product.validate(props);
    return new Product({ ...props });
  }
  static restore(props: ProductProps): Product { return new Product({ ...props }); }

  private static validate(p: Pick<ProductProps, 'name' | 'priceKopecks' | 'stock'>) {
    if (!p.name.trim()) throw new ValidationError('Название товара обязательно');
    assertKopecks(p.priceKopecks, 'priceKopecks');
    if (!Number.isSafeInteger(p.stock) || p.stock < 0) throw new ValidationError('stock: ожидается целое число >= 0');
  }

  update(changes: Partial<Pick<ProductProps, 'name' | 'description' | 'priceKopecks' | 'stock'>>): void {
    const next = { ...this.props, ...changes };
    Product.validate(next);
    this.props = next;
  }

  /** Списание остатка при оформлении заказа. */
  reserve(quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new ValidationError('Количество должно быть положительным');
    if (this.props.stock < quantity) {
      throw new ConflictError(`Недостаточно товара «${this.props.name}» на складе (доступно: ${this.props.stock})`);
    }
    this.props.stock -= quantity;
  }

  /** Возврат остатка при отмене заказа. */
  release(quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new ValidationError('Количество должно быть положительным');
    this.props.stock += quantity;
  }

  get id() { return this.props.id; }
  get name() { return this.props.name; }
  get description() { return this.props.description; }
  get priceKopecks() { return this.props.priceKopecks; }
  /** Валюта цены задаётся при создании и не меняется. */
  get currency() { return this.props.currency; }
  get stock() { return this.props.stock; }
  get createdAt() { return this.props.createdAt; }
}
