import type { Router } from 'express';
import type { SqlExecutor } from '../platform/db/PgDatabase';
import type { Clock, IdGenerator, TransactionManager } from '../shared/application/ports';
import type { CatalogApi } from './api/CatalogApi';
import { CatalogFacade } from './application/CatalogFacade';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from './application/productUseCases';
import { ReleaseStock, ReserveStock } from './application/stockUseCases';
import { PgProductRepository } from './infrastructure/PgProductRepository';
import { createProductRouter } from './interface/http/productRoutes';

export interface CatalogModule {
  readonly router: Router;
  readonly api: CatalogApi;
}

/** Сборка контекста catalog: связывает порты с адаптерами. */
export function createCatalogModule(deps: {
  db: SqlExecutor;
  tx: TransactionManager;
  ids: IdGenerator;
  clock: Clock;
}): CatalogModule {
  const products = new PgProductRepository(deps.db);

  return {
    router: createProductRouter({
      listProducts: new ListProducts(products),
      getProduct: new GetProduct(products),
      createProduct: new CreateProduct(products, deps.ids, deps.clock),
      updateProduct: new UpdateProduct(products, deps.tx, deps.clock),
    }),
    api: new CatalogFacade(
      products,
      new ReserveStock(products, deps.tx, deps.clock),
      new ReleaseStock(products, deps.tx, deps.clock),
    ),
  };
}
