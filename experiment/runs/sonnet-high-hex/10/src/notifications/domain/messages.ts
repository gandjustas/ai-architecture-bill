import { Currency, formatMoney } from '../../shared/kernel/money';

export interface NotificationMessage {
  to: string;
  subject: string;
  body: string;
}

/** Текст уведомления покупателю об отмене заказа. */
export function orderCancelledMessage(input: {
  to: string;
  customerName: string;
  orderId: string;
  currency: Currency;
  refundedKopecks: number;
  /** Причина отмены, которую указал отменяющий. */
  reason: string;
}): NotificationMessage {
  const refundLine =
    input.refundedKopecks > 0
      ? `Мы вернули ${formatMoney(input.refundedKopecks, input.currency)} тем же способом, которым вы оплачивали заказ.`
      : 'Оплата по заказу не списывалась.';
  return {
    to: input.to,
    subject: `Заказ ${input.orderId} отменён`,
    body: `Здравствуйте, ${input.customerName}!\nВаш заказ ${input.orderId} отменён.\nПричина отмены: ${input.reason}\n${refundLine}`,
  };
}
