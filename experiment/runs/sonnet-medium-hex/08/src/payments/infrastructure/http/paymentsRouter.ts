import { RequestHandler, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors';
import { actorOf, asyncHandler, int, str } from '../../../shared/infrastructure/http/http';
import { PayOrder } from '../../application/use-cases/PayOrder';
import { ListPayments, RefundPaymentManually } from '../../application/use-cases/paymentQueries';

export function createPaymentsRouter(
  uc: { pay: PayOrder; list: ListPayments; refund: RefundPaymentManually },
  auth: RequestHandler,
): Router {
  const r = Router();

  // POST /orders/:id/pay
  //   amountKopecks? - часть заказа (по умолчанию весь остаток); можно платить несколькими платежами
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
    const amountKopecks = b.amountKopecks === undefined ? undefined : int(b.amountKopecks, 'amountKopecks');
    res.json(await uc.pay.execute(actorOf(req), { orderId: req.params.id, method, details, amountKopecks }));
  }));

  // GET /payments - свои платежи; поддержка и администратор видят все
  r.get('/payments', auth, asyncHandler(async (req, res) => { res.json(await uc.list.execute(actorOf(req))); }));

  // POST /orders/:id/refund - ручной возврат (только администратор)
  r.post('/orders/:id/refund', auth, asyncHandler(async (req, res) => {
    await uc.refund.execute(actorOf(req), req.params.id, str(req.body?.reason, 'reason'));
    res.status(202).json({ status: 'refund_requested' });
  }));

  return r;
}
