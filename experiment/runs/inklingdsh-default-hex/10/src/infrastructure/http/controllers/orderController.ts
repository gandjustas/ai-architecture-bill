import { Request, Response } from 'express';
import { CheckoutOrderUseCase } from '../../../application/orders/checkoutOrder';
import { CancelOrderUseCase } from '../../../application/orders/cancelOrder';
import { RefundOrderUseCase } from '../../../application/orders/refundOrder';
import { MarkOrderDeliveredUseCase } from '../../../application/orders/deliverOrder';
import { MarkAssemblyStartedUseCase } from '../../../application/orders/startAssembly';
import { GetMyOrdersUseCase, GetAllOrdersUseCase, GetOrderUseCase } from '../../../application/orders/listOrders';
import { Order } from '../../../domain/orders/order';
import { handle } from '../handle';

export class OrderController {
  constructor(
    private readonly checkout: CheckoutOrderUseCase,
    private readonly cancel: CancelOrderUseCase,
    private readonly refund: RefundOrderUseCase,
    private readonly deliver: MarkOrderDeliveredUseCase,
    private readonly startAssembly: MarkAssemblyStartedUseCase,
    private readonly listMine: GetMyOrdersUseCase,
    private readonly listAll: GetAllOrdersUseCase,
    private readonly get: GetOrderUseCase,
  ) {}

  checkout = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const order = await this.checkout.execute({ userId: user.id, promoCode: body.promoCode, deliveryAddress: body.deliveryAddress });
    res.status(201).json({ order });
  });

  cancel = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const { order, refunds } = await this.cancel.execute({
      orderId: req.params.id!,
      userId: user.id,
      role: user.role,
      region: user.region,
      reason: body.reason,
      email: user.email,
    });
    res.json({ order, refunds });
  });

  /** Manager/admin of the order's region — partial refund (no cancellation). */
  refund = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    const { order, refunds } = await this.refund.execute({
      orderId: req.params.id!,
      userId: user.id,
      role: user.role,
      region: user.region,
      items: body.items,
      reason: body.reason,
    });
    res.json({ order, refunds });
  });

  deliver = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.get.execute(req.params.id!);
    if (!order || !this.inUserRegion(order, user.region)) {
      res.status(order ? 403 : 404).json({ error: order ? 'FORBIDDEN' : 'NOT_FOUND', message: order ? 'Forbidden' : 'Order not found' });
      return;
    }
    const saved = await this.deliver.execute({ orderId: order.id });
    res.json({ order: saved });
  });

  startAssembly = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.get.execute(req.params.id!);
    if (!order || !this.inUserRegion(order, user.region)) {
      res.status(order ? 403 : 404).json({ error: order ? 'FORBIDDEN' : 'NOT_FOUND', message: order ? 'Forbidden' : 'Order not found' });
      return;
    }
    const saved = await this.startAssembly.execute({ orderId: order.id });
    res.json({ order: saved });
  });

  /**
   * Customer — their own orders; manager/admin — only orders of their region.
   * The route restricts the caller to customer/manager/admin roles.
   */
  list = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    if (user.role === 'customer') {
      const orders = await this.listMine.execute(user.id);
      res.json({ orders });
      return;
    }
    const orders = await this.listAll.execute(user.region);
    res.json({ orders });
  });

  listAll = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const orders = await this.listAll.execute(user.region);
    res.json({ orders });
  });

  /** Customer — own orders; manager/admin — orders of their region. */
  get = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const order = await this.get.execute(req.params.id!);
    if (!order) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Order not found' });
      return;
    }
    if (user.role === 'customer') {
      if (order.userId !== user.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'Forbidden' });
        return;
      }
    } else if (!this.inUserRegion(order, user.region)) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Forbidden' });
      return;
    }
    res.json({ order });
  });

  /** Region-scoped roles: order must belong to the caller's region. */
  private inUserRegion(order: Order, region: string | null): boolean {
    return region != null && order.deliveryRegion === region;
  }
}
