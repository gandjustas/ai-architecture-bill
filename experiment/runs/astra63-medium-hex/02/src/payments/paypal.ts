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
  },
  async refundCapture(request: { capture_id: string; amount: CaptureRequest['amount'] }) {
    if (!request.capture_id.startsWith('paypal-')) return { status: 'DENIED' } as const;
    return { status: 'COMPLETED', refund_id: 'refund-' + request.capture_id } as const;
  }
};

function rubles(amount: number): CaptureRequest['amount'] {
  const digits = String(amount).padStart(3, '0');
  return { currency_code: 'RUB', value: digits.slice(0, -2) + '.' + digits.slice(-2) };
}

export const paypalAdapter: Gateways['paypal'] = {
  async charge(id, amount, choice) {
    const result = await paypalStub.capture({
      approval_id: choice.approvalId,
      invoice_id: id,
      amount: rubles(amount)
    });
    return result.status === 'COMPLETED' ? result.capture_id : null;
  },
  async refund(reference, amount) {
    const result = await paypalStub.refundCapture({ capture_id: reference, amount: rubles(amount) });
    return result.status === 'COMPLETED' ? result.refund_id : null;
  }
};
