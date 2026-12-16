import type { Request, Response } from 'express';
import type { PlaceOrder } from '../../contexts/orders/application/placeOrder.js';
import type { CancelOrder } from '../../contexts/orders/application/cancelOrder.js';
import type { RefundOrderItems } from '../../contexts/orders/application/refundOrderItems.js';
import type { DeliverOrder } from '../../contexts/orders/application/deliverOrder.js';
import type { StartAssembly } from '../../contexts/orders/application/startAssembly.js';
import type { GetOrder, ListOrders } from '../../contexts/orders/application/listOrders.js';

export interface OrdersControllerDeps {
  placeOrder: PlaceOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  refundOrderItems: RefundOrderItems;
  deliverOrder: DeliverOrder;
  startAssembly: StartAssembly;
}

export function createOrdersController(deps: OrdersControllerDeps) {
  return {
    async place(req: Request, res: Response): Promise<void> {
      const order = await deps.placeOrder.execute(req.user!.id, req.body?.promoCode, req.body?.deliveryAddress);
      res.status(201).json({ order });
    },

    async list(req: Request, res: Response): Promise<void> {
      const orders = await deps.listOrders.execute(req.user!.id, req.user!.role, req.user!.region);
      res.json({ orders });
    },

    async get(req: Request, res: Response): Promise<void> {
      const order = await deps.getOrder.execute(String(req.params.id), req.user!.id, req.user!.role, req.user!.region);
      res.json({ order });
    },

    async cancel(req: Request, res: Response): Promise<void> {
      const { order, refunds } = await deps.cancelOrder.execute(String(req.params.id), req.user!.id, req.user!.role, req.body?.reason, req.user!.region);
      res.json({ order, refunds });
    },

    async refund(req: Request, res: Response): Promise<void> {
      const { order, items, amountKopecks, refunds } = await deps.refundOrderItems.execute(String(req.params.id), req.user!.id, req.user!.role, req.body, req.user!.region);
      res.status(201).json({ order, items, amountKopecks, refunds });
    },

    async assemblyStart(req: Request, res: Response): Promise<void> {
      const order = await deps.startAssembly.execute(String(req.params.id), req.user!.role);
      res.json({ order });
    },

    async deliver(req: Request, res: Response): Promise<void> {
      const order = await deps.deliverOrder.execute(String(req.params.id), req.user!.role);
      res.json({ order });
    },
  };
}
