import { Currency } from '../../../shared/domain/money';
import { OrderStatus } from '../domain/order';

export interface OrderForPayment {
  id: string;
  userId: string;
  deliveryRegion: string;
  totalKopecks: number;
  currency: Currency;
  status: OrderStatus;
}

/** Public interface of the orders context for other bounded contexts. */
export interface OrdersApi {
  getOrderForPayment(orderId: string): Promise<OrderForPayment>;
}
