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
    operationId: refund.operationId,
    orderId: refund.orderId,
    paymentId: refund.paymentId,
    method: refund.method,
    status: refund.status,
    amountMinorUnits: refund.amountMinorUnits,
    currency: refund.currency,
    reference: refund.reference,
    failureReason: refund.failureReason,
    reason: refund.reason,
    items: refund.items,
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
        amountMinorUnits: req.body?.amountMinorUnits,
      });
      res.status(201).json({
        payment: toPaymentView(result.payment),
        orderStatus: result.orderStatus,
        paidMinorUnits: result.paidMinorUnits,
        remainingMinorUnits: result.remainingMinorUnits,
      });
    }),
  );

  router.get(
    '/orders/:id/payment',
    asyncHandler(async (req, res) => {
      const result = await deps.getOrderPayment.execute(req.actor!, req.params.id);
      res.status(200).json({
        payments: result.payments.map(toPaymentView),
        paidMinorUnits: result.paidMinorUnits,
        totalMinorUnits: result.totalMinorUnits,
        orderStatus: result.orderStatus,
      });
    }),
  );

  router.get(
    '/orders/:id/refund',
    asyncHandler(async (req, res) => {
      const result = await deps.getOrderRefund.execute(req.actor!, req.params.id);
      res.status(200).json({
        refunds: result.refunds.map(toRefundView),
        refundedMinorUnits: result.refundedMinorUnits,
        orderStatus: result.orderStatus,
      });
    }),
  );

  router.post(
    '/orders/:id/refund',
    asyncHandler(async (req, res) => {
      const result = await deps.refundOrderItems.execute(req.actor!, {
        orderId: req.params.id,
        items: req.body?.items,
        reason: req.body?.reason,
      });
      res.status(201).json({
        refunds: result.refunds.map(toRefundView),
        refundAmountMinorUnits: result.refundAmountMinorUnits,
        items: result.items,
        orderStatus: result.orderStatus,
      });
    }),
  );

  return router;
}
