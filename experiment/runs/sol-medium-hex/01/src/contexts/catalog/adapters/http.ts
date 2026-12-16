import { Router } from 'express';
import type { RequestHandler } from 'express';
import { bodyObject } from '../../../http/body.js';
import { requireRole } from '../../../http/security.js';
import { uuid } from '../../../shared/values.js';
import type { CatalogUseCases } from '../application/use-cases.js';

export function catalogRouter(catalog: CatalogUseCases, authenticated: RequestHandler): Router {
  const router = Router();

  router.get('/', async (_request, response) => {
    response.json(await catalog.list());
  });

  router.get('/:productId', async (request, response) => {
    response.json(await catalog.get(uuid(request.params.productId)));
  });

  router.post('/', authenticated, requireRole('admin'), async (request, response) => {
    const { name, priceKopecks, stock } = bodyObject(request.body);
    response.status(201).json(await catalog.create(name, priceKopecks, stock));
  });

  return router;
}
