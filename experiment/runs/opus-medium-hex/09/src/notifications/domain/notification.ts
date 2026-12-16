import { Currency, MINOR_UNITS_PER_MAJOR } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';

/** Сообщение покупателю. Канал доставки (email, SMS…) решает адаптер. */
export interface Notification {
  recipientEmail: string;
  subject: string;
  body: string;
}

export type PaymentMethodLabel = 'CARD' | 'PAYPAL';

const CURRENCY_SIGNS: Record<Currency, string> = { RUB: '₽', USD: '$', EUR: '€' };

/** 399800 RUB → "3 998,00 ₽"; 4999 USD → "49,99 $" (русский формат чисел). */
export function formatMoney(amount: Money): string {
  const perMajor = MINOR_UNITS_PER_MAJOR[amount.currency];
  const digits = Math.round(Math.log10(perMajor));
  const major = Math.floor(amount.amountMinor / perMajor)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const minor = (amount.amountMinor % perMajor).toString().padStart(digits, '0');
  const number = digits === 0 ? major : `${major},${minor}`;
  return `${number} ${CURRENCY_SIGNS[amount.currency]}`;
}

const METHOD_NAMES: Record<PaymentMethodLabel, string> = {
  CARD: 'на банковскую карту',
  PAYPAL: 'на счёт PayPal',
};

/** Шаблоны уведомлений — чистые функции без зависимостей. */
export const NotificationTemplates = {
  orderCancelled(email: string, orderId: string, reason: string, refundExpected: boolean): Notification {
    return {
      recipientEmail: email,
      subject: `Заказ ${orderId} отменён`,
      body:
        `Ваш заказ ${orderId} отменён. Причина: ${reason}.` +
        (refundExpected ? ' Деньги будут возвращены тем же способом, которым вы оплатили заказ.' : ''),
    };
  },

  refundIssued(email: string, orderId: string, amount: Money, method: PaymentMethodLabel, reason: string): Notification {
    return {
      recipientEmail: email,
      subject: `Возврат по заказу ${orderId}`,
      body: `Мы вернули ${formatMoney(amount)} ${METHOD_NAMES[method]} по заказу ${orderId}. ` +
        `Причина возврата: ${reason}. ` +
        'Срок зачисления зависит от вашего банка или платёжной системы.',
    };
  },
};
