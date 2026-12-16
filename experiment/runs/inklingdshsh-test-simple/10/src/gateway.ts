// Платёжный шлюз — заглушка.
// Карта 4000000000000002 всегда отклоняется, остальные проходят.

const CURRENCIES = ['RUB', 'USD', 'EUR'];

function checkCurrency(currency: string): boolean {
  return typeof currency === 'string' && CURRENCIES.includes(currency);
}

export function chargeCard(
  cardNumber: string,
  amountCents: number,
  currency = 'RUB'
): { ok: boolean; code: string; currency?: string } {
  if (!cardNumber || cardNumber.replace(/[\s-]/g, '').length < 12) {
    return { ok: false, code: 'invalid_card' };
  }
  if (cardNumber.replace(/[\s-]/g, '') === '4000000000000002') {
    return { ok: false, code: 'declined' };
  }
  if (amountCents <= 0) {
    return { ok: false, code: 'invalid_amount' };
  }
  if (!checkCurrency(currency)) {
    return { ok: false, code: 'invalid_currency' };
  }
  return { ok: true, code: 'mock_' + Math.random().toString(36).slice(2, 10), currency };
}

export function refundCard(
  transactionCode: string,
  amountCents: number,
  currency = 'RUB',
  reason?: string
): { ok: boolean; code: string; currency?: string; reason?: string } {
  if (!transactionCode || !transactionCode.startsWith('mock_')) {
    return { ok: false, code: 'invalid_transaction' };
  }
  if (amountCents <= 0) {
    return { ok: false, code: 'invalid_amount' };
  }
  if (!checkCurrency(currency)) {
    return { ok: false, code: 'invalid_currency' };
  }
  return { ok: true, code: 'mock_refund_' + Math.random().toString(36).slice(2, 10), currency, reason };
}
