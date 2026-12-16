import { Router } from 'express';
import type { RequestHandler } from 'express';
import { actor } from '../../../http/security.js';
import type { ListPayments } from '../application/list-payments.js';

export function paymentsRouter(payments: ListPayments, authenticated: RequestHandler): Router {
  const router = Router();

  router.get('/', authenticated, async (_request, response) => {
    response.json(await payments.execute(actor(response)));
  });

  return router;
}
