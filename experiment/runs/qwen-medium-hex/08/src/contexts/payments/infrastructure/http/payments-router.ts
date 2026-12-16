import { Router } from 'express';
import { ValidationError } from '../../../../shared/domain/errors';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import {
  readBody,
  readObject,
  readPositiveInt,
  readString,
} from '../../../../shared/infrastructure/http/body';
import { Payment } from '../../domain/payment';
import { ListOrderPayments } from '../../application/use-cases/list-order-payments';
import { PayOrderByCard } from '../../application/use-cases/pay-order';
import { PayOrderViaPayPal } from '../../application/use-cases/pay-order-via-paypal';

export interface PaymentsRouterDeps {
  payOrderByCard: PayOrderByCard;
  payOrderViaPayPal: PayOrderViaPayPal;
  listOrderPayments: ListOrderPayments;
}

export function paymentsRouter(deps: PaymentsRouterDeps): Router {
  const router = Router();

  router.post(
    '/orders/:id/pay',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const method = readString(body, 'method');
      const orderId = req.params.id;
      const userId = currentAuth(req).userId;
      const amountKopecks = readPositiveInt(body, 'amountKopecks');

      let payment: Payment;
      if (method === 'card') {
        const card = readObject(body, 'card');
        payment = await deps.payOrderByCard.execute({
          orderId,
          userId,
          amountKopecks,
          card: {
            number: readString(card, 'number'),
            expiry: readString(card, 'expiry'),
            cvv: readString(card, 'cvv'),
          },
        });
      } else if (method === 'paypal') {
        payment = await deps.payOrderViaPayPal.execute({
          orderId,
          userId,
          amountKopecks,
          payerAccount: readString(body, 'payerAccount'),
        });
      } else {
        throw new ValidationError(`Unknown payment method "${method}"`);
      }
      res.status(payment.status === 'succeeded' ? 201 : 402).json(payment);
    })
  );

  router.get(
    '/orders/:id/payments',
    asyncHandler(async (req, res) => {
      const payments = await deps.listOrderPayments.execute({
        orderId: req.params.id,
        ...currentAuth(req),
      });
      res.json(payments);
    })
  );

  return router;
}
