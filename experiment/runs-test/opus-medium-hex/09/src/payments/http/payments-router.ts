import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { CapturePayPalPayment, PaymentDto, PayOrder } from '../application/pay-order';
import { ViewPayments } from '../application/view-payments';

const STATUS: Record<string, number> = { succeeded: 201, pending: 202, declined: 402 };
const statusOf = (p: PaymentDto) => STATUS[p.status] ?? 200;

export function paymentsRouter(deps: { pay: PayOrder; capturePayPal: CapturePayPalPayment; view: ViewPayments; auth: RequestHandler }): Router {
  const r = Router();

  /** Body: { method: "card" | "paypal", amountKopecks? (part payment; default = outstanding), ...card fields | payerEmail }. */
  r.post('/orders/:id/pay', deps.auth, async (req, res) => {
    const body = req.body ?? {};
    const payment = await deps.pay.execute(actorOf(res), String(req.params.id), {
      method: body.method,
      amountKopecks: body.amountKopecks,
      cardNumber: body.cardNumber,
      expMonth: body.expMonth,
      expYear: body.expYear,
      cvc: body.cvc,
      payerEmail: body.payerEmail,
    });
    res.status(statusOf(payment)).json(payment);
  });

  /** Buyer returned from PayPal after approval: capture the funds. */
  r.post('/payments/:id/capture', deps.auth, async (req, res) => {
    const payment = await deps.capturePayPal.execute(actorOf(res), String(req.params.id));
    res.status(statusOf(payment)).json(payment);
  });

  /** All payments (support, admin); ?orderId=... narrows to one order. */
  r.get('/payments', deps.auth, async (req, res) => {
    const orderId = typeof req.query.orderId === 'string' ? req.query.orderId : undefined;
    const actor = actorOf(res);
    res.json(orderId ? await deps.view.listForOrder(actor, orderId) : await deps.view.listAll(actor));
  });

  /** Payments of one order: its customer, support, admin. */
  r.get('/orders/:id/payments', deps.auth, async (req, res) => {
    res.json(await deps.view.listForOrder(actorOf(res), String(req.params.id)));
  });

  return r;
}
