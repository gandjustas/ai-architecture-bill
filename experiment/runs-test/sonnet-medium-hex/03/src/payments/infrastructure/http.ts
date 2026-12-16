import { RequestHandler, Router } from 'express';
import { PayOrder } from '../application/useCases';
import { actorOf, wrap } from '../../shared/infrastructure/http';

export function paymentsRouter(auth: RequestHandler, pay: PayOrder): Router {
  const r = Router();
  r.post('/orders/:id/pay', auth, wrap(async (req, res) => {
    const p = await pay.execute(actorOf(res), String(req.params.id), req.body);
    res.status(201).json({ id: p.id, orderId: p.orderId, amountCents: p.amountCents, currency: p.currency, status: p.status, method: p.method, ...(p.method === 'card' ? { cardLast4: p.detail } : { payerEmail: p.detail }) });
  }));
  return r;
}
