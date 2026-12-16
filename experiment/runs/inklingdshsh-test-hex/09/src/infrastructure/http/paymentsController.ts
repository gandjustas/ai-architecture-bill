import type { Request, Response } from 'express';
import type { PayOrder } from '../../contexts/payments/application/payOrder.js';
import type { GetOrderPayments } from '../../contexts/payments/application/getOrderPayments.js';

export interface PaymentsControllerDeps {
  payOrder: PayOrder;
  getOrderPayments: GetOrderPayments;
}

export function createPaymentsController(deps: PaymentsControllerDeps) {
  return {
    async pay(req: Request, res: Response): Promise<void> {
      const { payment } = await deps.payOrder.execute({
        orderId: String(req.params.id),
        userId: req.user!.id,
        method: req.body?.method,
        amountKopecks: req.body?.amountKopecks,
      });
      res.status(201).json({ payment });
    },

    async listForOrder(req: Request, res: Response): Promise<void> {
      const payments = await deps.getOrderPayments.execute(String(req.params.id), req.user!.id, req.user!.role, req.user!.region);
      res.json({ payments });
    },
  };
}
