import { Currency } from '../../../../shared/domain/money';

export interface PayableOrder {
  id: string;
  userId: string;
  deliveryRegion: string;
  totalKopecks: number;
  currency: Currency;
  status: 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
}

/** Port of the payments context towards the orders context. */
export interface OrdersPort {
  getOrderForPayment(orderId: string): Promise<PayableOrder>;
}
