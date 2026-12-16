export interface OrderCancelledNotification {
  email: string;
  orderId: number;
  refundAmountKopecks: number | null;
}

// Заглушка отправки: пишем письмо в лог вместо реального почтового сервиса.
export async function sendOrderCancelledNotification(
  notification: OrderCancelledNotification
): Promise<void> {
  const refundText =
    notification.refundAmountKopecks !== null
      ? `, возврат ${notification.refundAmountKopecks} коп. через провайдера оплаты`
      : '';
  console.log(
    `[notification] To: ${notification.email} — заказ №${notification.orderId} отменён${refundText}`
  );
}
