import { Router } from 'express';
import { Payment } from '../../contexts/payments/domain/payment';
import { Refund } from '../../contexts/payments/domain/refund';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth } from '../middleware';

function toPaymentView(payment: Payment) {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    status: payment.status,
    amountMinorUnits: payment.amountMinorUnits,
    currency: payment.currency,
    transactionId: payment.transactionId,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}

function toRefundView(refund: Refund) {
  return {
    id: refund.id,
    orderId: refund.orderId,
    paymentId: refund.paymentId,
    method: refund.method,
    status: refund.status,
    amountMinorUnits: refund.amountMinorUnits,
    currency: refund.currency,
    reference: refund.reference,
    failureReason: refund.failureReason,
    reason: refund.reason,
    createdAt: refund.createdAt.toISOString(),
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

  router.get(
    '/orders/:id/refund',
    asyncHandler(async (req, res) => {
      const result = await deps.getOrderRefund.execute(req.actor!, req.params.id);
      res.status(200).json({ refund: toRefundView(result.refund), orderStatus: result.orderStatus });
    }),
  );

  return router;
}
