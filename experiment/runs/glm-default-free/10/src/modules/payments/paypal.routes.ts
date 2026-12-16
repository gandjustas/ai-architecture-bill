import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { formatAmount } from '../../lib/currency';
import { HttpError } from '../../lib/errors';
import { getPaypalPaymentByToken, resolvePaypalApproval } from '../orders/order.service';

/**
 * «Сайт PayPal» для тестового флоу: покупатель по approvalUrl попадает сюда,
 * подтверждает или отклоняет платёж — как в реальном redirect-флоу PayPal.
 * Эндпоинт публичный: секретом является сам токен из ссылки.
 */
export const paypalRouter = Router();

paypalRouter.get(
  '/mock/:token',
  asyncHandler(async (req, res) => {
    const token = req.params.token;
    if (typeof token !== 'string' || token.length < 10) {
      throw new HttpError(400, 'Некорректный токен платежа');
    }

    const decision = req.query.decision;
    if (decision !== 'approve' && decision !== 'cancel') {
      // Без решения показываем «страницу PayPal» с двумя действиями.
      const payment = await getPaypalPaymentByToken(token);
      res.type('html').send(
        `<!doctype html>
<html lang="ru">
<head><meta charset="utf-8"><title>PayPal (заглушка)</title></head>
<body style="font-family: sans-serif; max-width: 480px; margin: 40px auto;">
  <h1>PayPal <small>(тестовая заглушка)</small></h1>
  <p>Платёж <code>${payment.transactionId ?? ''}</code></p>
  <p>Сумма: <b>${formatAmount(payment.amountMinor, payment.currency)}</b></p>
  <p>Статус: <b>${payment.status}</b></p>
  <p>
    <a href="?decision=approve">Подтвердить платёж</a> ·
    <a href="?decision=cancel">Отменить платёж</a>
  </p>
  <p style="color: #666;">Подтверждение на этой странице — аналог входа в аккаунт PayPal
  и согласия с платежом. После подтверждения выполните capture:
  <code>POST /api/orders/${payment.orderId}/paypal/capture</code>.</p>
</body>
</html>`,
      );
      return;
    }

    const payment = await resolvePaypalApproval(token, decision);
    res.json({
      payment,
      message:
        decision === 'approve'
          ? `Платёж подтверждён. Завершите оплату: POST /api/orders/${payment.orderId}/paypal/capture`
          : 'Платёж отклонён покупателем. Заказ можно оплатить другим способом.',
    });
  }),
);
