import { NotFoundError } from '../../../../shared/domain/errors';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Currency, MinorUnits } from '../../../../shared/domain/money';
import { Product } from '../../domain/product';
import { ProductRepository } from '../../domain/product-repository';

export interface ProductDto {
  id: string;
  title: string;
  description: string;
  priceMinor: MinorUnits;
  currency: Currency;
  stock: number;
  createdAt: string;
}

export function toProductDto(product: Product): ProductDto {
  return {
    id: product.id,
    title: product.title,
    description: product.description,
    priceMinor: product.priceMinor,
    currency: product.currency,
    stock: product.stock,
    createdAt: product.createdAt.toISOString(),
  };
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: {
    title: string;
    description?: string;
    priceMinor: MinorUnits;
    currency: Currency;
    stock: number;
  }): Promise<ProductDto> {
    const product = Product.create({
      id: this.ids.next(),
      title: input.title,
      description: input.description ?? '',
      priceMinor: input.priceMinor,
      currency: input.currency,
      stock: input.stock,
      createdAt: new Date(),
    });
    await this.products.save(product);
    return toProductDto(product);
  }
}

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(query: { limit: number; offset: number }): Promise<ProductDto[]> {
    const products = await this.products.list(query);
    return products.map(toProductDto);
  }
}

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(productId: string): Promise<ProductDto> {
    const product = await this.products.findById(productId);
    if (!product) {
      throw new NotFoundError('Product not found');
    }
    return toProductDto(product);
  }
}
