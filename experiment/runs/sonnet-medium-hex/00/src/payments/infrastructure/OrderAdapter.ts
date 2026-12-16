import { OrdersApi } from '../../orders/application/public-api';
import { OrderPort, PayableOrder } from '../application/ports/ports';

/** Адаптер порта payments -> публичный API контекста orders. */
export class OrderAdapter implements OrderPort {
  constructor(private readonly orders: OrdersApi) {}
  getOrderForPayment(orderId: string): Promise<PayableOrder> { return this.orders.getOrderForPayment(orderId); }
}
