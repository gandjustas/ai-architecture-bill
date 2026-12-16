import type { Cart } from './Cart';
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
  listByCustomer(customerId: string): Promise<Order[]>;
  listAll(): Promise<Order[]>;
  save(order: Order): Promise<void>;
}
