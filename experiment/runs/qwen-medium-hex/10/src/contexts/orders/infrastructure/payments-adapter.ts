import { PaymentsApi } from '../../payments/application/payments-api';
import { RefundPort } from '../application/ports/refund-port';

export class PaymentsAdapter implements RefundPort {
  constructor(private readonly payments: PaymentsApi) {}

  refundOrder(orderId: string, reason: string): Promise<number> {
    return this.payments.refundOrder(orderId, reason);
  }

  refundOrderAmount(orderId: string, amountKopecks: number, reason: string): Promise<number> {
    return this.payments.refundOrderAmount(orderId, amountKopecks, reason);
  }
}
