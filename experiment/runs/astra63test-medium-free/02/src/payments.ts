import { z } from 'zod';
import { ApiError } from './db';

export interface Payment {
  method: 'card' | 'paypal';
  pay(orderId: number, amountKopecks: number): Promise<boolean>;
}

// The card gateway takes a token and an integer amount.
const card = {
  charge(cardToken: string, amountKopecks: number) {
    return cardToken === 'tok_success' && amountKopecks > 0;
  },
  refund(orderId: number, amountKopecks: number) {
    return amountKopecks > 0 ? 'card-refund-' + orderId : null;
  }
};

// PayPal captures an approved payment and returns a structured response.
const paypal = {
  async capture(request: {
    approvalId: string;
    invoiceId: string;
    amount: { currency: 'RUB'; value: string };
  }) {
    return {
      invoiceId: request.invoiceId,
      status: request.approvalId === 'pp_approved' ? 'COMPLETED' : 'DECLINED'
    };
  },
  async refundInvoice(request: { invoiceId: string; amount: { currency: 'RUB'; value: string } }) {
    return {
      id: 'paypal-refund-' + request.invoiceId,
      status: request.amount.value === '0.00' ? 'FAILED' : 'COMPLETED'
    };
  }
};

export function rubles(kopecks: number) {
  const digits = String(kopecks).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

const cardPayment = z.strictObject({
  method: z.literal('card').default('card'),
  cardToken: z.enum(['tok_success', 'tok_declined'])
}).transform(({ method, cardToken }): Payment => ({
  method,
  async pay(_orderId, amountKopecks) {
    return card.charge(cardToken, amountKopecks);
  }
}));

const paypalPayment = z.strictObject({
  method: z.literal('paypal'),
  approvalId: z.enum(['pp_approved', 'pp_declined'])
}).transform(({ method, approvalId }): Payment => ({
  method,
  async pay(orderId, amountKopecks) {
    const result = await paypal.capture({
      approvalId,
      invoiceId: String(orderId),
      amount: { currency: 'RUB', value: rubles(amountKopecks) }
    });
    return result.status === 'COMPLETED';
  }
}));

export const paymentSchema = z.union([cardPayment, paypalPayment]);

// Each stub uses the shop order number as the original payment reference.
const refundByMethod: Record<Payment['method'], (id: number, amount: number) => Promise<string | null>> = {
  async card(id, amount) {
    return card.refund(id, amount);
  },
  async paypal(id, amount) {
    const result = await paypal.refundInvoice({
      invoiceId: String(id),
      amount: { currency: 'RUB', value: rubles(amount) }
    });
    return result.status === 'COMPLETED' ? result.id : null;
  }
};

export async function refund(method: Payment['method'] | null, orderId: number, amountKopecks: number) {
  if (!method) throw new ApiError(409, 'Неизвестен способ оплаты заказа');
  const reference = await refundByMethod[method](orderId, amountKopecks);
  if (!reference) throw new ApiError(502, 'Провайдер отклонил возврат');
  return reference;
}
