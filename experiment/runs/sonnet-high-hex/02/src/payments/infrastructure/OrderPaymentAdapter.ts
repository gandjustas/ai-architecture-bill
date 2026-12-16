import { OrdersApi } from '../../orders/public-api';
import { OrderPaymentPort } from '../application/ports';

/**
 * Адаптер порта OrderPaymentPort: обращается к публичному контракту orders.
 * Единственное место контекста payments, которое знает о существовании orders.
 */
export class OrderPaymentAdapter implements OrderPaymentPort {
  constructor(private readonly orders: OrdersApi) {}

  async beginPayment(orderId: string, payerId: string): Promise<{ amountKopecks: number }> {
    const { amountKopecks } = await this.orders.beginPayment(orderId, payerId);
    return { amountKopecks };
  }
}
