import { Actor, requireAdmin } from '../../shared/domain/actor';
import { notFound, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { Product, validateDraft, ProductDraft } from '../domain/Product';
import { ProductRepository, StockItem } from './ports';

export class CreateProduct {
  constructor(private repo: ProductRepository, private ids: IdGenerator, private clock: Clock) {}
  async execute(actor: Actor, input: unknown): Promise<Product> {
    requireAdmin(actor);
    const d = validateDraft(input) as ProductDraft;
    const p: Product = { id: this.ids.next(), ...d, createdAt: this.clock.now() };
    await this.repo.create(p);
    return p;
  }
}

export class UpdateProduct {
  constructor(private repo: ProductRepository) {}
  async execute(actor: Actor, id: string, input: unknown): Promise<Product> {
    requireAdmin(actor);
    const patch = validateDraft(input, true);
    if (Object.keys(patch).length === 0) throw validation('nothing to update');
    const p = await this.repo.update(id, patch);
    if (!p) throw notFound('product not found');
    return p;
  }
}

export class ListProducts {
  constructor(private repo: ProductRepository) {}
  execute(): Promise<Product[]> { return this.repo.list(); }
}

export class GetProduct {
  constructor(private repo: ProductRepository) {}
  async execute(id: string): Promise<Product> {
    const p = await this.repo.findById(id);
    if (!p) throw notFound('product not found');
    return p;
  }
}

/** Public API of the catalog context for other contexts (consumed through adapters). */
export class StockService {
  constructor(private repo: ProductRepository) {}
  findProducts(ids: string[]): Promise<Product[]> { return this.repo.findByIds(ids); }
  reserve(items: StockItem[]): Promise<string[]> { return this.repo.reserve(items); }
  release(items: StockItem[]): Promise<void> { return this.repo.release(items); }
}
