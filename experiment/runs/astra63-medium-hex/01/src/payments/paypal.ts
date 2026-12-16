import type { Gateways } from './application';

type CaptureRequest = {
  approval_id: string;
  invoice_id: string;
  amount: { currency_code: 'RUB'; value: string };
};
type CaptureResult =
  | { status: 'COMPLETED'; capture_id: string }
  | { status: 'DENIED' };

// Fictional PayPal API for local tests. No external requests.
const paypalStub = {
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    if (request.approval_id !== 'paypal_success') return { status: 'DENIED' };
    return { status: 'COMPLETED', capture_id: 'paypal-' + request.invoice_id };
  }
};

export const paypalAdapter: Gateways['paypal'] = {
  async charge(id, amount, choice) {
    const digits = String(amount).padStart(3, '0');
    const result = await paypalStub.capture({
      approval_id: choice.approvalId,
      invoice_id: id,
      amount: { currency_code: 'RUB', value: digits.slice(0, -2) + '.' + digits.slice(-2) }
    });
    return result.status === 'COMPLETED' ? result.capture_id : null;
  }
};
