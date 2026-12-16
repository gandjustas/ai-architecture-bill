import { PaymentsApi } from './payments-api';
import { RefundOrderPayment } from './use-cases/refund-order-payment';

export class PaymentsFacade implements PaymentsApi {
  constructor(private readonly refundOrderPayment: RefundOrderPayment) {}

  refundOrder(orderId: string, reason: string): Promise<number> {
    return this.refundOrderPayment.execute({ orderId, reason });
  }
}
