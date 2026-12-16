import { Currency } from '../types';

export interface OrderCancelledNotification {
  email: string;
  orderId: number;
  reason: string;
  refundAmountKopecks: number | null;
  currency: Currency;
}

// Заглушка отправки: пишем письмо в лог вместо реального почтового сервиса.
export async function sendOrderCancelledNotification(
  notification: OrderCancelledNotification
): Promise<void> {
  const refundText =
    notification.refundAmountKopecks !== null
      ? `, возврат ${notification.refundAmountKopecks} мин. единиц ${notification.currency} через провайдера оплаты`
      : '';
  console.log(
    `[notification] To: ${notification.email} — заказ №${notification.orderId} отменён, причина: «${notification.reason}»${refundText}`
  );
}
