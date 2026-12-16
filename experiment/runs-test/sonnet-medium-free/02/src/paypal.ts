// Заглушка PayPal-подобного API (двухшаговый: создание платежа -> подтверждение/capture).
// Плательщик с email, начинающимся на "declined", не подтверждает платёж.
export interface PayPalPayment { id: string; status: 'CREATED'; amount: { value: string; currency_code: 'RUB' }; payer_email: string }
export interface PayPalCapture { id: string; status: 'COMPLETED' | 'DECLINED'; capture_id?: string }

export const paypalApi = {
  refund: (captureId: string, amountKopecks: number) => refundCapture(captureId, amountKopecks),
  async createPayment(amountKopecks: number, payerEmail: string): Promise<PayPalPayment> {
    const value = (Math.floor(amountKopecks / 100)) + '.' + String(amountKopecks % 100).padStart(2, '0');
    return { id: 'PAY-' + Math.random().toString(36).slice(2, 12).toUpperCase(), status: 'CREATED', amount: { value, currency_code: 'RUB' }, payer_email: payerEmail };
  },
  async capture(p: PayPalPayment): Promise<PayPalCapture> {
    if (p.payer_email.toLowerCase().startsWith('declined')) return { id: p.id, status: 'DECLINED' };
    return { id: p.id, status: 'COMPLETED', capture_id: 'CAP-' + Math.random().toString(36).slice(2, 12).toUpperCase() };
  },
};

export interface PayPalRefund { id: string; status: 'COMPLETED' | 'FAILED'; amount: { value: string; currency_code: 'RUB' } }
export async function refundCapture(captureId: string, amountKopecks: number): Promise<PayPalRefund> {
  const value = Math.floor(amountKopecks / 100) + '.' + String(amountKopecks % 100).padStart(2, '0');
  return { id: 'REF-' + Math.random().toString(36).slice(2, 12).toUpperCase(), status: captureId ? 'COMPLETED' : 'FAILED', amount: { value, currency_code: 'RUB' } };
}
