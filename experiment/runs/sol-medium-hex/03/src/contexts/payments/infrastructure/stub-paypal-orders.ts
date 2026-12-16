import type {
  PayPalCaptureResult, PayPalCreateOrder, PayPalOrdersApi, PayPalRefundOptions,
} from '../application/ports.js';

export class StubPayPalOrders implements PayPalOrdersApi {
  async createOrder({ purchaseUnit }: PayPalCreateOrder): Promise<{ id: string }> {
    return { id: `paypal-order-${purchaseUnit.amount.currencyCode}-${purchaseUnit.referenceId}` };
  }

  async captureOrder(paypalOrderId: string, approvalToken: string): Promise<PayPalCaptureResult> {
    if (approvalToken !== 'paypal-approved') {
      return { status: 'DECLINED' };
    }
    return { status: 'COMPLETED', captureId: `${paypalOrderId}-capture` };
  }

  async refundCapture(captureId: string, { requestId, amount }: PayPalRefundOptions): Promise<{ refundId: string }> {
    return { refundId: `paypal-${amount.currencyCode}-${requestId}-${captureId}` };
  }
}
