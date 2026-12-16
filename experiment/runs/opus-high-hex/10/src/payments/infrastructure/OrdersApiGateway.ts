import type { OrdersApi } from '../../orders/api/OrdersApi';
import type { OrderGateway, PayableOrder } from '../application/ports';

/** Адаптер: порт payments -> опубликованный API контекста orders. */
export class OrdersApiGateway implements OrderGateway {
  constructor(private readonly orders: OrdersApi) {}

  async lockForPayment(orderId: string): Promise<PayableOrder | null> {
    const order = await this.orders.lockOrderForPayment(orderId);
    if (!order) return null;
    return {
      orderId: order.orderId,
      customerId: order.customerId,
      deliveryRegion: order.deliveryRegion,
      amountMinor: order.amountMinor,
      paidMinor: order.paidMinor,
      outstandingMinor: order.outstandingMinor,
      currency: order.currency,
      status: order.status,
      minimumAmountMinor: order.minimumPaymentMinor,
      meetsMinimumAmount: order.meetsMinimumPayment,
    };
  }
}
