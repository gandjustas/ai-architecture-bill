import { OrdersApi } from '../../orders/public-api';
import { Currency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { OrderPaymentPort } from '../application/ports';

/**
 * Адаптер порта OrderPaymentPort: обращается к публичному контракту orders.
 * Единственное место контекста payments, которое знает о существовании orders.
 */
export class OrderPaymentAdapter implements OrderPaymentPort {
  constructor(private readonly orders: OrdersApi) {}

  async beginPayment(
    orderId: string,
    payerId: string,
    amountKopecks?: number,
  ): Promise<{ amountKopecks: number; currency: Currency; region: Region }> {
    const payable = await this.orders.beginPayment(orderId, payerId, amountKopecks);
    return { amountKopecks: payable.amountKopecks, currency: payable.currency, region: payable.region };
  }
}
