import type { Page } from '../../shared/domain/Page';
import type { Cart } from './Cart';
import type { Order } from './Order';

/** Порт хранилища корзин. Реализация — в infrastructure. */
export interface CartRepository {
  /** Всегда возвращает корзину (пустую, если покупатель ещё ничего не добавлял). */
  get(customerId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

export interface OrderFilter {
  readonly customerId?: string;
  /** Только заказы с этим регионом доставки (заказы без адреса в выборку не попадают). */
  readonly deliveryRegion?: string;
}

/** Порт хранилища заказов. Реализация — в infrastructure. */
export interface OrderRepository {
  findById(orderId: string): Promise<Order | null>;
  /** Загружает заказ с блокировкой до конца текущей транзакции. */
  lockById(orderId: string): Promise<Order | null>;
  list(filter: OrderFilter, page: Page): Promise<Order[]>;
  add(order: Order): Promise<void>;
  update(order: Order): Promise<void>;
}
