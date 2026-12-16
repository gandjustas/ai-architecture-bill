import { Request, Response } from 'express';
import { currentActor } from '../../../../shared/presentation/http/auth';
import { ValidationError } from '../../../../shared/domain/errors';
import { requireInt, requireString, requireUuidParam } from '../../../../shared/presentation/http/validate';
import { PayOrder } from '../../application/use-cases/pay-order';

export class PaymentsController {
  constructor(private readonly payOrder: PayOrder) {}

  pay = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as Record<string, unknown>;
    const card = body.card;
    if (typeof card !== 'object' || card === null || Array.isArray(card)) {
      throw new ValidationError('Field "card" must be an object');
    }
    const cardBody = card as Record<string, unknown>;
    const payment = await this.payOrder.execute({
      actor: currentActor(req),
      orderId: requireUuidParam(req, 'orderId'),
      card: {
        number: requireString(cardBody, 'number', { min: 12, max: 25 }),
        expMonth: requireInt(cardBody, 'expMonth', { min: 1, max: 12 }),
        expYear: requireInt(cardBody, 'expYear', { min: 0, max: 9999 }),
        cvv: requireString(cardBody, 'cvv', { min: 3, max: 4 }),
      },
    });
    res.status(201).json(payment);
  };
}
