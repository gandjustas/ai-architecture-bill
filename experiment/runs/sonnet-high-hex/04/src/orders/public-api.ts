/**
 * Публичный контракт контекста orders для других контекстов (payments).
 * Другие контексты могут импортировать из orders ТОЛЬКО этот файл.
 */

import { Currency } from '../shared/kernel/money';

export interface PayableOrder {
  orderId: string;
  /** Сумма в минимальных единицах валюты заказа. */
  amountKopecks: number;
  /** Валюта заказа: платёж и возврат проводятся в ней. */
  currency: Currency;
}

export interface OrdersApi {
  /**
   * Проверяет, что заказ принадлежит плательщику и ещё не оплачен, и переводит его в
   * состояние «оплата в процессе» (в этом состоянии заказ нельзя отменить).
   * Итог оплаты заказ узнаёт из событий payments.payment-succeeded / payments.payment-failed.
   */
  beginPayment(orderId: string, payerId: string): Promise<PayableOrder>;
}
