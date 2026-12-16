export interface CardData { number: string; expiry: string; cvc: string }
export interface PaymentResult { success: boolean; transactionId?: string; error?: string }

// Заглушка платёжного шлюза: карта, оканчивающаяся на 0000, отклоняется.
export async function chargeCard(card: CardData, amountKopecks: number, currency: string = 'RUB'): Promise<PaymentResult> {
  const digits = String(card.number).replace(/\s|-/g, '');
  if (!/^\d{13,19}$/.test(digits)) return { success: false, error: 'invalid card number' };
  if (digits.endsWith('0000')) return { success: false, error: 'card declined' };
  if (!['RUB', 'USD', 'EUR'].includes(currency)) return { success: false, error: 'unsupported currency' };
  if (amountKopecks < 0) return { success: false, error: 'invalid amount' };
  return { success: true, transactionId: 'stub-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
}

export interface RefundResult { success: boolean; refundId?: string; error?: string }
export async function refundCard(transactionId: string, amountKopecks: number, currency: string = 'RUB', reason: string = ''): Promise<RefundResult> {
  if (!['RUB', 'USD', 'EUR'].includes(currency)) return { success: false, error: 'unsupported currency' };
  if (!transactionId || amountKopecks < 0) return { success: false, error: 'invalid refund' };
  void reason; // причина передаётся шлюзу вместе с возвратом
  return { success: true, refundId: 'stub-refund-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
}
