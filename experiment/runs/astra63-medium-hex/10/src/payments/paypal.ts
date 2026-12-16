import type { Gateways } from './application';
import { randomUUID } from 'node:crypto';
import type { Currency } from '../shared';

type CaptureRequest = {
  approval_id: string;
  invoice_id: string;
  amount: { currency_code: Currency; value: string };
};
type CaptureResult =
  | { status: 'COMPLETED'; capture_id: string }
  | { status: 'DENIED' };

// Fictional PayPal API for local tests. No external requests.
const paypalStub = {
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    if (request.approval_id !== 'paypal_success') return { status: 'DENIED' };
    return { status: 'COMPLETED', capture_id: 'paypal-' + request.amount.currency_code + '-' + randomUUID() };
  },
  async refundCapture(request: { capture_id: string; amount: CaptureRequest['amount']; note_to_payer: string }) {
    if (!request.note_to_payer.trim()) return { status: 'DENIED' } as const;
    const currency = request.amount.currency_code;
    const legacyRub = currency === 'RUB' && /^paypal-[a-f0-9-]{36}$/i.test(request.capture_id);
    if (!legacyRub && !request.capture_id.startsWith('paypal-' + currency + '-'))
      return { status: 'DENIED' } as const;
    return { status: 'COMPLETED', refund_id: 'refund-' + request.capture_id + '-' + randomUUID() } as const;
  }
};

function paypalAmount(amount: number, currency: Currency): CaptureRequest['amount'] {
  const digits = String(amount).padStart(3, '0');
  return { currency_code: currency, value: digits.slice(0, -2) + '.' + digits.slice(-2) };
}

export const paypalAdapter: Gateways['paypal'] = {
  async charge(id, amount, currency, choice) {
    const result = await paypalStub.capture({
      approval_id: choice.approvalId,
      invoice_id: id,
      amount: paypalAmount(amount, currency)
    });
    return result.status === 'COMPLETED' ? result.capture_id : null;
  },
  async refund(reference, amount, currency, reason) {
    const result = await paypalStub.refundCapture({
      capture_id: reference, amount: paypalAmount(amount, currency), note_to_payer: reason
    });
    return result.status === 'COMPLETED' ? result.refund_id : null;
  }
};
