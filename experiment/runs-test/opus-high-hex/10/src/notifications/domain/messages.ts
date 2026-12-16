/** Шаблоны текстов уведомлений — чистые функции без зависимостей. */
import type { Currency } from '../../shared/domain/money';

const METHOD_TITLES: Record<string, string> = {
  card: 'на банковскую карту',
  paypal: 'на счёт PayPal',
};

const CURRENCY_SIGNS: Record<Currency, string> = { RUB: '₽', USD: '$', EUR: '€' };

/** 123456789 минимальных единиц (копеек/центов) → "1 234 567,89 ₽" / "… $" / "… €" */
export function formatMoney(minorUnits: number, currency: Currency): string {
  const major = Math.floor(minorUnits / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${major},${String(minorUnits % 100).padStart(2, '0')} ${CURRENCY_SIGNS[currency]}`;
}

export interface OrderCancelledMessageInput {
  readonly recipientName: string;
  readonly orderId: string;
  readonly totalKopecks: number;
  readonly currency: Currency;
  readonly cancelledBy: 'customer' | 'staff';
  /** Причина, указанная отменившим. */
  readonly reason: string;
  /** Возвраты всех успешных платежей; пусто — заказ не оплачивался. */
  readonly refunds: readonly { readonly amountKopecks: number; readonly currency: Currency; readonly method: string }[];
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export function orderCancelledMessage(input: OrderCancelledMessageInput): { subject: string; body: string } {
  const who = input.cancelledBy === 'staff' ? 'Магазин отменил ваш заказ' : 'Ваш заказ отменён';
  const lines = [
    `Здравствуйте, ${input.recipientName}!`,
    '',
    `${who} № ${input.orderId} на сумму ${formatMoney(input.totalKopecks, input.currency)}.`,
    `Причина отмены: ${input.reason}`,
    '',
    'Состав заказа:',
    ...input.items.map((i) => `  • ${i.productName} × ${i.quantity}`),
    '',
  ];
  if (input.refunds.length > 0) {
    // По строке на каждый возвращённый платёж: заказ мог быть оплачен частями разными способами.
    for (const refund of input.refunds) {
      const where = METHOD_TITLES[refund.method] ?? 'тем же способом, которым вы платили';
      lines.push(`Мы вернули ${formatMoney(refund.amountKopecks, refund.currency)} ${where}.`);
    }
    lines.push('Срок зачисления зависит от платёжной системы.');
  } else {
    lines.push('Заказ не был оплачен, списаний не было.');
  }
  return { subject: `Заказ № ${input.orderId} отменён`, body: lines.join('\n') };
}
