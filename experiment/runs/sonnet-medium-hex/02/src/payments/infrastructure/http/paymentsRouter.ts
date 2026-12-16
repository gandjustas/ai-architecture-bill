import { RequestHandler, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors';
import { actorOf, asyncHandler, int, str } from '../../../shared/infrastructure/http/http';
import { PayOrder } from '../../application/use-cases/PayOrder';

export function createPaymentsRouter(uc: { pay: PayOrder }, auth: RequestHandler): Router {
  const r = Router();

  // POST /orders/:id/pay
  //   { method: "card",   card:   { number, expMonth, expYear, cvc } }
  //   { method: "paypal", paypal: { payerEmail } }
  r.post('/orders/:id/pay', auth, asyncHandler(async (req, res) => {
    const b = req.body ?? {};
    const method = str(b.method ?? 'card', 'method');
    let details: unknown;
    if (method === 'card') {
      const c = b.card ?? {};
      details = {
        number: str(c.number, 'card.number'), expMonth: int(c.expMonth, 'card.expMonth'),
        expYear: int(c.expYear, 'card.expYear'), cvc: str(c.cvc, 'card.cvc'),
      };
    } else if (method === 'paypal') {
      details = { payerEmail: str(b.paypal?.payerEmail, 'paypal.payerEmail') };
    } else {
      throw new ValidationError('method: ожидается "card" или "paypal"');
    }
    res.json(await uc.pay.execute(actorOf(req), { orderId: req.params.id, method, details }));
  }));

  return r;
}
