import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../../../shared/presentation/http/async-handler';
import { PaymentsController } from './payments-controller';

export function buildPaymentsRoutes(deps: {
  controller: PaymentsController;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  // NOTE: this router is mounted BEFORE the orders router in the composition
  // root, so POST /orders/:orderId/payment is handled by the payments context.
  router.post('/orders/:orderId/payment', deps.requireAuth, asyncHandler(deps.controller.pay));
  // PayPal step 2: capture after the buyer approved (simulates the redirect
  // back from PayPal to the shop).
  router.post(
    '/payments/paypal/:paymentId/capture',
    deps.requireAuth,
    asyncHandler(deps.controller.capturePaypal),
  );
  return router;
}
