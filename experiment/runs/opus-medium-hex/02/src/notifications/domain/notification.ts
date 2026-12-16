import { Money } from '../../shared/domain/money';

/** Сообщение покупателю. Канал доставки (email, SMS…) решает адаптер. */
export interface Notification {
  recipientEmail: string;
  subject: string;
  body: string;
}

export type PaymentMethodLabel = 'CARD' | 'PAYPAL';

/** 399800 → "3 998,00 ₽" */
export function formatRubles(amount: Money): string {
  const rubles = Math.floor(amount.kopecks / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const kopecks = (amount.kopecks % 100).toString().padStart(2, '0');
  return `${rubles},${kopecks} ₽`;
}

const METHOD_NAMES: Record<PaymentMethodLabel, string> = {
  CARD: 'на банковскую карту',
  PAYPAL: 'на счёт PayPal',
};

/** Шаблоны уведомлений — чистые функции без зависимостей. */
export const NotificationTemplates = {
  orderCancelled(email: string, orderId: string, refundExpected: boolean): Notification {
    return {
      recipientEmail: email,
      subject: `Заказ ${orderId} отменён`,
      body: refundExpected
        ? `Ваш заказ ${orderId} отменён. Деньги будут возвращены тем же способом, которым вы оплатили заказ.`
        : `Ваш заказ ${orderId} отменён.`,
    };
  },

  refundIssued(email: string, orderId: string, amount: Money, method: PaymentMethodLabel): Notification {
    return {
      recipientEmail: email,
      subject: `Возврат по заказу ${orderId}`,
      body: `Мы вернули ${formatRubles(amount)} ${METHOD_NAMES[method]} по заказу ${orderId}. ` +
        'Срок зачисления зависит от вашего банка или платёжной системы.',
    };
  },
};
