import { z } from 'zod';
import { ApiError } from './db';
import { Currency, decimalAmount, Money } from './money';

export interface Payment {
  method: 'card' | 'paypal';
  pay(orderId: number, amount: Money): Promise<boolean>;
}

// The card gateway takes a token and an integer amount.
export const cardGateway = {
  charge(cardToken: string, amount: Money) {
    return cardToken === 'tok_success' && amount.minor > 0;
  },
  refund(orderId: number, amount: Money, reason: string) {
    return amount.minor > 0 && reason.trim() ? 'card-refund-' + orderId : null;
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
  async refundInvoice(request: { invoiceId: string; amount: PayPalAmount; reason: string }) {
    return {
      id: 'paypal-refund-' + request.invoiceId,
      status: request.amount.value === '0.00' || !request.reason.trim() ? 'FAILED' : 'COMPLETED'
    };
  }
};

const cardPayment = z.strictObject({
  method: z.literal('card').default('card'),
  cardToken: z.enum(['tok_success', 'tok_declined'])
}).transform(({ method, cardToken }): Payment => ({
  method,
  async pay(_orderId, amount) {
    return cardGateway.charge(cardToken, amount);
  }
}));

const paypalPayment = z.strictObject({
  method: z.literal('paypal'),
  approvalId: z.enum(['pp_approved', 'pp_declined'])
}).transform(({ method, approvalId }): Payment => ({
  method,
  async pay(orderId, amount) {
    const result = await paypalGateway.capture({
      approvalId,
      invoiceId: String(orderId),
      amount: paypalAmount(amount)
    });
    return result.status === 'COMPLETED';
  }
}));

export const paymentSchema = z.union([cardPayment, paypalPayment]);

// Each stub uses the shop order number as the original payment reference.
type RefundHandler = (id: number, amount: Money, reason: string) => Promise<string | null>;
const refundByMethod: Record<Payment['method'], RefundHandler> = {
  async card(id, amount, reason) {
    return cardGateway.refund(id, amount, reason);
  },
  async paypal(id, amount, reason) {
    const result = await paypalGateway.refundInvoice({
      invoiceId: String(id),
      reason,
      amount: paypalAmount(amount)
    });
    return result.status === 'COMPLETED' ? result.id : null;
  }
};

export async function refund(method: Payment['method'] | null, orderId: number, amount: Money, reason: string) {
  if (!method) throw new ApiError(409, 'Неизвестен способ оплаты заказа');
  const reference = await refundByMethod[method](orderId, amount, reason);
  if (!reference) throw new ApiError(502, 'Провайдер отклонил возврат');
  return reference;
}
