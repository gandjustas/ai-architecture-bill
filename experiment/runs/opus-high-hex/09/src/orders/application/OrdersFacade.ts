import type { OrderForPayment, OrdersApi } from '../api/OrdersApi';
import type { OrderRepository } from '../domain/repositories';

/** Реализация опубликованного интерфейса контекста orders. */
export class OrdersFacade implements OrdersApi {
  constructor(private readonly orders: OrderRepository) {}

  async lockOrderForPayment(orderId: string): Promise<OrderForPayment | null> {
    const order = await this.orders.lockById(orderId);
    if (!order) return null;
    return {
      orderId: order.id,
      customerId: order.customerId,
      deliveryRegion: order.deliveryRegion,
      amountMinor: order.total.amountMinor,
      paidMinor: order.paidAmount.amountMinor,
      outstandingMinor: order.outstanding.amountMinor,
      currency: order.currency,
      status: order.status,
      minimumPaymentMinor: order.minimumPayment.amountMinor,
      meetsMinimumPayment: order.meetsMinimumPayment(),
    };
  }
}
