/**
 * Возвраты по заказам: распределение частичных/полных возвратов по
 * успешным платежам заказа и расчёт суммы возврата за возвращённые позиции.
 */

export interface PaymentLike {
  id: number;
  amount_kopecks: number;
  method: string;
  card_last4?: string | null;
  provider_order_id?: string | null;
}

/**
 * Распределяет возвращённую сумму по успешным платежам пропорционально их суммам.
 * Остаток (округление) прибавляется к последнему платежу — сумма частей точно равна total.
 */
export function distributeRefund(payments: PaymentLike[], total: number): number[] {
  const paid = payments.reduce((sum, p) => sum + p.amount_kopecks, 0);
  if (paid <= 0 || total <= 0) {
    return payments.map(() => 0);
  }
  const portions = payments.map((p) => Math.floor((total * p.amount_kopecks) / paid));
  const remainder = total - portions.reduce((sum, x) => sum + x, 0);
  if (payments.length > 0) {
    portions[portions.length - 1] += remainder;
  }
  return portions;
}

/**
 * Сумма возврата за возвращённые позиции с учётом скидки заказа.
 * Скидка раскладывается пропорционально сырой сумме возвращённых позиций.
 */
export function computeRefundAmount(
  rawSum: number,
  orderSubtotal: number,
  orderDiscount: number,
): number {
  if (rawSum <= 0) return 0;
  if (orderSubtotal <= 0 || orderDiscount <= 0) return rawSum;
  const discountPortion = Math.floor((rawSum * orderDiscount) / orderSubtotal);
  return rawSum - discountPortion;
}
