import type { Product } from '../domain/Product';

export interface ProductDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly priceKopecks: number;
  readonly stock: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toProductDto(product: Product): ProductDto {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceKopecks: product.price.kopecks,
    stock: product.stock,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}
