import { randomUUID } from 'node:crypto';
import { Currency, Money, decimalAmount } from '../../shared/money';
import { PaymentGateway } from '../application';

interface CaptureRequest {
  invoiceId: string;
  approvalId: string;
  amount: { currency: Currency; value: string };
}
type CaptureResult = { status: 'COMPLETED'; captureId: string } | { status: 'DENIED' };

export class MockPayPalApi {
  async refundCapture(request: { captureId: string; amount: CaptureRequest['amount']; noteToPayer: string }) {
    return { refundId: 'paypal-refund-' + request.captureId + '-' + randomUUID() };
  }
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    return request.approvalId === 'pp_approved'
      ? { status: 'COMPLETED', captureId: randomUUID() }
      : { status: 'DENIED' };
  }
}

function paypalAmount(amount: Money): CaptureRequest['amount'] {
  return { currency: amount.currency, value: decimalAmount(amount) };
}
export class PayPalGateway implements PaymentGateway {
  constructor(private api: MockPayPalApi) {}
  async charge(orderId: string, amount: Money, approvalId: string) {
    const result = await this.api.capture({ invoiceId: orderId, approvalId, amount: paypalAmount(amount) });
    return result.status === 'COMPLETED' ? result.captureId : null;
  }
  async refund(paymentReference: string, amount: Money, reason: string) {
    const result = await this.api.refundCapture({ captureId: paymentReference, amount: paypalAmount(amount), noteToPayer: reason });
    return result.refundId;
  }
}
