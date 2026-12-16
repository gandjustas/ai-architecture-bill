type Cancellation = {
  id: string;
  user_id: string;
  total_kopecks: number;
  payment_method: 'card' | 'paypal' | null;
  refund_id: string | null;
};

// Заглушка отправки в личный кабинет покупателя.
export function notifyCancellation(order: Cancellation) {
  const refund = order.refund_id
    ? ` Возвращено ${order.total_kopecks} коп. через ${order.payment_method === 'paypal' ? 'PayPal' : 'карточный шлюз'}.`
    : '';
  console.info('Уведомление покупателю', {
    recipient: order.user_id,
    message: `Заказ ${order.id} отменён.${refund}`
  });
}
