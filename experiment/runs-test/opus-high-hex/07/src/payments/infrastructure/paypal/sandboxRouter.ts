import { Router, type ErrorRequestHandler } from 'express';
import { PaypalApiError, type StubPaypalApi } from './StubPaypalApi';

/**
 * HTTP-«песочница» заглушки PayPal: имитирует страницу, на которой покупатель
 * подтверждает или отменяет оплату. Не часть API магазина — монтируется только
 * вместе со StubPaypalApi.
 */
export function paypalSandboxRouter(api: StubPaypalApi): Router {
  const router = Router();

  router.get('/checkoutnow', async (req, res) => {
    const token = String(req.query.token ?? '');
    res.json(await api.getOrder(token));
  });

  router.post('/checkoutnow/approve', (req, res) => {
    const token = String(req.body?.token ?? '');
    const payerEmail = String(req.body?.payerEmail ?? 'buyer@paypal.test');
    res.json(api.approve(token, payerEmail));
  });

  router.post('/checkoutnow/cancel', (req, res) => {
    res.json(api.cancel(String(req.body?.token ?? '')));
  });

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof PaypalApiError) {
      res.status(error.httpStatus).json({ name: error.issue, message: error.message });
      return;
    }
    next(error);
  };
  router.use(onError);

  return router;
}
