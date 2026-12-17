import { Request, Response } from 'express';
import { Checkout } from '../../../contexts/orders/application/use-cases/checkout';
import { PayOrder } from '../../../contexts/orders/application/use-cases/pay-order';
import { CancelOrder } from '../../../contexts/orders/application/use-cases/cancel-order';
import { MarkOrderDelivered } from '../../../contexts/orders/application/use-cases/mark-order-delivered';
import { StartOrderAssembly } from '../../../contexts/orders/application/use-cases/start-order-assembly';
import { RefundOrderItems } from '../../../contexts/orders/application/use-cases/refund-order-items';
import { ListUserOrders, ListRegionOrders } from '../../../contexts/orders/application/use-cases/list-orders';
import { Order } from '../../../contexts/orders/domain/order';

/** HTTP-контроллер заказов. Только вызовы use cases. */

function orderDto(order: Order) {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    currency: order.currency,
    deliveryRegion: order.deliveryRegion,
    assemblyStarted: order.assemblyStarted,
    refundedKopecks: order.totalRefundedKopecks,
    refundedQuantities: order.refundedQuantities,
    subtotalKopecks: order.subtotalKopecks,
    discountKopecks: order.discountKopecks,
    promoCode: order.promoCode,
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
  refundOrderItems: RefundOrderItems;
  markOrderDelivered: MarkOrderDelivered;
  startOrderAssembly: StartOrderAssembly;
  listUserOrders: ListUserOrders;
  listRegionOrders: ListRegionOrders;
}

export function createOrdersController(deps: OrdersControllerDeps) {
  return {
    async checkout(req: Request, res: Response): Promise<void> {
      // Покупатель указывает промокод (например SALE20) и адрес доставки;
      // регион заказа берётся из адреса.
      const { promoCode, address } = req.body ?? {};
      const order = await deps.checkout.execute(
        req.user!.id,
        promoCode !== undefined ? String(promoCode) : undefined,
        address !== undefined ? address : undefined
      );
      res.status(201).json({ order: orderDto(order) });
    },

    async pay(req: Request, res: Response): Promise<void> {
      // Покупатель выбирает способ оплаты и (опционально) сумму части платежа;
      // без суммы оплачивается весь остаток заказа.
      const { amountKopecks, method, cardNumber, paypalEmail } = req.body ?? {};
      const order = await deps.payOrder.execute({
        orderId: req.params.id,
        userId: req.user!.id,
        amountKopecks: amountKopecks !== undefined ? Number(amountKopecks) : undefined,
        method: method as 'card' | 'paypal',
        cardNumber: cardNumber !== undefined ? String(cardNumber) : undefined,
        paypalEmail: paypalEmail !== undefined ? String(paypalEmail) : undefined,
      });
      res.json({ order: orderDto(order) });
    },

    async cancel(req: Request, res: Response): Promise<void> {
      // Право отмены (свой заказ / любой) проверяется внутри use case по роли актора.
      // Причина отмены передаётся инициатором и уходит в возврат и уведомление.
      const { reason } = req.body ?? {};
      const order = await deps.cancelOrder.execute({
        orderId: req.params.id,
        actor: { userId: req.user!.id, role: req.user!.role, region: req.user!.region },
        reason: String(reason ?? ''),
      });
      res.json({ order: orderDto(order) });
    },

    async startAssembly(req: Request, res: Response): Promise<void> {
      // Сотрудник отмечает начало сборки; после этого отмена заказа недоступна.
      const order = await deps.startOrderAssembly.execute(req.params.id, req.user!.id);
      res.json({ order: orderDto(order) });
    },

    async refundItems(req: Request, res: Response): Promise<void> {
      // Частичный возврат денег за позиции без отмены заказа.
      const { items, reason } = req.body ?? {};
      const order = await deps.refundOrderItems.execute({
        orderId: req.params.id,
        actor: { userId: req.user!.id, role: req.user!.role, region: req.user!.region },
        items: Array.isArray(items) ? items : [],
        reason: String(reason ?? ''),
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

    async listAll(req: Request, res: Response): Promise<void> {
      // Менеджер и администратор видят только заказы своего региона.
      const orders = await deps.listRegionOrders.execute(req.user!.region);
      res.json({ orders: orders.map(orderDto) });
    },
  };
}
