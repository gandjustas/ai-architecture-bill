import { IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor, isAdmin } from '../../shared/domain/actor';
import { forbidden, notFound, validation } from '../../shared/domain/errors';
import { Product } from '../domain/product';
import { ProductRepository } from '../domain/product-repository';
import { CatalogApi, ProductInfo, ReservedLine, StockLine } from './catalog-api';

export interface ProductDto {
  id: string;
  name: string;
  priceKopecks: number;
  currency: string;
  stock: number;
}

const toDto = (p: Product): ProductDto => ({
  id: p.id,
  name: p.name,
  priceKopecks: p.priceKopecks,
  currency: p.currency,
  stock: p.stock,
});

function requireAdmin(actor: Actor): void {
  if (!isAdmin(actor)) throw forbidden('administrator role required');
}

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}
  async execute(): Promise<ProductDto[]> {
    return (await this.products.list()).map(toDto);
  }
}

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}
  async execute(id: string): Promise<ProductDto> {
    const product = await this.products.findById(id);
    if (!product) throw notFound('product not found');
    return toDto(product);
  }
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
  ) {}

  async execute(actor: Actor, cmd: { name: unknown; priceKopecks: unknown; currency?: unknown; stock: unknown }): Promise<ProductDto> {
    requireAdmin(actor);
    const product = Product.create({ id: this.ids.next(), ...cmd });
    await this.products.save(product);
    return toDto(product);
  }
}

export class UpdateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
  ) {}

  async execute(actor: Actor, id: string, cmd: { stock?: unknown; priceKopecks?: unknown; currency?: unknown }): Promise<ProductDto> {
    requireAdmin(actor);
    return this.tx.run(async () => {
      const [product] = await this.products.findByIdsForUpdate([id]);
      if (!product) throw notFound('product not found');
      if (cmd.stock !== undefined) product.changeStock(cmd.stock);
      if (cmd.priceKopecks !== undefined || cmd.currency !== undefined) {
        product.changePrice(cmd.priceKopecks ?? product.priceKopecks, cmd.currency);
      }
      await this.products.save(product);
      return toDto(product);
    });
  }
}

/** Implementation of the catalog's published interface. */
export class CatalogService implements CatalogApi {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
  ) {}

  async getProducts(productIds: string[]): Promise<ProductInfo[]> {
    const products = await this.products.findByIds([...new Set(productIds)]);
    return products.map((p) => ({
      productId: p.id,
      name: p.name,
      priceKopecks: p.priceKopecks,
      currency: p.currency,
      stock: p.stock,
    }));
  }

  reserveStock(lines: StockLine[]): Promise<ReservedLine[]> {
    return this.tx.run(async () => {
      const byId = await this.lock(lines);
      const reserved = lines.map((line) => {
        const product = byId.get(line.productId)!;
        product.reserve(line.quantity);
        return {
          productId: product.id,
          name: product.name,
          unitPriceKopecks: product.priceKopecks,
          currency: product.currency,
          quantity: line.quantity,
        };
      });
      for (const product of byId.values()) await this.products.save(product);
      return reserved;
    });
  }

  releaseStock(lines: StockLine[]): Promise<void> {
    return this.tx.run(async () => {
      const byId = await this.lock(lines);
      for (const line of lines) byId.get(line.productId)!.release(line.quantity);
      for (const product of byId.values()) await this.products.save(product);
    });
  }

  private async lock(lines: StockLine[]): Promise<Map<string, Product>> {
    const ids = [...new Set(lines.map((l) => l.productId))];
    if (ids.length !== lines.length) throw validation('duplicate product lines');
    const products = await this.products.findByIdsForUpdate(ids);
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const id of ids) if (!byId.has(id)) throw notFound(`product ${id} not found`);
    return byId;
  }
}
