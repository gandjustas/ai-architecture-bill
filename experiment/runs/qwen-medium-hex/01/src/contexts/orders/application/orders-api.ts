import { OrderStatus } from '../domain/order';

export interface OrderForPayment {
  id: string;
  userId: string;
  totalKopecks: number;
  status: OrderStatus;
}

/** Public interface of the orders context for other bounded contexts. */
export interface OrdersApi {
  getOrderForPayment(orderId: string): Promise<OrderForPayment>;
}
