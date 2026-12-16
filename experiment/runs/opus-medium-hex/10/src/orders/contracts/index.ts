/**
 * Публичный контракт контекста orders: API для контекста payments и публикуемые события.
 * Все суммы — в валюте заказа (MoneyDto: минимальные единицы + код валюты).
 */
import { IntegrationEvent } from '../../shared/application/events';
import { Actor } from '../../shared/domain/actor';
import { MoneyDto } from '../../shared/domain/money';

export interface PayableOrder {
  orderId: string;
  customerId: string;
  /** Сумма заказа (после скидки) в валюте заказа. */
  amount: MoneyDto;
  /** Уже оплачено успешными платежами. */
  paidAmount: MoneyDto;
  /** Остаток к оплате: следующий платёж не может быть больше (переплата запрещена). */
  outstanding: MoneyDto;
  awaitingPayment: boolean;
  /** Регион доставки: поддержка видит платежи только по заказам своего региона. */
  deliveryRegion: string;
}

export interface OrdersPaymentApi {
  /**
   * Возвращает сведения о заказе для оплаты и блокирует заказ до конца
   * транзакции вызывающего (чтобы оплата и отмена не прошли одновременно).
   */
  getOrderForPayment(orderId: string): Promise<PayableOrder | null>;
}

export const ORDER_PLACED = 'orders.OrderPlaced';
export const ORDER_CANCELLED = 'orders.OrderCancelled';
export const ORDER_PAID = 'orders.OrderPaid';
export const ORDER_DELIVERED = 'orders.OrderDelivered';

export type OrderPlacedEvent = IntegrationEvent<
  typeof ORDER_PLACED,
  { orderId: string; customerId: string; total: MoneyDto; items: { productId: string; quantity: number }[] }
>;

/**
 * Заказ отменён. `refunds` — невозвращённые остатки всех успешных платежей по заказу
 * (полная или частичная оплата, любыми способами; часть денег могла уже вернуться
 * частичными возвратами позиций) с суммами в валюте заказа: payments обязан вернуть каждый.
 * `items` — позиции, вернувшиеся на склад (без уже возвращённых ранее).
 * Обработчик выполняется в транзакции отмены, поэтому неудачный возврат любого из
 * платежей отменяет и саму отмену заказа.
 */
export type OrderCancelledEvent = IntegrationEvent<
  typeof ORDER_CANCELLED,
  {
    orderId: string;
    customerId: string;
    items: { productId: string; quantity: number }[];
    refunds: { paymentId: string; amount: MoneyDto }[];
    /** Регион доставки заказа: payments проверяет по нему права инициатора возврата. */
    deliveryRegion: string;
    /** Кто отменил: payments сам проверяет, вправе ли этот субъект инициировать возврат. */
    cancelledBy: Actor;
    /** Причина отмены от того, кто отменял: попадает в возврат и в уведомление покупателю. */
    reason: string;
  }
>;

export const ORDER_ITEMS_RETURNED = 'orders.OrderItemsReturned';

/**
 * Часть позиций заказа возвращена без отмены заказа. `refunds` — сколько вернуть по
 * каждому платежу (сумма возврата по позициям с учётом скидки заказа, распределённая
 * по платежам). Обработчик в payments выполняется в той же транзакции: неудачный
 * возврат денег отменяет и сам возврат позиций (и их возврат на склад).
 */
export type OrderItemsReturnedEvent = IntegrationEvent<
  typeof ORDER_ITEMS_RETURNED,
  {
    orderId: string;
    customerId: string;
    returnId: string;
    items: { productId: string; quantity: number }[];
    /** Общая сумма возврата. */
    amount: MoneyDto;
    refunds: { paymentId: string; amount: MoneyDto }[];
    deliveryRegion: string;
    /** Кто оформил возврат: payments сам проверяет, вправе ли он инициировать возврат денег. */
    initiatedBy: Actor;
    reason: string;
  }
>;

export const ORDER_ASSEMBLY_STARTED = 'orders.OrderAssemblyStarted';

/** Началась сборка заказа: с этого момента заказ отменить нельзя. */
export type OrderAssemblyStartedEvent = IntegrationEvent<
  typeof ORDER_ASSEMBLY_STARTED,
  { orderId: string; customerId: string }
>;

/** Заказ оплачен полностью: сумма успешных платежей достигла суммы заказа. */
export type OrderPaidEvent = IntegrationEvent<
  typeof ORDER_PAID,
  { orderId: string; customerId: string; paymentIds: string[]; total: MoneyDto }
>;

export type OrderDeliveredEvent = IntegrationEvent<
  typeof ORDER_DELIVERED,
  { orderId: string; customerId: string }
>;
