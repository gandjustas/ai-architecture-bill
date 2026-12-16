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
  // Payment views: own for customers/managers, all for support/admin
  // (role-based visibility is enforced in the use cases). No refunds here:
  // refunds are triggered only by order cancellation.
  router.get('/payments', deps.requireAuth, asyncHandler(deps.controller.list));
  router.get('/payments/:id', deps.requireAuth, asyncHandler(deps.controller.get));
  return router;
}
