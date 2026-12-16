import { randomUUID } from 'node:crypto';
import { PaymentGateway } from '../application';

interface CaptureRequest {
  invoiceId: string;
  approvalId: string;
  amount: { currency: 'RUB'; value: string };
}
type CaptureResult = { status: 'COMPLETED'; captureId: string } | { status: 'DENIED' };

export class MockPayPalApi {
  async refundCapture(request: { captureId: string; amount: CaptureRequest['amount'] }) {
    return { refundId: 'paypal-refund-' + request.captureId };
  }
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    return request.approvalId === 'pp_approved'
      ? { status: 'COMPLETED', captureId: randomUUID() }
      : { status: 'DENIED' };
  }
}

function rubles(amountKopecks: number): CaptureRequest['amount'] {
  const minor = BigInt(amountKopecks);
  const value = (minor / 100n).toString() + '.' + (minor % 100n).toString().padStart(2, '0');
  return { currency: 'RUB', value };
}
export class PayPalGateway implements PaymentGateway {
  constructor(private api: MockPayPalApi) {}
  async charge(orderId: string, amountKopecks: number, approvalId: string) {
    const result = await this.api.capture({ invoiceId: orderId, approvalId, amount: rubles(amountKopecks) });
    return result.status === 'COMPLETED' ? result.captureId : null;
  }
  async refund(paymentReference: string, amountKopecks: number) {
    const result = await this.api.refundCapture({ captureId: paymentReference, amount: rubles(amountKopecks) });
    return result.refundId;
  }
}
