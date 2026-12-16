import { Request, Response } from 'express';
import { CheckoutOrderUseCase } from '../../../application/orders/checkoutOrder';
import { CancelOrderUseCase } from '../../../application/orders/cancelOrder';
import { MarkOrderDeliveredUseCase } from '../../../application/orders/deliverOrder';
import { GetMyOrdersUseCase, GetAllOrdersUseCase, GetOrderUseCase } from '../../../application/orders/listOrders';
import { handle } from '../handle';

export class OrderController {
  constructor(
    private readonly checkout: CheckoutOrderUseCase,
    private readonly cancel: CancelOrderUseCase,
    private readonly deliver: MarkOrderDeliveredUseCase,
    private readonly listMine: GetMyOrdersUseCase,
    private readonly listAll: GetAllOrdersUseCase,
    private readonly get: GetOrderUseCase,
  ) {}

  checkout = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.checkout.execute({ userId: user.id });
    res.status(201).json({ order });
  });

  cancel = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const { order, refund } = await this.cancel.execute({
      orderId: req.params.id!,
      userId: user.id,
      role: user.role,
      email: user.email,
    });
    res.json({ order, refund });
  });

  deliver = handle(async (req: Request, res: Response) => {
    const order = await this.deliver.execute({ orderId: req.params.id! });
    res.json({ order });
  });

  listMine = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const orders = await this.listMine.execute(user.id);
    res.json({ orders });
  });

  listAll = handle(async (_req: Request, res: Response) => {
    const orders = await this.listAll.execute();
    res.json({ orders });
  });

  get = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.get.execute(req.params.id!);
    if (!order) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Order not found' });
      return;
    }
    if (user.role !== 'admin' && order.userId !== user.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Forbidden' });
      return;
    }
    res.json({ order });
  });
}
