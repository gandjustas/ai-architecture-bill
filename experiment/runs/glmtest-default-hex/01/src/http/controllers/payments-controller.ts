import { Router } from 'express';
import { Payment } from '../../contexts/payments/domain/payment';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth } from '../middleware';

function toPaymentView(payment: Payment) {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    status: payment.status,
    amountKopecks: payment.amountKopecks,
    transactionId: payment.transactionId,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}

export function paymentsRouter(deps: HttpDeps): Router {
  const router = Router();
  router.use(requireAuth(deps.authenticate));

  router.post(
    '/orders/:id/payment',
    asyncHandler(async (req, res) => {
      const result = await deps.payOrder.execute(req.actor!, {
        orderId: req.params.id,
        method: req.body?.method,
        cardNumber: req.body?.cardNumber,
        paypalAccount: req.body?.paypalAccount,
      });
      res
        .status(201)
        .json({ payment: toPaymentView(result.payment), orderStatus: result.orderStatus });
    }),
  );

  router.get(
    '/orders/:id/payment',
    asyncHandler(async (req, res) => {
      const result = await deps.getOrderPayment.execute(req.actor!, req.params.id);
      res.status(200).json({ payment: toPaymentView(result.payment), orderStatus: result.orderStatus });
    }),
  );

  return router;
}
