import { CatalogGateway, CatalogProductInfo } from '../../contexts/orders/application/ports';
import { ProductRepository } from '../../contexts/catalog/application/ports';

/**
 * Infrastructure-адаптер: связывает порт CatalogGateway контекста orders
 * с репозиторием контекста catalog. Контексты не импортируют домены друг друга —
 * только объявленные интерфейсы.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly products: ProductRepository) {}

  async getProducts(ids: string[]): Promise<CatalogProductInfo[]> {
    const found = await Promise.all(ids.map((id) => this.products.findById(id)));
    return found
      .filter((p): p is NonNullable<typeof p> => p !== null)
      .map((p) => ({
        id: p.id,
        name: p.name,
        priceKopecks: p.priceKopecks,
        currency: p.currency,
        stock: p.stock,
        active: p.active,
      }));
  }

  async decreaseStock(entries: { productId: string; quantity: number }[]): Promise<void> {
    for (const entry of entries) {
      const product = await this.products.findById(entry.productId);
      if (!product) {
        throw new Error(`Товар ${entry.productId} не найден при списании остатков`);
      }
      product.decreaseStock(entry.quantity);
      await this.products.save(product);
    }
  }

  async increaseStock(entries: { productId: string; quantity: number }[]): Promise<void> {
    for (const entry of entries) {
      const product = await this.products.findById(entry.productId);
      if (!product) {
        throw new Error(`Товар ${entry.productId} не найден при возврате остатков`);
      }
      product.increaseStock(entry.quantity);
      await this.products.save(product);
    }
  }
}
