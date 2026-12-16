import { Request, Response } from 'express';
import { currentActor } from '../../../../shared/presentation/http/auth';
import { ValidationError } from '../../../../shared/domain/errors';
import {
  intQuery,
  optionalInt,
  optionalUuidQuery,
  requireInt,
  requireString,
  requireUuidParam,
} from '../../../../shared/presentation/http/validate';
import { PayOrderByCard } from '../../application/use-cases/pay-order';
import { CapturePaypalPayment, InitiatePaypalPayment } from '../../application/use-cases/paypal-payments';
import { GetPayment, ListPayments } from '../../application/use-cases/payment-queries';

export class PaymentsController {
  constructor(
    private readonly payOrderByCard: PayOrderByCard,
    private readonly initiatePaypalPayment: InitiatePaypalPayment,
    private readonly capturePaypalPayment: CapturePaypalPayment,
    private readonly listPayments: ListPayments,
    private readonly getPayment: GetPayment,
  ) {}

  /**
   * Step 1 for both methods — the buyer picks the payment method and (optionally)
   * the part amount (`amountMinor`; default — the whole remaining).
   * card: charge synchronously; paypal: create an approval session.
   */
  pay = async (req: Request, res: Response): Promise<void> => {
    const actor = currentActor(req);
    const orderId = requireUuidParam(req, 'orderId');
    const body = req.body as Record<string, unknown>;
    const method = requireString(body, 'method', { max: 20 });
    const amountMinor = optionalInt(body, 'amountMinor', { min: 1 });

    if (method === 'card') {
      const card = body.card;
      if (typeof card !== 'object' || card === null || Array.isArray(card)) {
        throw new ValidationError('Field "card" must be an object when method is "card"');
      }
      const cardBody = card as Record<string, unknown>;
      const payment = await this.payOrderByCard.execute({
        actor,
        orderId,
        amountMinor,
        card: {
          number: requireString(cardBody, 'number', { min: 12, max: 25 }),
          expMonth: requireInt(cardBody, 'expMonth', { min: 1, max: 12 }),
          expYear: requireInt(cardBody, 'expYear', { min: 0, max: 9999 }),
          cvv: requireString(cardBody, 'cvv', { min: 3, max: 4 }),
        },
      });
      res.status(201).json(payment);
      return;
    }

    if (method === 'paypal') {
      const output = await this.initiatePaypalPayment.execute({ actor, orderId, amountMinor });
      res.status(201).json(output);
      return;
    }

    throw new ValidationError('Field "method" must be "card" or "paypal"');
  };

  /** Step 2 for PayPal: the buyer "returned" from PayPal after approving. */
  capturePaypal = async (req: Request, res: Response): Promise<void> => {
    const payment = await this.capturePaypalPayment.execute({
      actor: currentActor(req),
      paymentId: requireUuidParam(req, 'paymentId'),
    });
    res.status(200).json(payment);
  };

  /** Own payments for customers/managers; all payments for support/admin. */
  list = async (req: Request, res: Response): Promise<void> => {
    const payments = await this.listPayments.execute(currentActor(req), {
      limit: intQuery(req, 'limit', { fallback: 20, min: 1, max: 100 }),
      offset: intQuery(req, 'offset', { fallback: 0, min: 0, max: 1_000_000 }),
      orderId: optionalUuidQuery(req, 'orderId'),
      userId: optionalUuidQuery(req, 'userId'),
    });
    res.status(200).json(payments);
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const payment = await this.getPayment.execute(currentActor(req), requireUuidParam(req, 'id'));
    res.status(200).json(payment);
  };
}
