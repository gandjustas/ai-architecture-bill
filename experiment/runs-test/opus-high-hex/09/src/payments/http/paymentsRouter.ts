import { Router, type RequestHandler } from 'express';
import { ValidationError } from '../../shared/domain/errors';
import { currentActor, param } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import {
  PAYMENT_METHODS,
  type CompleteWalletPayment,
  type GetPayment,
  type ListPayments,
  type PaymentMethodInput,
  type PayOrder,
} from '../application';

export interface PaymentsHttpDeps {
  payOrder: PayOrder;
  completeWalletPayment: CompleteWalletPayment;
  getPayment: GetPayment;
  listPayments: ListPayments;
  requireAuth: RequestHandler;
}

function parsePaymentMethod(body: Body): PaymentMethodInput {
  // Без явного выбора — карта (обратная совместимость с первой версией API).
  const method = body.optionalString('method') ?? 'card';
  // Сумма части оплаты; не указана — весь остаток заказа.
  const amountKopecks = body.optionalInteger('amountKopecks');
  switch (method) {
    case 'card':
      return {
        method,
        amountKopecks,
        card: {
          number: body.string('cardNumber'),
          expMonth: body.integer('expMonth'),
          expYear: body.integer('expYear'),
          cvc: body.string('cvc'),
          holder: body.optionalString('cardHolder'),
        },
      };
    case 'paypal':
      return { method, amountKopecks, returnUrl: body.optionalString('returnUrl'), cancelUrl: body.optionalString('cancelUrl') };
    default:
      throw new ValidationError('invalid_payment_method', `method must be one of: ${PAYMENT_METHODS.join(', ')}`, {
        field: 'method',
      });
  }
}

export function paymentsRouter(deps: PaymentsHttpDeps): Router {
  const router = Router();
  const auth = deps.requireAuth;

  /** Оплата заказа выбранным способом: card — сразу, paypal — возвращает approvalUrl. */
  router.post('/orders/:id/payment', auth, async (req, res) => {
    const input = parsePaymentMethod(new Body(req.body));
    res.status(201).json(await deps.payOrder.execute(currentActor(res), param(req, 'id'), input));
  });

  /** Покупатель вернулся из PayPal после подтверждения — списываем деньги. */
  router.post('/payments/:id/capture', auth, async (req, res) => {
    res.json(await deps.completeWalletPayment.execute(currentActor(res), param(req, 'id')));
  });

  /** Покупатель видит свои платежи, поддержка и администратор — все. Фильтры: orderId, status, method. */
  router.get('/payments', auth, async (req, res) => {
    const query = (name: string) => (typeof req.query[name] === 'string' ? (req.query[name] as string) : undefined);
    res.json(
      await deps.listPayments.execute(currentActor(res), {
        orderId: query('orderId'),
        status: query('status'),
        method: query('method'),
      }),
    );
  });

  router.get('/payments/:id', auth, async (req, res) => {
    res.json(await deps.getPayment.execute(currentActor(res), param(req, 'id')));
  });

  return router;
}
