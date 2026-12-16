import { Router } from 'express';
import type { RequestHandler } from 'express';
import { bodyObject } from '../../../http/body.js';
import { requireRole } from '../../../http/security.js';
import { AppError } from '../../../shared/errors.js';
import { uuid } from '../../../shared/values.js';
import type { CatalogUseCases } from '../application/use-cases.js';
import type { Product } from '../domain/product.js';

function productJson(product: Product) {
  return product.currency === 'RUB' ? { ...product, priceKopecks: product.priceMinor } : product;
}

export function catalogRouter(catalog: CatalogUseCases, authenticated: RequestHandler): Router {
  const router = Router();

  router.get('/', async (_request, response) => {
    response.json((await catalog.list()).map(productJson));
  });

  router.get('/:productId', async (request, response) => {
    response.json(productJson(await catalog.get(uuid(request.params.productId))));
  });

  router.post('/', authenticated, requireRole('admin'), async (request, response) => {
    const {
      name, priceKopecks, priceMinor = priceKopecks,
      currency = priceKopecks === undefined ? undefined : 'RUB', stock,
    } = bodyObject(request.body);
    if (priceKopecks !== undefined) {
      if (currency !== 'RUB') {
        throw new AppError('INVALID_INPUT', 'priceKopecks is only available for RUB');
      }
      if (priceMinor !== priceKopecks) {
        throw new AppError('INVALID_INPUT', 'priceMinor and priceKopecks must match');
      }
    }
    const product = await catalog.create(name, priceMinor, currency, stock);
    response.status(201).json(productJson(product));
  });

  return router;
}
