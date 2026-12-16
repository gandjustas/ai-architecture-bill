import { RequestHandler, Router } from 'express';
import { asyncHandler, principalOf } from '../../../shared/http/http';
import { asObject, optionalInt, requiredInt, requiredString, uuidParam } from '../../../shared/http/validation';
import { ValidationError } from '../../../shared/kernel/errors';
import { GetPayment, ListPayments, PayOrder } from '../../application/PayOrder';
import { PaymentMethodInput } from '../../domain/PaymentInstrument';

export interface PaymentsControllerDeps {
  payOrder: PayOrder;
  getPayment: GetPayment;
  listPayments: ListPayments;
  auth: RequestHandler;
}

/** HTTP-адаптер платежей. Отклонённый платёж отдаётся со статусом 402. */
export function createPaymentsRouter(deps: PaymentsControllerDeps): Router {
  const router = Router();
  router.use(deps.auth);

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const orderId = uuidParam(requiredString(body, 'orderId'), 'orderId');
      const method = requiredString(body, 'method');
      // Необязательная сумма платежа (оплата частями); без неё платится весь остаток заказа
      const amountKopecks = optionalInt(body, 'amountKopecks');

      let input: PaymentMethodInput;
      if (method === 'card') {
        const card = asObject(body.card, 'card');
        input = {
          method: 'card',
          card: {
            number: requiredString(card, 'number'),
            expMonth: requiredInt(card, 'expMonth'),
            expYear: requiredInt(card, 'expYear'),
            cvc: requiredString(card, 'cvc'),
          },
        };
      } else if (method === 'paypal') {
        const paypal = asObject(body.paypal, 'paypal');
        input = { method: 'paypal', paypal: { payerEmail: requiredString(paypal, 'payerEmail') } };
      } else {
        throw new ValidationError('method must be "card" or "paypal"');
      }

      const payment = await deps.payOrder.execute(principalOf(res), { orderId, amountKopecks, ...input });
      res.status(payment.status === 'SUCCEEDED' ? 201 : 402).json(payment);
    }),
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const orderId = req.query.orderId === undefined ? undefined : uuidParam(req.query.orderId, 'orderId');
      res.json(await deps.listPayments.execute(principalOf(res), { orderId }));
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getPayment.execute(principalOf(res), uuidParam(req.params.id, 'id')));
    }),
  );

  return router;
}
