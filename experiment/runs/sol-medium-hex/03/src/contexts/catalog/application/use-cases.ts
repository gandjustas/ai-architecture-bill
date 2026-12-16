import { AppError } from '../../../shared/errors.js';
import { MAX_QUANTITY } from '../../../shared/values.js';
import { newProduct, reserveStock } from '../domain/product.js';
import type { Product } from '../domain/product.js';
import type {
  CatalogInventory, ProductRepository, ReservedItem, StockItem, StockRepository,
} from './ports.js';

export class CatalogUseCases {
  constructor(
    private readonly products: ProductRepository,
    private readonly nextId: () => string,
  ) {}

  list(): Promise<Product[]> {
    return this.products.list();
  }

  async get(id: string): Promise<Product> {
    const product = await this.products.find(id);
    if (!product) {
      throw new AppError('NOT_FOUND', 'Product not found');
    }
    return product;
  }

  async create(name: unknown, priceMinor: unknown, currency: unknown, stock: unknown): Promise<Product> {
    const product = newProduct(this.nextId(), name, priceMinor, currency, stock);
    await this.products.create(product);
    return product;
  }
}

export class ManageStock implements CatalogInventory {
  constructor(private readonly stock: StockRepository) {}

  async reserve(items: readonly StockItem[]): Promise<ReservedItem[]> {
    const reserved: ReservedItem[] = [];
    for (const { product, quantity } of await this.lock(items)) {
      await this.stock.setStock(product.id, reserveStock(product, quantity));
      reserved.push({
        productId: product.id,
        name: product.name,
        unitPriceMinor: product.priceMinor,
        currency: product.currency,
        quantity,
      });
    }
    return reserved;
  }

  async release(items: readonly StockItem[]): Promise<void> {
    for (const { product, quantity } of await this.lock(items)) {
      await this.stock.setStock(product.id, product.stock + quantity);
    }
  }

  private async lock(items: readonly StockItem[]): Promise<Array<{ product: Product; quantity: number }>> {
    const quantities = new Map<string, number>();
    for (const { productId, quantity } of items) {
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY || quantities.has(productId)) {
        throw new AppError('INVALID_INPUT', 'Stock operation requires distinct products and positive quantities');
      }
      quantities.set(productId, quantity);
    }
    const products = await this.stock.lockProducts([...quantities.keys()]);
    if (products.length !== quantities.size) {
      throw new AppError('CONFLICT', 'Product no longer exists');
    }
    return products.map(product => {
      const quantity = quantities.get(product.id);
      if (quantity === undefined) {
        throw new Error('Locked product was absent from stock operation');
      }
      return { product, quantity };
    });
  }
}
