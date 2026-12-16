import { Request, Response } from 'express';
import { PayOrderUseCase } from '../../../application/payments/payOrder';
import { handle } from '../handle';

export class PaymentController {
  constructor(private readonly payOrder: PayOrderUseCase) {}

  pay = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const payment = await this.payOrder.execute({ orderId: req.params.orderId!, userId: user.id, role: user.role });
    res.json({ payment });
  });
}
