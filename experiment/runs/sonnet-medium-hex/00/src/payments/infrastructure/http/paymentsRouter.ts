import { RequestHandler, Router } from 'express';
import { actorOf, asyncHandler, int, str } from '../../../shared/infrastructure/http/http';
import { PayOrder } from '../../application/use-cases/PayOrder';

export function createPaymentsRouter(uc: { pay: PayOrder }, auth: RequestHandler): Router {
  const r = Router();

  // POST /orders/:id/pay  { card: { number, expMonth, expYear, cvc } }
  r.post('/orders/:id/pay', auth, asyncHandler(async (req, res) => {
    const c = req.body?.card ?? {};
    res.json(await uc.pay.execute(actorOf(req), {
      orderId: req.params.id,
      card: {
        number: str(c.number, 'card.number'),
        expMonth: int(c.expMonth, 'card.expMonth'),
        expYear: int(c.expYear, 'card.expYear'),
        cvc: str(c.cvc, 'card.cvc'),
      },
    }));
  }));

  return r;
}
