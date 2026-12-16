import { OrdersApi } from '../../orders/application/orders-api';
import { OrdersPort, PayableOrder } from '../application/ports/orders-port';

export class OrdersAdapter implements OrdersPort {
  constructor(private readonly orders: OrdersApi) {}

  getOrderForPayment(orderId: string): Promise<PayableOrder> {
    return this.orders.getOrderForPayment(orderId);
  }
}
