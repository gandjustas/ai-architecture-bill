import { Actor, canInRegion, requirePermission } from '../../shared/domain/actor';
import { notFound } from '../../shared/domain/errors';
import { PaymentRepository } from '../domain/payment-repository';
import { PaymentDto, toPaymentDto } from './pay-order';
import { OrdersPort } from './ports';

/**
 * Read access to payments. Support (and admin) see payments of orders delivered to their
 * region ("payments.view_all" within region); a customer sees the payments of their own orders.
 */
export class ViewPayments {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: Pick<OrdersPort, 'getOrderAccess' | 'listOrderIdsInRegion'>,
  ) {}

  async listAll(actor: Actor): Promise<PaymentDto[]> {
    requirePermission(actor, 'payments.view_all');
    if (!actor.region) return [];
    const orderIds = await this.orders.listOrderIdsInRegion(actor.region);
    return (await this.payments.listByOrders(orderIds)).map(toPaymentDto);
  }

  async listForOrder(actor: Actor, orderId: string): Promise<PaymentDto[]> {
    const access = await this.orders.getOrderAccess(orderId);
    const allowed =
      access !== null && (access.customerId === actor.userId || canInRegion(actor, 'payments.view_all', access.region));
    if (!allowed) throw notFound('order not found');
    return (await this.payments.listByOrder(orderId)).map(toPaymentDto);
  }
}
