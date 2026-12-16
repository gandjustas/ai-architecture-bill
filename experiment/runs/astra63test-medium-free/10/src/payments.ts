import { z } from 'zod';
import { ApiError } from './db';
import { Currency, decimalAmount, Money } from './money';

export interface Payment {
  method: 'card' | 'paypal';
  amountKopecks?: number;
  pay(paymentId: number, amount: Money): Promise<boolean>;
}

// The card gateway takes a token and an integer amount.
export const cardGateway = {
  charge(cardToken: string, amount: Money, paymentId: number) {
    return cardToken === 'tok_success' && amount.minor > 0 && paymentId > 0;
  },
  refund(paymentId: number, amount: Money, reason: string, returnId?: number) {
    const reference = 'card-refund-' + paymentId + (returnId ? '-' + returnId : '');
    return amount.minor > 0 && reason.trim() ? reference : null;
  }
};

// PayPal captures an approved payment and returns a structured response.
type PayPalAmount = { currency: Currency; value: string };

function paypalAmount(amount: Money): PayPalAmount {
  return { currency: amount.currency, value: decimalAmount(amount.minor) };
}

export const paypalGateway = {
  async capture(request: {
    approvalId: string;
    invoiceId: string;
    amount: PayPalAmount;
  }) {
    return {
      invoiceId: request.invoiceId,
      status: request.approvalId === 'pp_approved' ? 'COMPLETED' : 'DECLINED'
    };
  },
  async refundInvoice(request: { invoiceId: string; amount: PayPalAmount; reason: string; returnId?: number }) {
    return {
      id: 'paypal-refund-' + request.invoiceId + (request.returnId ? '-' + request.returnId : ''),
      status: request.amount.value === '0.00' || !request.reason.trim() ? 'FAILED' : 'COMPLETED'
    };
  }
};

const amountKopecks = z.int().positive().optional();
const cardPayment = z.strictObject({
  amountKopecks,
  method: z.literal('card').default('card'),
  cardToken: z.enum(['tok_success', 'tok_declined'])
}).transform(({ method, cardToken, amountKopecks }): Payment => ({
  method, amountKopecks,
  async pay(paymentId, amount) {
    return cardGateway.charge(cardToken, amount, paymentId);
  }
}));

const paypalPayment = z.strictObject({
  amountKopecks,
  method: z.literal('paypal'),
  approvalId: z.enum(['pp_approved', 'pp_declined'])
}).transform(({ method, approvalId, amountKopecks }): Payment => ({
  method, amountKopecks,
  async pay(paymentId, amount) {
    const result = await paypalGateway.capture({
      approvalId,
      invoiceId: String(paymentId),
      amount: paypalAmount(amount)
    });
    return result.status === 'COMPLETED';
  }
}));

export const paymentSchema = z.union([cardPayment, paypalPayment]);

// Each successful charge has its own reference, including repeated uses of one method.
type RefundHandler = (id: number, amount: Money, reason: string, returnId?: number) => Promise<string | null>;
const refundByMethod: Record<Payment['method'], RefundHandler> = {
  async card(id, amount, reason, returnId) {
    return cardGateway.refund(id, amount, reason, returnId);
  },
  async paypal(id, amount, reason, returnId) {
    const result = await paypalGateway.refundInvoice({
      invoiceId: String(id),
      returnId,
      reason,
      amount: paypalAmount(amount)
    });
    return result.status === 'COMPLETED' ? result.id : null;
  }
};

export async function refund(method: Payment['method'], paymentId: number, amount: Money, reason: string, returnId?: number) {
  const reference = await refundByMethod[method](paymentId, amount, reason, returnId);
  if (!reference) throw new ApiError(502, 'Провайдер отклонил возврат');
  return reference;
}
