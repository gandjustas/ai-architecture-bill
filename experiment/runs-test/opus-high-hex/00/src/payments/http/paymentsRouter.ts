import { Router, type RequestHandler } from 'express';
import { currentActor, param } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import type { PayOrder } from '../application';

export interface PaymentsHttpDeps {
  payOrder: PayOrder;
  requireAuth: RequestHandler;
}

export function paymentsRouter(deps: PaymentsHttpDeps): Router {
  const router = Router();

  router.post('/orders/:id/payment', deps.requireAuth, async (req, res) => {
    const body = new Body(req.body);
    const payment = await deps.payOrder.execute(currentActor(res), param(req, 'id'), {
      number: body.string('cardNumber'),
      expMonth: body.integer('expMonth'),
      expYear: body.integer('expYear'),
      cvc: body.string('cvc'),
      holder: body.optionalString('cardHolder'),
    });
    res.status(201).json(payment);
  });

  return router;
}
