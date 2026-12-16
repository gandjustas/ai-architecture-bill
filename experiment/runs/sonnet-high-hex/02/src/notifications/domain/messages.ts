export interface NotificationMessage {
  to: string;
  subject: string;
  body: string;
}

/** Форматирование копеек в рубли: 123450 -> "1234.50 RUB". */
export function formatKopecks(kopecks: number): string {
  const whole = Math.floor(kopecks / 100);
  const fraction = String(kopecks % 100).padStart(2, '0');
  return `${whole}.${fraction} RUB`;
}

/** Текст уведомления покупателю об отмене заказа. */
export function orderCancelledMessage(input: {
  to: string;
  customerName: string;
  orderId: string;
  refundedKopecks: number;
}): NotificationMessage {
  const refundLine =
    input.refundedKopecks > 0
      ? `Мы вернули ${formatKopecks(input.refundedKopecks)} тем же способом, которым вы оплачивали заказ.`
      : 'Оплата по заказу не списывалась.';
  return {
    to: input.to,
    subject: `Заказ ${input.orderId} отменён`,
    body: `Здравствуйте, ${input.customerName}!\nВаш заказ ${input.orderId} отменён. ${refundLine}`,
  };
}
