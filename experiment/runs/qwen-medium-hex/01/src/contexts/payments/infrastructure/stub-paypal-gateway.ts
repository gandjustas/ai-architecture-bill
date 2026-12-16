import { randomUUID } from 'node:crypto';
import {
  PayPalCreatedPayment,
  PayPalCreatePaymentRequest,
  PayPalExecuteResult,
  PayPalGateway,
} from '../application/ports/paypal-gateway';

/** Test stub: payer accounts starting with "decline" are rejected, everything else is approved. */
export class StubPayPalGateway implements PayPalGateway {
  private readonly created = new Map<string, PayPalCreatePaymentRequest>();

  async createPayment(request: PayPalCreatePaymentRequest): Promise<PayPalCreatedPayment> {
    const paypalPaymentId = `PAY-${randomUUID()}`;
    this.created.set(paypalPaymentId, request);
    return {
      paypalPaymentId,
      approvalUrl: `https://stub.paypal.local/approve/${paypalPaymentId}`,
    };
  }

  async executePayment(paypalPaymentId: string, payerId: string): Promise<PayPalExecuteResult> {
    const request = this.created.get(paypalPaymentId);
    if (!request) {
      return { approved: false, declineReason: 'Unknown PayPal payment' };
    }
    this.created.delete(paypalPaymentId);
    if (Number(request.amount) <= 0) {
      return { approved: false, declineReason: 'Invalid amount' };
    }
    if (payerId.startsWith('decline')) {
      return { approved: false, declineReason: 'Payer rejected the payment' };
    }
    return { approved: true };
  }
}
