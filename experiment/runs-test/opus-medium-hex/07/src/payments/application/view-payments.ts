import { Actor, can, requirePermission } from '../../shared/domain/actor';
import { notFound } from '../../shared/domain/errors';
import { PaymentRepository } from '../domain/payment-repository';
import { PaymentDto, toPaymentDto } from './pay-order';
import { OrdersPort } from './ports';

/**
 * Read access to payments. Support (and admin) see every payment ("payments.view_all");
 * a customer sees the payments of their own orders.
 */
export class ViewPayments {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: Pick<OrdersPort, 'getOrderOwner'>,
  ) {}

  async listAll(actor: Actor): Promise<PaymentDto[]> {
    requirePermission(actor, 'payments.view_all');
    return (await this.payments.listAll()).map(toPaymentDto);
  }

  async listForOrder(actor: Actor, orderId: string): Promise<PaymentDto[]> {
    if (!can(actor, 'payments.view_all')) {
      const owner = await this.orders.getOrderOwner(orderId);
      if (owner !== actor.userId) throw notFound('order not found');
    }
    return (await this.payments.listByOrder(orderId)).map(toPaymentDto);
  }
}
