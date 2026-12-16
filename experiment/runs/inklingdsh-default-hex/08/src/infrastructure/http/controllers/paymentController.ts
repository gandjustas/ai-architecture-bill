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
      method: body.method ?? 'card',
      amountKopecks: body.amountKopecks,
      customerEmail: user.email,
    });
    // 201 when a new payment was created, 200 when the order was already fully paid.
    res.status(result.payment ? 201 : 200).json(result);
  });

  /** Support/admin may inspect all payments (read-only). */
  list = handle(async (_req: Request, res: Response) => {
    const payments = await this.listPayments.execute();
    res.json({ payments });
  });

  /** Support/admin may inspect a single payment. */
  get = handle(async (req: Request, res: Response) => {
    const payment = await this.getPayment.execute(req.params.id!);
    if (!payment) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Payment not found' });
      return;
    }
    res.json({ payment });
  });
}
