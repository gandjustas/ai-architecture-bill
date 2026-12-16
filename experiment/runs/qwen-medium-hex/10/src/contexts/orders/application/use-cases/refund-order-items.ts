import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Actor } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { calculateReturnRefund, ReturnItem } from '../../domain/returns';
import { CatalogPort } from '../ports/catalog-port';
import { OrderRepository } from '../ports/order-repository';
import { RefundPort } from '../ports/refund-port';

export interface RefundOrderItemsResult {
  order: Order;
  returnedItems: ReturnItem[];
  refundAmountKopecks: number;
}

export class RefundOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort,
    private readonly refunds: RefundPort
  ) {}

  async execute(
    input: { orderId: string; items: ReturnItem[]; reason: string } & Actor
  ): Promise<RefundOrderItemsResult> {
    if (input.role !== 'manager' && input.role !== 'admin') {
      throw new ForbiddenError('Only a manager or admin can refund order items');
    }
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.deliveryAddress.region !== input.region) {
      throw new ForbiddenError('You can only refund orders in your region');
    }
    if (order.status !== 'paid' && order.status !== 'delivered') {
      throw new ConflictError(`Cannot refund items of an order in status "${order.status}"`);
    }

    const alreadyReturned = await this.orders.listReturnedItems(order.id);
    const refundAmountKopecks = calculateReturnRefund(order, input.items, alreadyReturned);

    if (refundAmountKopecks > 0) {
      await this.refunds.refundOrderAmount(order.id, refundAmountKopecks, input.reason);
    }

    await this.orders.addReturnedItems(order.id, input.items);
    await this.catalog.releaseStock(input.items);

    return { order, returnedItems: input.items, refundAmountKopecks };
  }
}
