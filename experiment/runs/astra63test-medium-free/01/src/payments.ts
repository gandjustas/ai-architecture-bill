import { z } from 'zod';

export interface Payment {
  method: 'card' | 'paypal';
  pay(orderId: number, amountKopecks: number): Promise<boolean>;
}

// The card gateway takes a token and an integer amount.
function chargeCard(cardToken: string, amountKopecks: number) {
  return cardToken === 'tok_success' && amountKopecks > 0;
}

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
    return chargeCard(cardToken, amountKopecks);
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
