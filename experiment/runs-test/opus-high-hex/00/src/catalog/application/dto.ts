import type { Product } from '../domain/Product';

export interface ProductDto {
  id: string;
  name: string;
  description: string;
  priceKopecks: number;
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
    stock: p.stock,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}
