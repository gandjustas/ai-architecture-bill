import type { Currency } from '../../shared/domain/money';
import type { Product } from '../domain/Product';

export interface ProductDto {
  id: string;
  name: string;
  description: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  priceKopecks: number;
  currency: Currency;
  stock: number;
  createdAt: string;
  updatedAt: string;
}

export function toProductDto(p: Product): ProductDto {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    priceKopecks: p.priceKopecks,
    currency: p.currency,
    stock: p.stock,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}
