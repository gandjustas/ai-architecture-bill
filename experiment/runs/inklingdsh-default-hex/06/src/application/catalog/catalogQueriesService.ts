import { ProductRepository } from '../../domain/catalog/productRepository';
import { CatalogQueries, CatalogProductView } from '../orders/ports/catalogQueries';

/** Catalog-context implementation of the orders context's CatalogQueries port. */
export class CatalogQueriesService implements CatalogQueries {
  constructor(private readonly products: ProductRepository) {}

  async getProduct(productId: string): Promise<CatalogProductView | null> {
    const product = await this.products.findById(productId);
    if (!product) return null;
    return {
      id: product.id,
      name: product.name,
      description: product.description,
      priceKopecks: product.priceKopecks,
      currency: product.currency,
      stock: product.stock,
    };
  }
}
