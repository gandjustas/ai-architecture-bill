import { ProductRepository } from '../ports/product-repository';
import { ProductInfo } from '../catalog-api';

export class GetProductsInfo {
  constructor(private readonly products: ProductRepository) {}

  async execute(ids: string[]): Promise<ProductInfo[]> {
    if (ids.length === 0) {
      return [];
    }
    const products = await this.products.findByIds(ids);
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      priceKopecks: p.priceKopecks,
      currency: p.currency,
    }));
  }
}
