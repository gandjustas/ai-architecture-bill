import { PaymentsApi } from './payments-api';
import { RefundOrderPayment } from './use-cases/refund-order-payment';

export class PaymentsFacade implements PaymentsApi {
  constructor(private readonly refundOrderPayment: RefundOrderPayment) {}

  refundOrder(orderId: string): Promise<void> {
    return this.refundOrderPayment.execute(orderId);
  }
}
