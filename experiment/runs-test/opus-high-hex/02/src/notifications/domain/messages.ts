/** Шаблоны текстов уведомлений — чистые функции без зависимостей. */

const METHOD_TITLES: Record<string, string> = {
  card: 'на банковскую карту',
  paypal: 'на счёт PayPal',
};

/** 123456789 копеек → "1 234 567,89 ₽" */
export function formatRubles(kopecks: number): string {
  const rubles = Math.floor(kopecks / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${rubles},${String(kopecks % 100).padStart(2, '0')} ₽`;
}

export interface OrderCancelledMessageInput {
  readonly recipientName: string;
  readonly orderId: string;
  readonly totalKopecks: number;
  readonly cancelledBy: 'customer' | 'admin';
  readonly refund: { readonly amountKopecks: number; readonly method: string } | null;
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export function orderCancelledMessage(input: OrderCancelledMessageInput): { subject: string; body: string } {
  const who = input.cancelledBy === 'admin' ? 'Магазин отменил ваш заказ' : 'Ваш заказ отменён';
  const lines = [
    `Здравствуйте, ${input.recipientName}!`,
    '',
    `${who} № ${input.orderId} на сумму ${formatRubles(input.totalKopecks)}.`,
    '',
    'Состав заказа:',
    ...input.items.map((i) => `  • ${i.productName} × ${i.quantity}`),
    '',
  ];
  if (input.refund) {
    const where = METHOD_TITLES[input.refund.method] ?? 'тем же способом, которым вы платили';
    lines.push(`Мы вернули ${formatRubles(input.refund.amountKopecks)} ${where}. Срок зачисления зависит от платёжной системы.`);
  } else {
    lines.push('Заказ не был оплачен, списаний не было.');
  }
  return { subject: `Заказ № ${input.orderId} отменён`, body: lines.join('\n') };
}
