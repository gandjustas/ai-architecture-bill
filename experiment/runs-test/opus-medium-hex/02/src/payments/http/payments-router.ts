import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { CapturePayPalPayment, PaymentDto, PayOrder } from '../application/pay-order';

const STATUS: Record<string, number> = { succeeded: 201, pending: 202, declined: 402 };
const statusOf = (p: PaymentDto) => STATUS[p.status] ?? 200;

export function paymentsRouter(deps: { pay: PayOrder; capturePayPal: CapturePayPalPayment; auth: RequestHandler }): Router {
  const r = Router();

  /** Body: { method: "card" | "paypal", ...card fields | payerEmail }. Method defaults to "card". */
  r.post('/orders/:id/pay', deps.auth, async (req, res) => {
    const body = req.body ?? {};
    const payment = await deps.pay.execute(actorOf(res), String(req.params.id), {
      method: body.method,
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

  return r;
}
