import { decimalAmount, type Currency } from './money.js';

type Cancellation = {
  id: string;
  user_id: string;
  currency: Currency;
  payments: {
    amount_kopecks: number;
    payment_method: 'card' | 'paypal';
    refund_id: string | null;
  }[];
  cancellation_reason: string;
};

// Заглушка отправки в личный кабинет покупателя.
export function notifyCancellation(order: Cancellation) {
  const refund = order.payments.filter(p => p.refund_id).map(p => {
    const provider = p.payment_method === 'paypal' ? 'PayPal' : 'карточный шлюз';
    return ` Возвращено ${decimalAmount(p.amount_kopecks)} ${order.currency} через ${provider}.`;
  }).join('');
  console.info('Уведомление покупателю', {
    recipient: order.user_id,
    message: `Заказ ${order.id} отменён.${refund} Причина отмены — ${order.cancellation_reason}`
  });
}
