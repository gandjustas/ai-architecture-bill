import { randomUUID } from 'node:crypto';
import { PaymentGateway } from '../application';

interface CaptureRequest {
  invoiceId: string;
  approvalId: string;
  amount: { currency: 'RUB'; value: string };
}
type CaptureResult = { status: 'COMPLETED'; captureId: string } | { status: 'DENIED' };

export class MockPayPalApi {
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    return request.approvalId === 'pp_approved'
      ? { status: 'COMPLETED', captureId: randomUUID() }
      : { status: 'DENIED' };
  }
}

export class PayPalGateway implements PaymentGateway {
  constructor(private api: MockPayPalApi) {}
  async charge(orderId: string, amountKopecks: number, approvalId: string) {
    const minor = BigInt(amountKopecks);
    const value = (minor / 100n).toString() + '.' + (minor % 100n).toString().padStart(2, '0');
    const result = await this.api.capture({ invoiceId: orderId, approvalId, amount: { currency: 'RUB', value } });
    return result.status === 'COMPLETED' ? result.captureId : null;
  }
}
