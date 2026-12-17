import { Order } from '../domain/order';
import { Cart } from '../domain/cart';
import { Currency } from '../../../shared/currency';
import { Region } from '../../../shared/region';

/**
 * bounded context: orders — порты.
 *
 * Взаимодействие с другими контекстами — только через эти явно объявленные
 * интерфейсы (или события). Реализации — в infrastructure/adapters.
 */

export interface OrderRepository {
  save(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  findByUserId(userId: string): Promise<Order[]>;
  findAll(): Promise<Order[]>;
}

export interface CartRepository {
  findByUserId(userId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

/** Информация о товаре, необходимая контексту orders. */
export interface CatalogProductInfo {
  id: string;
  name: string;
  priceKopecks: number;
  /** Валюта цены товара. */
  currency: Currency;
  stock: number;
  active: boolean;
}

/** Порт чтения/изменения каталога (реализуется адаптером поверх контекста catalog). */
export interface CatalogGateway {
  getProducts(ids: string[]): Promise<CatalogProductInfo[]>;
  decreaseStock(entries: { productId: string; quantity: number }[]): Promise<void>;
  increaseStock(entries: { productId: string; quantity: number }[]): Promise<void>;
}

/** Способ оплаты, выбираемый покупателем. Контекст orders объявляет свой тип
 * и не импортирует домен payments. */
export type PaymentMethod = 'card' | 'paypal';

/** Роль актора, выполняющего действие с заказом. Контекст orders объявляет
 * свой тип и не импортирует домен users. */
export type ActorRole = 'customer' | 'admin' | 'manager' | 'support';

/** Актор действия с заказом. Регион актора ограничивает видимость
 * и отмену чужих заказов. */
export interface OrderActor {
  userId: string;
  role: ActorRole;
  region: Region;
}

export interface ChargePaymentInput {
  orderId: string;
  userId: string;
  amountKopecks: number;
  /** Валюта платежа — всегда валюта заказа. */
  currency: Currency;
  /** Регион доставки заказа — платёж наследует его для фильтрации видимости. */
  region: Region;
  method: PaymentMethod;
  /** Для способа «card». */
  cardNumber?: string;
  /** Для способа «paypal». */
  paypalEmail?: string;
}

export interface ChargePaymentResult {
  success: boolean;
  reason?: string;
}

export interface RefundOrderInput {
  orderId: string;
  /** Валюта возврата — всегда валюта заказа. */
  currency: Currency;
  /** Причина отмены заказа — передаётся в возвраты. */
  reason: string;
}

export interface RefundAmountInput {
  orderId: string;
  /** Сумма возврата (в копейках валюты заказа). */
  amountKopecks: number;
  /** Валюта заказа. */
  currency: Currency;
  /** Причина возврата — передаётся инициатором. */
  reason: string;
}

export interface RefundedPart {
  paymentId: string;
  amountKopecks: number;
}

export interface RefundAmountResult {
  success: boolean;
  reason?: string;
  /** Фактическое распределение возврата по платежам. */
  refundedParts: RefundedPart[];
}

export interface RefundOrderResult {
  success: boolean;
  reason?: string;
  /** Количество возвращённых платежей. */
  refundedCount?: number;
  /** Сумма возвращённых средств (в копейках валюты заказа). */
  refundedKopecks?: number;
}

/** Порт оплаты заказа (реализуется адаптером поверх контекста payments). */
export interface PaymentClient {
  /** Проведение платежа (заказ можно оплачивать частями). */
  charge(input: ChargePaymentInput): Promise<ChargePaymentResult>;
  /** Сумма уже успешных платежей по заказу (в копейках). */
  getPaidAmount(input: { orderId: string }): Promise<{ amountKopecks: number }>;
  /** Возврат всех успешных платежей заказа через их провайдеров. */
  refundOrder(input: RefundOrderInput): Promise<RefundOrderResult>;
  /** Возврат заданной суммы с распределением по платежам заказа. */
  refundAmount(input: RefundAmountInput): Promise<RefundAmountResult>;
}

/** Отправка уведомлений покупателю (отправка — заглушка, реализация в infrastructure). */
export interface NotificationSender {
  send(input: { userId: string; orderId: string; message: string }): Promise<void>;
}
