import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { PayOrder } from '../application/pay-order';

export function paymentsRouter(deps: { pay: PayOrder; auth: RequestHandler }): Router {
  const r = Router();

  r.post('/orders/:id/pay', deps.auth, async (req, res) => {
    const body = req.body ?? {};
    const payment = await deps.pay.execute(actorOf(res), String(req.params.id), {
      cardNumber: body.cardNumber,
      expMonth: body.expMonth,
      expYear: body.expYear,
      cvc: body.cvc,
    });
    res.status(payment.status === 'succeeded' ? 201 : 402).json(payment);
  });

  return r;
}
