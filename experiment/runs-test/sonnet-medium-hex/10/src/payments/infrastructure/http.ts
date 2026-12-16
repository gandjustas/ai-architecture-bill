import { RequestHandler, Router } from 'express';
import { ListPayments, PayOrder } from '../application/useCases';
import { notFound } from '../../shared/domain/errors';
import { actorOf, wrap } from '../../shared/infrastructure/http';

const present = (p: import('../domain/Payment').Payment) => ({
  id: p.id, orderId: p.orderId, userId: p.userId, amountCents: p.amountCents, currency: p.currency, region: p.region,
  status: p.status, method: p.method, detail: p.detail, failureReason: p.failureReason, createdAt: p.createdAt
});

export function paymentsRouter(auth: RequestHandler, pay: PayOrder, list: ListPayments): Router {
  const r = Router();
  r.get('/payments', auth, wrap(async (_req, res) => {
    res.json((await list.execute(actorOf(res))).map(present));
  }));
  r.get('/orders/:id/payments', auth, wrap(async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('order not found');
    res.json((await list.execute(actorOf(res), id)).map(present));
  }));
  r.post('/orders/:id/pay', auth, wrap(async (req, res) => {
    const { payment: p, order } = await pay.execute(actorOf(res), String(req.params.id), req.body);
    res.status(201).json({ order, id: p.id, orderId: p.orderId, amountCents: p.amountCents, currency: p.currency, status: p.status, method: p.method, ...(p.method === 'card' ? { cardLast4: p.detail } : { payerEmail: p.detail }) });
  }));
  return r;
}
