// Заглушка карточного шлюза: charge по номеру карты (16 цифр), refund по транзакции.
// Валюта передаётся в шлюз при оплате и хранится вместе с транзакцией;
// возвраты могут быть частичными, в сумме не больше суммы платежа.

interface CardTransaction {
  amount_cents: number;
  currency: string;
  refunded_cents: number;
}

const cardTransactions = new Map<string, CardTransaction>();
let cardSeq = 0;

function decline(message: string): never {
  const err = new Error(message) as Error & { status: number };
  err.status = 402;
  throw err;
}

export function chargeCard(cardNumber: string, amountCents: number, currency: string) {
  const digits = String(cardNumber).replace(/\D/g, '');
  if (digits.length !== 16) {
    decline('payment declined: invalid card number');
  }
  const id = `TXN-${++cardSeq}`;
  cardTransactions.set(id, { amount_cents: amountCents, currency, refunded_cents: 0 });
  return { ok: true as const, amount_cents: amountCents, currency, transaction_id: id };
}

export function refundCard(transactionId: unknown, amountCents: number, currency: unknown) {
  const id = typeof transactionId === 'string' ? transactionId : '';
  const cur = typeof currency === 'string' ? currency : '';
  const txn = cardTransactions.get(id);
  if (!txn || txn.currency !== cur) {
    decline('card gateway: nothing to refund for this transaction');
  }
  if (amountCents < 1 || amountCents > txn.amount_cents - txn.refunded_cents) {
    decline('card gateway: refund exceeds the charge amount');
  }
  txn.refunded_cents += amountCents;
  return { ok: true as const, transaction_id: id, amount_cents: amountCents, currency: cur };
}

// Заглушка PayPal: API двухшаговый и не похож на карточный.
// 1) createPayment — сервис создаёт платёж и получает ссылку для одобрения покупателем;
// 2) executePayment — после одобрения покупателем (payer_id) платёж подтверждается;
// 3) refund — частичный возврат денег по исполненному платежу в той же валюте.
// Созданный платёж привязан к конкретному заказу: чужим заказом его оплатить нельзя.

interface PayPalPayment {
  order_id: number;
  amount_cents: number;
  currency: string;
  refunded_cents: number;
}

const pendingPayments = new Map<string, PayPalPayment>(); // создан, ждёт одобрения
const executedPayments = new Map<string, PayPalPayment>(); // исполнен, можно возвращать деньги
let paypalSeq = 0;

export function payPalCreatePayment(orderId: number, amountCents: number, currency: string) {
  const id = `PAY-${++paypalSeq}`;
  pendingPayments.set(id, { order_id: orderId, amount_cents: amountCents, currency, refunded_cents: 0 });
  return {
    id,
    amount_cents: amountCents,
    currency,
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
  return { ok: true as const, payment_id: id, amount_cents: payment.amount_cents, currency: payment.currency };
}

export function payPalRefund(paymentId: unknown, amountCents: number, currency: unknown) {
  const id = typeof paymentId === 'string' ? paymentId : '';
  const cur = typeof currency === 'string' ? currency : '';
  const payment = executedPayments.get(id);
  if (!payment || payment.currency !== cur) {
    decline('paypal: nothing to refund for this payment');
  }
  if (amountCents < 1 || amountCents > payment.amount_cents - payment.refunded_cents) {
    decline('paypal: refund exceeds the payment amount');
  }
  payment.refunded_cents += amountCents;
  return { ok: true as const, payment_id: id, amount_cents: amountCents, currency: cur };
}

