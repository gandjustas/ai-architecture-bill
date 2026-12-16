// Заглушка платёжного шлюза: платёж проходит, если номер карты состоит из 16 цифр.
export function chargeCard(cardNumber: string, amountCents: number): { ok: true; amount_cents: number } {
  const digits = String(cardNumber).replace(/\D/g, '');
  if (digits.length !== 16) {
    const err = new Error('payment declined: invalid card number') as Error & { status: number };
    err.status = 402;
    throw err;
  }
  return { ok: true, amount_cents: amountCents };
}
