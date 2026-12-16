import { TransactionRunner } from '../../shared/application/ports';
import { OrdersPaymentApi, PayableOrder } from '../contracts';
import { OrderRepository } from './ports';

/** Реализация публичного контракта orders для контекста payments. */
export class OrdersPaymentService implements OrdersPaymentApi {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionRunner,
  ) {}

  getOrderForPayment(orderId: string): Promise<PayableOrder | null> {
    return this.tx.run(async () => {
      const order = await this.orders.findById(orderId, { forUpdate: true });
      if (!order) return null;
      return {
        orderId: order.id,
        customerId: order.customerId,
        amount: order.total.toDto(),
        paidAmount: order.paidAmount.toDto(),
        outstanding: order.outstanding.toDto(),
        awaitingPayment: order.isAwaitingPayment,
        deliveryRegion: order.deliveryRegion,
      };
    });
  }
}
