import { Router } from 'express';
import type { RequestHandler } from 'express';
import { bodyObject } from '../../../http/body.js';
import { actor, requireRole } from '../../../http/security.js';
import { AppError } from '../../../shared/errors.js';
import { uuid } from '../../../shared/values.js';
import type { OrderScope } from '../application/ports.js';
import type { CartUseCases, OrderUseCases } from '../application/use-cases.js';

export function cartRouter(carts: CartUseCases, authenticated: RequestHandler): Router {
  const router = Router();
  router.use(authenticated, requireRole('buyer'));

  router.get('/', async (_request, response) => {
    response.json(await carts.get(actor(response).id));
  });

  router.put('/items/:productId', async (request, response) => {
    const { quantity } = bodyObject(request.body);
    await carts.setItem(actor(response).id, uuid(request.params.productId), quantity);
    response.status(204).end();
  });

  router.delete('/items/:productId', async (request, response) => {
    await carts.setItem(actor(response).id, uuid(request.params.productId), 0);
    response.status(204).end();
  });

  return router;
}

function orderScope(user: { id: string; role: 'buyer' | 'admin' }): OrderScope {
  return user.role === 'admin' ? { all: true } : { buyerId: user.id };
}

export function ordersRouter(orders: OrderUseCases, authenticated: RequestHandler): Router {
  const router = Router();
  router.use(authenticated);
  const buyerOnly = requireRole('buyer');

  router.get('/', async (_request, response) => {
    response.json(await orders.list(orderScope(actor(response))));
  });

  router.get('/:orderId', async (request, response) => {
    response.json(await orders.get(uuid(request.params.orderId), orderScope(actor(response))));
  });

  router.post('/', buyerOnly, async (_request, response) => {
    response.status(201).json(await orders.checkout(actor(response).id));
  });

  router.post('/:orderId/pay', buyerOnly, async (request, response) => {
    const { cardToken } = bodyObject(request.body);
    if (typeof cardToken !== 'string') {
      throw new AppError('INVALID_INPUT', 'Provide a card token');
    }
    response.json(await orders.pay(uuid(request.params.orderId), actor(response).id, cardToken));
  });

  router.post('/:orderId/cancel', buyerOnly, async (request, response) => {
    response.json(await orders.cancel(uuid(request.params.orderId), actor(response).id));
  });

  return router;
}
