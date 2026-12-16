import { RefundApi } from '../../contexts/payments/application/refund-api';
import { RefundGateway, RefundInfo } from '../../contexts/orders/application/ports/refund-gateway';

/**
 * Glue adapter (wired in the composition root): implements the orders
 * context's RefundGateway port on top of the payments context's published
 * RefundApi. Errors are shared-kernel DomainErrors, so no translation needed.
 */
export class RefundGatewayAdapter implements RefundGateway {
  constructor(private readonly refunds: RefundApi) {}

  refundOrderPayment(orderId: string, reason: string): Promise<RefundInfo> {
    return this.refunds.refundOrderPayment(orderId, reason);
  }

  refundAmount(orderId: string, amountMinor: number, reason: string): Promise<RefundInfo> {
    return this.refunds.refundAmount(orderId, amountMinor, reason);
  }
}
