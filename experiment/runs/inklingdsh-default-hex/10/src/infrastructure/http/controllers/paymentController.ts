import { Request, Response } from 'express';
import { PayOrderUseCase } from '../../../application/payments/payOrder';
import { ListPaymentsUseCase, GetPaymentUseCase } from '../../../application/payments/listPayments';
import { handle } from '../handle';

export class PaymentController {
  constructor(
    private readonly payOrder: PayOrderUseCase,
    private readonly listPayments: ListPaymentsUseCase,
    private readonly getPayment: GetPaymentUseCase,
  ) {}

  pay = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const result = await this.payOrder.execute({
      orderId: req.params.orderId!,
      userId: user.id,
      role: user.role,
      region: user.region,
      method: body.method ?? 'card',
      amountKopecks: body.amountKopecks,
      customerEmail: user.email,
    });
    // 201 when a new payment was created, 200 when the order was already fully paid.
    res.status(result.payment ? 201 : 200).json(result);
  });

  /** Support sees payments of their region; admin sees all. */
  list = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const payments = await this.listPayments.execute(user.role === 'admin' ? undefined : user.region);
    res.json({ payments });
  });

  /** Support sees payments of their region; admin sees all. */
  get = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const payment = await this.getPayment.execute(req.params.id!, user.role === 'admin' ? undefined : user.region);
    if (!payment) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Payment not found' });
      return;
    }
    res.json({ payment });
  });
}
