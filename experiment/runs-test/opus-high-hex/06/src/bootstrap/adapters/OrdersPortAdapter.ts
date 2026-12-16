import type { OrdersApi } from '../../orders';
import type { OrdersPort } from '../../payments';
import type { Actor } from '../../shared/domain/Actor';

/** Реализует порт контекста payments через публичный интерфейс контекста orders. */
export class OrdersPortAdapter implements OrdersPort {
  constructor(private readonly orders: OrdersApi) {}

  async lockOrderForPayment(orderId: string, payer: Actor) {
    const info = await this.orders.lockOrderForPayment(orderId, payer);
    return info ? { orderId: info.orderId, amountKopecks: info.amountKopecks, currency: info.currency, status: info.status } : null;
  }

  markOrderPaid(orderId: string, paymentId: string): Promise<void> {
    return this.orders.markOrderPaid(orderId, paymentId);
  }
}
