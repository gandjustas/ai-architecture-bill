import { Money } from '../../shared/domain/money';
import { parseRegion } from '../../shared/domain/region';
import { OrdersPaymentApi } from '../../orders/contracts';
import { OrdersGateway, OrderToPay } from '../application/ports';

/** Исходящий адаптер: переводит порт OrdersGateway в публичный контракт контекста orders. */
export class OrdersGatewayAdapter implements OrdersGateway {
  constructor(private readonly orders: OrdersPaymentApi) {}

  async findOrderToPay(orderId: string): Promise<OrderToPay | null> {
    const order = await this.orders.getOrderForPayment(orderId);
    if (!order) return null;
    return {
      orderId: order.orderId,
      customerId: order.customerId,
      amount: Money.fromDto(order.amount), // валюта заказа
      paidAmount: Money.fromDto(order.paidAmount),
      outstanding: Money.fromDto(order.outstanding),
      awaitingPayment: order.awaitingPayment,
      deliveryRegion: parseRegion(order.deliveryRegion),
    };
  }
}
