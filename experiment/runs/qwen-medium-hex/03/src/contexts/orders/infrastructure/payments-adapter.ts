import { PaymentsApi } from '../../payments/application/payments-api';
import { RefundPort } from '../application/ports/refund-port';

export class PaymentsAdapter implements RefundPort {
  constructor(private readonly payments: PaymentsApi) {}

  refundOrder(orderId: string): Promise<void> {
    return this.payments.refundOrder(orderId);
  }
}
