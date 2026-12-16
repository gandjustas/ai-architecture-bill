import { ForbiddenError, NotFoundError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/currency';
import { Actor, Clock, IdGenerator } from '../../../shared/domain/ports';
import { Product } from '../../domain/Product';
import { ProductRepository } from '../ports/ProductRepository';

export interface ProductDto {
  id: string; name: string; description: string; priceKopecks: number; currency: Currency; stock: number;
}
export const toProductDto = (p: Product): ProductDto => ({
  id: p.id, name: p.name, description: p.description, priceKopecks: p.priceKopecks, currency: p.currency, stock: p.stock,
});

const requireAdmin = (actor: Actor) => { if (actor.role !== 'admin') throw new ForbiddenError(); };

export class CreateProduct {
  constructor(private repo: ProductRepository, private ids: IdGenerator, private clock: Clock) {}
  async execute(actor: Actor, cmd: { name: string; description?: string; priceKopecks: number; currency: Currency; stock: number }) {
    requireAdmin(actor);
    const product = Product.create({
      id: this.ids.next(), name: cmd.name, description: cmd.description ?? '',
      priceKopecks: cmd.priceKopecks, currency: cmd.currency, stock: cmd.stock, createdAt: this.clock.now(),
    });
    await this.repo.insert(product);
    return toProductDto(product);
  }
}

export class UpdateProduct {
  constructor(private repo: ProductRepository) {}
  async execute(actor: Actor, id: string,
    changes: { name?: string; description?: string; priceKopecks?: number; stock?: number }) {
    requireAdmin(actor);
    const product = await this.repo.findById(id);
    if (!product) throw new NotFoundError('Товар не найден');
    product.update(changes);
    await this.repo.update(product);
    return toProductDto(product);
  }
}

export class ListProducts {
  constructor(private repo: ProductRepository) {}
  async execute(): Promise<ProductDto[]> { return (await this.repo.list()).map(toProductDto); }
}

export class GetProduct {
  constructor(private repo: ProductRepository) {}
  async execute(id: string): Promise<ProductDto> {
    const p = await this.repo.findById(id);
    if (!p) throw new NotFoundError('Товар не найден');
    return toProductDto(p);
  }
}

export interface StockItem { productId: string; quantity: number; }

/** Списание остатков. Должен вызываться внутри транзакции вызывающего контекста. */
export class ReserveStock {
  constructor(private repo: ProductRepository) {}
  async execute(items: StockItem[]): Promise<void> {
    const ids = [...new Set(items.map(i => i.productId))].sort(); // единый порядок блокировок
    const products = new Map((await this.repo.findByIdsForUpdate(ids)).map(p => [p.id, p]));
    for (const item of items) {
      const p = products.get(item.productId);
      if (!p) throw new NotFoundError(`Товар ${item.productId} не найден`);
      p.reserve(item.quantity);
    }
    for (const p of products.values()) await this.repo.update(p);
  }
}

/** Возврат остатков (отмена заказа). */
export class ReleaseStock {
  constructor(private repo: ProductRepository) {}
  async execute(items: StockItem[]): Promise<void> {
    const ids = [...new Set(items.map(i => i.productId))].sort();
    const products = new Map((await this.repo.findByIdsForUpdate(ids)).map(p => [p.id, p]));
    for (const item of items) products.get(item.productId)?.release(item.quantity);
    for (const p of products.values()) await this.repo.update(p);
  }
}
