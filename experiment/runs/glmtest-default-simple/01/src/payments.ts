// Заглушка карточного шлюза: платёж проходит, если номер карты состоит из 16 цифр.
export function chargeCard(cardNumber: string, amountCents: number): { ok: true; amount_cents: number } {
  const digits = String(cardNumber).replace(/\D/g, '');
  if (digits.length !== 16) {
    const err = new Error('payment declined: invalid card number') as Error & { status: number };
    err.status = 402;
    throw err;
  }
  return { ok: true, amount_cents: amountCents };
}

// Заглушка PayPal: API двухшаговый и не похож на карточный.
// 1) createPayment — сервис создаёт платёж и получает ссылку для одобрения покупателем;
// 2) executePayment — после одобрения покупателем (payer_id) платёж подтверждается.
// Созданный платёж привязан к конкретному заказу: чужим заказом его оплатить нельзя.

interface PendingPayment {
  order_id: number;
  amount_cents: number;
}

const pendingPayments = new Map<string, PendingPayment>();
let paymentSeq = 0;

function paypalDecline(message: string): never {
  const err = new Error(message) as Error & { status: number };
  err.status = 402;
  throw err;
}

export function payPalCreatePayment(orderId: number, amountCents: number) {
  const id = `PAY-${++paymentSeq}`;
  pendingPayments.set(id, { order_id: orderId, amount_cents: amountCents });
  return {
    id,
    amount_cents: amountCents,
    approval_url: `https://paypal.example.com/checkout/${id}`,
  };
}

export function payPalExecutePayment(paymentId: unknown, payerId: unknown, orderId: number) {
  const id = typeof paymentId === 'string' ? paymentId : '';
  const payment = pendingPayments.get(id);
  if (!payment || payment.order_id !== orderId) {
    paypalDecline('paypal: unknown payment for this order');
  }
  if (typeof payerId !== 'string' || payerId.trim() === '') {
    paypalDecline('paypal: buyer has not approved the payment');
  }
  pendingPayments.delete(id);
  return { ok: true, payment_id: id, amount_cents: payment.amount_cents };
}
