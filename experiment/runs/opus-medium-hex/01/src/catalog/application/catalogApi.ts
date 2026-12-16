import { NotFoundError, ValidationError } from '../../shared/domain/errors';
import { Clock, TransactionRunner } from '../../shared/application/ports';
import { CatalogApi, ProductSnapshot, ReservedItem, StockItem } from '../contracts';
import { ProductRepository } from './ports';

/** Складывает количества по одинаковым товарам. */
function mergeItems(items: readonly StockItem[]): Map<string, number> {
  const merged = new Map<string, number>();
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Количество должно быть положительным целым числом');
    }
    merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  }
  return merged;
}

/** Реализация публичного контракта каталога (входящий порт для других контекстов). */
export class CatalogService implements CatalogApi {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async getProducts(productIds: readonly string[]): Promise<ProductSnapshot[]> {
    if (productIds.length === 0) return [];
    const products = await this.products.findByIds([...new Set(productIds)]);
    return products.map((p) => ({ productId: p.id, name: p.name, priceKopecks: p.price.kopecks, stock: p.stock }));
  }

  reserveStock(items: readonly StockItem[]): Promise<ReservedItem[]> {
    return this.tx.run(async () => {
      const quantities = mergeItems(items);
      // Блокируем строки в порядке id, чтобы конкурентные заказы не взаимоблокировались.
      const products = await this.products.findByIds([...quantities.keys()], { forUpdate: true });
      const byId = new Map(products.map((p) => [p.id, p]));
      const now = this.clock.now();
      const reserved: ReservedItem[] = [];
      for (const [productId, quantity] of quantities) {
        const product = byId.get(productId);
        if (!product) {
          throw new NotFoundError(`Товар ${productId} не найден`, 'PRODUCT_NOT_FOUND');
        }
        product.reserve(quantity, now);
        reserved.push({ productId, name: product.name, unitPriceKopecks: product.price.kopecks, quantity });
      }
      for (const product of products) {
        await this.products.save(product);
      }
      return reserved;
    });
  }

  releaseStock(items: readonly StockItem[]): Promise<void> {
    return this.tx.run(async () => {
      const quantities = mergeItems(items);
      const products = await this.products.findByIds([...quantities.keys()], { forUpdate: true });
      const now = this.clock.now();
      // Товар мог быть удалён из каталога — тогда возвращать некуда, пропускаем.
      for (const product of products) {
        product.release(quantities.get(product.id) ?? 0, now);
        await this.products.save(product);
      }
    });
  }
}
