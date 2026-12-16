import { RequestHandler, Router } from 'express';
import { principalOf } from '../../../infrastructure/http/http-support';
import { GetPayment, ListPayments } from '../../application/payment-queries';

/**
 * Driving adapter: read-only HTTP view of payments for staff (support, administrators).
 * There is deliberately no refund endpoint: refunds only happen when an order is cancelled.
 */
export function createPaymentsRouter(
  useCases: { list: ListPayments; get: GetPayment },
  authenticated: RequestHandler,
): Router {
  const router = Router();
  router.use('/payments', authenticated);

  router.get('/payments', async (req, res) => {
    const orderId = typeof req.query.orderId === 'string' ? req.query.orderId : undefined;
    res.json(await useCases.list.execute(principalOf(res), { orderId }));
  });

  router.get('/payments/:id', async (req, res) => {
    res.json(await useCases.get.execute(principalOf(res), String(req.params.id)));
  });

  return router;
}
