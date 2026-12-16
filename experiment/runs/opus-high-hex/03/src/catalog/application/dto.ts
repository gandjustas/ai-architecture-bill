import type { Currency } from '../../shared/domain/Currency';
import type { Product } from '../domain/Product';

export interface ProductDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  readonly priceMinor: number;
  readonly currency: Currency;
  readonly stock: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toProductDto(product: Product): ProductDto {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceMinor: product.price.amountMinor,
    currency: product.price.currency,
    stock: product.stock,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}
