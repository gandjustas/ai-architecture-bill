import { Request, Response } from 'express';
import { Checkout } from '../../../contexts/orders/application/use-cases/checkout';
import { PayOrder } from '../../../contexts/orders/application/use-cases/pay-order';
import { CancelOrder } from '../../../contexts/orders/application/use-cases/cancel-order';
import { MarkOrderDelivered } from '../../../contexts/orders/application/use-cases/mark-order-delivered';
import { ListUserOrders, ListAllOrders } from '../../../contexts/orders/application/use-cases/list-orders';
import { Order } from '../../../contexts/orders/domain/order';

/** HTTP-контроллер заказов. Только вызовы use cases. */

function orderDto(order: Order) {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    currency: order.currency,
    totalKopecks: order.totalKopecks,
    items: order.items,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    canBeCancelled: order.canBeCancelled,
  };
}

export interface OrdersControllerDeps {
  checkout: Checkout;
  payOrder: PayOrder;
  cancelOrder: CancelOrder;
  markOrderDelivered: MarkOrderDelivered;
  listUserOrders: ListUserOrders;
  listAllOrders: ListAllOrders;
}

export function createOrdersController(deps: OrdersControllerDeps) {
  return {
    async checkout(req: Request, res: Response): Promise<void> {
      const order = await deps.checkout.execute(req.user!.id);
      res.status(201).json({ order: orderDto(order) });
    },

    async pay(req: Request, res: Response): Promise<void> {
      // Покупатель выбирает способ оплаты: карта или PayPal.
      const { method, cardNumber, paypalEmail } = req.body ?? {};
      const order = await deps.payOrder.execute({
        orderId: req.params.id,
        userId: req.user!.id,
        method: method as 'card' | 'paypal',
        cardNumber: cardNumber !== undefined ? String(cardNumber) : undefined,
        paypalEmail: paypalEmail !== undefined ? String(paypalEmail) : undefined,
      });
      res.json({ order: orderDto(order) });
    },

    async cancel(req: Request, res: Response): Promise<void> {
      // Право отмены (свой заказ / любой) проверяется внутри use case по роли актора.
      const order = await deps.cancelOrder.execute({
        orderId: req.params.id,
        actor: { userId: req.user!.id, role: req.user!.role },
      });
      res.json({ order: orderDto(order) });
    },

    async deliver(req: Request, res: Response): Promise<void> {
      // Администратор отмечает заказ доставленным; после этого отмена невозможна.
      const order = await deps.markOrderDelivered.execute(req.params.id);
      res.json({ order: orderDto(order) });
    },

    async listMine(req: Request, res: Response): Promise<void> {
      const orders = await deps.listUserOrders.execute(req.user!.id);
      res.json({ orders: orders.map(orderDto) });
    },

    async listAll(_req: Request, res: Response): Promise<void> {
      const orders = await deps.listAllOrders.execute();
      res.json({ orders: orders.map(orderDto) });
    },
  };
}
