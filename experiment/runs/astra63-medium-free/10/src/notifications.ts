import { decimalAmount, type Currency } from './money.js';

type Cancellation = {
  id: string;
  user_id: string;
  currency: Currency;
  payments: {
    payment_method: 'card' | 'paypal';
    refunds: { operation_id: string; amount_kopecks: number }[];
  }[];
  cancellation_reason: string;
};

// Заглушка отправки в личный кабинет покупателя.
export function notifyCancellation(order: Cancellation, operationId: string | null) {
  const refund = order.payments.map(p => {
    const part = p.refunds.find(r => r.operation_id === operationId);
    if (!part) return '';
    const provider = p.payment_method === 'paypal' ? 'PayPal' : 'карточный шлюз';
    return ` Возвращено ${decimalAmount(part.amount_kopecks)} ${order.currency} через ${provider}.`;
  }).join('');
  console.info('Уведомление покупателю', {
    recipient: order.user_id,
    message: `Заказ ${order.id} отменён.${refund} Причина отмены — ${order.cancellation_reason}`
  });
}
