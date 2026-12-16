// Заглушка карточного шлюза: charge по номеру карты (16 цифр), refund по транзакции.
const cardTransactions = new Map<string, number>(); // transaction_id -> amount_cents
let cardSeq = 0;

function decline(message: string): never {
  const err = new Error(message) as Error & { status: number };
  err.status = 402;
  throw err;
}

export function chargeCard(cardNumber: string, amountCents: number) {
  const digits = String(cardNumber).replace(/\D/g, '');
  if (digits.length !== 16) {
    decline('payment declined: invalid card number');
  }
  const id = `TXN-${++cardSeq}`;
  cardTransactions.set(id, amountCents);
  return { ok: true as const, amount_cents: amountCents, transaction_id: id };
}

export function refundCard(transactionId: unknown, amountCents: number) {
  const id = typeof transactionId === 'string' ? transactionId : '';
  const charged = cardTransactions.get(id);
  if (!charged || charged !== amountCents) {
    decline('card gateway: nothing to refund for this transaction');
  }
  cardTransactions.delete(id);
  return { ok: true as const, transaction_id: id, amount_cents: amountCents };
}

// Заглушка PayPal: API двухшаговый и не похож на карточный.
// 1) createPayment — сервис создаёт платёж и получает ссылку для одобрения покупателем;
// 2) executePayment — после одобрения покупателем (payer_id) платёж подтверждается;
// 3) refund — возврат денег по исполненному платежу.
// Созданный платёж привязан к конкретному заказу: чужим заказом его оплатить нельзя.

interface PayPalPayment {
  order_id: number;
  amount_cents: number;
}

const pendingPayments = new Map<string, PayPalPayment>(); // создан, ждёт одобрения
const executedPayments = new Map<string, PayPalPayment>(); // исполнен, можно вернуть деньги
let paypalSeq = 0;

export function payPalCreatePayment(orderId: number, amountCents: number) {
  const id = `PAY-${++paypalSeq}`;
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
    decline('paypal: unknown payment for this order');
  }
  if (typeof payerId !== 'string' || payerId.trim() === '') {
    decline('paypal: buyer has not approved the payment');
  }
  pendingPayments.delete(id);
  executedPayments.set(id, payment);
  return { ok: true as const, payment_id: id, amount_cents: payment.amount_cents };
}

export function payPalRefund(paymentId: unknown, amountCents: number) {
  const id = typeof paymentId === 'string' ? paymentId : '';
  const payment = executedPayments.get(id);
  if (!payment || payment.amount_cents !== amountCents) {
    decline('paypal: nothing to refund for this payment');
  }
  executedPayments.delete(id);
  return { ok: true as const, payment_id: id, amount_cents: amountCents };
}
