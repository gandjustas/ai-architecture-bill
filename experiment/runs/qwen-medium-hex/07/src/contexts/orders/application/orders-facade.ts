import { OrderForPayment, OrdersApi } from './orders-api';
import { GetOrderForPayment } from './use-cases/get-order-for-payment';

export class OrdersFacade implements OrdersApi {
  constructor(private readonly getOrderForPaymentUseCase: GetOrderForPayment) {}

  getOrderForPayment(orderId: string): Promise<OrderForPayment> {
    return this.getOrderForPaymentUseCase.execute(orderId);
  }
}
