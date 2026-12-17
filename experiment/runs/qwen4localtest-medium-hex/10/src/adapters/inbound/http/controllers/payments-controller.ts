import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';

/**
 * Inbound adapter: HTTP controller for the payments context.
 *
 * Support staff (and administrators) can list payments here. There is no
 * refund endpoint by design: refunds happen only through cancelling an
 * order, which support staff cannot do.
 */
export function createPaymentsRouter(container: Container): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await container.payments.listPayments.execute(req.actor!));
    }),
  );

  return router;
}