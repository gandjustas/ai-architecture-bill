import { decimalAmount, type Currency } from './money.js';

type Cancellation = {
  id: string;
  user_id: string;
  total_kopecks: number;
  currency: Currency;
  payment_method: 'card' | 'paypal' | null;
  refund_id: string | null;
  cancellation_reason: string;
};

// Заглушка отправки в личный кабинет покупателя.
export function notifyCancellation(order: Cancellation) {
  const refund = order.refund_id
    ? ` Возвращено ${decimalAmount(order.total_kopecks)} ${order.currency} через ${order.payment_method === 'paypal' ? 'PayPal' : 'карточный шлюз'}.`
    : '';
  console.info('Уведомление покупателю', {
    recipient: order.user_id,
    message: `Заказ ${order.id} отменён.${refund} Причина отмены — ${order.cancellation_reason}`
  });
}
