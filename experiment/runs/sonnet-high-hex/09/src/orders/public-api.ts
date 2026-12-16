/**
 * Публичный контракт контекста orders для других контекстов (payments).
 * Другие контексты могут импортировать из orders ТОЛЬКО этот файл.
 */

import { Currency } from '../shared/kernel/money';
import { Region } from '../shared/kernel/region';

export interface PayableOrder {
  orderId: string;
  /** Сумма этого платежа (части заказа) в минимальных единицах валюты заказа. */
  amountKopecks: number;
  /** Валюта заказа: платёж и возврат проводятся в ней. */
  currency: Currency;
  /**
   * Регион заказа (регион доставки, нормализованный). Платёж запоминает его, чтобы поддержка видела
   * платежи только по заказам своего региона.
   */
  region: Region;
}

export interface OrdersApi {
  /**
   * Проверяет, что заказ принадлежит плательщику и ещё не оплачен полностью, резервирует сумму под платёж и
   * переводит заказ в «оплата в процессе» (в этом состоянии заказ нельзя отменить).
   * Заказ можно оплачивать частями: amountKopecks - сумма этого платежа; не задана - платится весь остаток.
   * Сумма больше остатка (переплата) отклоняется. Возвращает сумму, на которую нужно провести платёж.
   * Итог платежа заказ узнаёт из событий payments.payment-succeeded / payments.payment-failed.
   */
  beginPayment(orderId: string, payerId: string, amountKopecks?: number): Promise<PayableOrder>;
}
