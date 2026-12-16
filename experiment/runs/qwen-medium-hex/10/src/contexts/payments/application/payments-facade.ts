import { PaymentsApi } from './payments-api';
import { RefundOrderAmount } from './use-cases/refund-order-amount';
import { RefundOrderPayment } from './use-cases/refund-order-payment';

export class PaymentsFacade implements PaymentsApi {
  constructor(
    private readonly refundOrderPayment: RefundOrderPayment,
    private readonly refundOrderAmountUseCase: RefundOrderAmount
  ) {}

  refundOrder(orderId: string, reason: string): Promise<number> {
    return this.refundOrderPayment.execute({ orderId, reason });
  }

  refundOrderAmount(orderId: string, amountKopecks: number, reason: string): Promise<number> {
    return this.refundOrderAmountUseCase.execute({ orderId, amountKopecks, reason });
  }
}
