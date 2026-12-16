import { Router } from 'express';
import type { FakePayPalApi } from './FakePayPalApi';
import { PayPalApiError } from './PayPalOrdersApi';

/**
 * «Страница PayPal» для заглушки: сюда ведёт ссылка approvalUrl.
 *   GET /paypal-sandbox/checkoutnow?token=<id>                 — покупатель подтверждает оплату
 *   GET /paypal-sandbox/checkoutnow?token=<id>&action=decline  — подтверждает, но списание будет отклонено
 *   GET /paypal-sandbox/checkoutnow?token=<id>&action=cancel   — покупатель отказывается
 * После действия покупатель перенаправляется на return_url / cancel_url магазина.
 * Это часть имитации внешней системы, а не API магазина.
 */
export function createPayPalSandboxRouter(api: FakePayPalApi): Router {
  const router = Router();

  router.get('/checkoutnow', (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const action = typeof req.query.action === 'string' ? req.query.action : 'approve';
    const email = typeof req.query.email === 'string' && req.query.email ? req.query.email : 'sandbox-buyer@example.com';
    try {
      const location =
        action === 'cancel'
          ? api.cancel(token)
          : api.approve(token, { payerEmail: email, declineOnCapture: action === 'decline' });
      res.redirect(302, location);
    } catch (error) {
      if (error instanceof PayPalApiError) {
        res.status(error.httpStatus).json({ name: error.errorName, details: [{ issue: error.issue }] });
        return;
      }
      throw error;
    }
  });

  return router;
}
