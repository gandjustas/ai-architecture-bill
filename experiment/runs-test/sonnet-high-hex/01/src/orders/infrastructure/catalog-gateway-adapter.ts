import { CatalogApi } from '../../catalog';
import { CatalogGateway } from '../application/ports';

/**
 * Anti-corruption adapter: translates the orders context's CatalogGateway port
 * into calls to the catalog context's public API.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  findProducts(ids: string[]) {
    return this.catalog.findProducts(ids);
  }

  reserveStock(lines: { productId: string; quantity: number }[]) {
    return this.catalog.reserveStock(lines);
  }

  releaseStock(lines: { productId: string; quantity: number }[]) {
    return this.catalog.releaseStock(lines);
  }
}
