import { Money } from '../../shared/domain/money';
import { CatalogApi } from '../../catalog/contracts';
import { CatalogGateway, CatalogProduct, ReservedProduct } from '../application/ports';
import { CartItem } from '../domain/cart';

/** Исходящий адаптер: переводит порт CatalogGateway в публичный контракт контекста catalog. */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  async findProducts(productIds: readonly string[]): Promise<CatalogProduct[]> {
    const snapshots = await this.catalog.getProducts(productIds);
    return snapshots.map((s) => ({ productId: s.productId, name: s.name, price: Money.fromDto(s.price), stock: s.stock }));
  }

  async reserve(items: readonly CartItem[]): Promise<ReservedProduct[]> {
    const reserved = await this.catalog.reserveStock(items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
    return reserved.map((r) => ({
      productId: r.productId,
      name: r.name,
      unitPrice: Money.fromDto(r.unitPrice),
      quantity: r.quantity,
    }));
  }

  async release(items: readonly CartItem[]): Promise<void> {
    await this.catalog.releaseStock(items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
  }
}
