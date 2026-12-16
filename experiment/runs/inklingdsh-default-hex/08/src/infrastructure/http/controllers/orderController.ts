import { Request, Response } from 'express';
import { CheckoutOrderUseCase } from '../../../application/orders/checkoutOrder';
import { CancelOrderUseCase } from '../../../application/orders/cancelOrder';
import { MarkOrderDeliveredUseCase } from '../../../application/orders/deliverOrder';
import { MarkAssemblyStartedUseCase } from '../../../application/orders/startAssembly';
import { GetMyOrdersUseCase, GetAllOrdersUseCase, GetOrderUseCase } from '../../../application/orders/listOrders';
import { handle } from '../handle';

export class OrderController {
  constructor(
    private readonly checkout: CheckoutOrderUseCase,
    private readonly cancel: CancelOrderUseCase,
    private readonly deliver: MarkOrderDeliveredUseCase,
    private readonly startAssembly: MarkAssemblyStartedUseCase,
    private readonly listMine: GetMyOrdersUseCase,
    private readonly listAll: GetAllOrdersUseCase,
    private readonly get: GetOrderUseCase,
  ) {}

  checkout = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const order = await this.checkout.execute({ userId: user.id, promoCode: body.promoCode });
    res.status(201).json({ order });
  });

  cancel = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const { order, refunds } = await this.cancel.execute({
      orderId: req.params.id!,
      userId: user.id,
      role: user.role,
      reason: body.reason,
      email: user.email,
    });
    res.json({ order, refunds });
  });

  deliver = handle(async (req: Request, res: Response) => {
    const order = await this.deliver.execute({ orderId: req.params.id! });
    res.json({ order });
  });

  startAssembly = handle(async (req: Request, res: Response) => {
    const order = await this.startAssembly.execute({ orderId: req.params.id! });
    res.json({ order });
  });

  /**
   * Customer — only their own orders; manager/admin — all of them.
   * The route restricts the caller to customer/manager/admin roles.
   */
  list = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    if (user.role === 'customer') {
      const orders = await this.listMine.execute(user.id);
      res.json({ orders });
      return;
    }
    const orders = await this.listAll.execute();
    res.json({ orders });
  });

  listAll = handle(async (_req: Request, res: Response) => {
    const orders = await this.listAll.execute();
    res.json({ orders });
  });

  /** Customer — own orders; manager/admin — any order. */
  get = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.get.execute(req.params.id!);
    if (!order) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Order not found' });
      return;
    }
    if (user.role === 'customer' && order.userId !== user.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Forbidden' });
      return;
    }
    res.json({ order });
  });
}
