import type { Cart } from './Cart';
import type { Region } from '../../shared/domain/region';
import type { Order } from './Order';

export interface CartRepository {
  /** Возвращает корзину покупателя (пустую, если её ещё нет). */
  get(customerId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

export interface OrderRepository {
  findById(id: string): Promise<Order | null>;
  /** Загружает заказ с блокировкой строки до конца текущей транзакции. */
  findByIdForUpdate(id: string): Promise<Order | null>;
  /** Заказы покупателя и (если задан регион) все заказы этого региона доставки. */
  listVisible(filter: { customerId: string; region: Region | null }): Promise<Order[]>;
  save(order: Order): Promise<void>;
}
